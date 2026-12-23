import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join, relative, sep } from 'node:path';
import { availableParallelism } from 'node:os';
import { parse as parseYaml } from 'yaml';
import { requireFfmpeg, run } from '../media/bin.ts';
import { detectKeyColor } from '../media/prep.ts';
import { inputArgs, probe, type ProbeInfo } from '../media/probe.ts';
import type { Kind } from '../types.ts';
import { log, mapLimit, sha256, sha256File, slugify } from '../util.ts';
import { FORMAT, ItemSchema, PackSchema, formatIssues, type Pack, type PackFile, type PackInput, type PackItem } from './schema.ts';

const VIDEO = new Set(['mp4', 'webm', 'mov', 'mkv', 'm4v']);
const AUDIO = new Set(['mp3', 'wav', 'm4a', 'ogg', 'opus', 'flac', 'aac']);
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'webp']);
const ANIM = new Set(['gif', 'apng']);
export const MEDIA_EXTS = new Set([...VIDEO, ...AUDIO, ...IMAGE, ...ANIM]);

/** Preferred "main" rendition per kind when an item has several files with the same stem. */
const MAIN_PREF: Record<Kind, string[]> = {
  clip: ['mp4', 'webm', 'mov', 'mkv', 'm4v'],
  gif: ['gif', 'mp4', 'webm', 'webp'],
  sticker: ['webm', 'png', 'webp', 'gif', 'mov', 'apng'],
  sfx: ['mp3', 'wav', 'ogg', 'm4a', 'opus', 'flac', 'aac'],
  image: ['png', 'jpg', 'jpeg', 'webp'],
};

export interface BuildOptions {
  /** Pack folder. Media is read from <dir>/media (or <dir> itself if there's no media/ folder). */
  dir: string;
  /** Overrides for pack-level fields (name, version, license …), on top of pack.yaml / pack.json. */
  meta?: Partial<PackInput>;
  /** Regenerate every thumbnail even if the main file is unchanged. */
  full?: boolean;
  /** Detect green/blue screens in clips (sets green_screen). Default true. */
  detectGreen?: boolean;
  onProgress?: (msg: string) => void;
}

export interface BuildResult {
  path: string;
  pack: Pack;
  added: string[];
  updated: string[];
  removed: string[];
  warnings: string[];
}

function walk(dir: string, root: string, skip: Set<string>): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    const rel = relative(root, p).split(sep).join('/');
    if (statSync(p).isDirectory()) {
      if (!skip.has(rel)) out.push(...walk(p, root, skip));
    } else if (MEDIA_EXTS.has(extname(name).slice(1).toLowerCase())) out.push(rel);
  }
  return out;
}

function readYaml(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  const v = parseYaml(readFileSync(path, 'utf8'));
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
}

/** Conventional folder names under media/ that pin an item's kind. */
const FOLDER_KIND: Record<string, Kind> = {
  clips: 'clip', clip: 'clip', videos: 'clip', reactions: 'clip',
  gifs: 'gif', gif: 'gif',
  stickers: 'sticker', sticker: 'sticker',
  sfx: 'sfx', sounds: 'sfx', audio: 'sfx',
  images: 'image', image: 'image', templates: 'image',
};

export function folderKind(rel: string): Kind | undefined {
  const parts = rel.split('/').slice(0, -1);
  for (let i = parts.length - 1; i >= 0; i--) {
    const k = FOLDER_KIND[parts[i]!.toLowerCase()];
    if (k) return k;
  }
  return undefined;
}

function inferKind(ext: string, info: ProbeInfo): Kind {
  if (!info.hasVideo) return 'sfx';
  // A GIF palette (pal8) may or may not contain a transparent index; default to gif.
  if (ANIM.has(ext)) return 'gif';
  if (IMAGE.has(ext)) {
    if (ext === 'webp' && (info.duration ?? 0) > 0.2) return info.hasAlpha ? 'sticker' : 'gif';
    return info.hasAlpha ? 'sticker' : 'image';
  }
  if (info.hasAlpha) return 'sticker';
  return 'clip';
}

const titleCase = (s: string) => s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());

async function makeThumb(input: string, out: string, info: ProbeInfo, kind: Kind): Promise<void> {
  const { ffmpeg } = requireFfmpeg();
  await mkdir(join(out, '..'), { recursive: true });
  let args: string[];
  if (!info.hasVideo) {
    args = ['-i', input, '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=320x80:colors=0x3366CC:scale=sqrt', '-frames:v', '1'];
  } else {
    const at = info.duration && info.duration > 0.6 && kind !== 'image' ? Math.min(info.duration / 3, 3) : 0;
    args = [...(at ? ['-ss', at.toFixed(2)] : []), ...inputArgs(input), '-frames:v', '1', '-vf', "scale='min(320,iw)':-2"];
  }
  if (out.endsWith('.jpg')) args.push('-q:v', '4');
  const r = await run(ffmpeg, ['-hide_banner', '-v', 'error', '-y', ...args, out], { timeoutMs: 60_000 });
  if (r.code !== 0 || !existsSync(out)) throw new Error(`thumbnail failed for ${input}: ${r.stderr.slice(-300)}`);
}

/** Item fields a human may set in a sidecar YAML; everything technical is (re)computed. */
const HUMAN_FIELDS = ['title', 'kind', 'quote', 'description', 'tags', 'emotions', 'aliases', 'language', 'region', 'license', 'rights', 'attribution', 'origin', 'featured', 'nsfw', 'added', 'green_screen'] as const;

/**
 * Build or refresh `<dir>/pack.json` from the media files in the folder.
 *
 * - Files with the same stem (`dance.webm`, `dance.mov`) become one item with several renditions.
 * - Metadata comes from, in priority order: `<stem>.yaml` sidecar next to the file → `items.yaml`
 *   (map of id → fields) → the existing pack.json → inferred defaults.
 * - Pack-level metadata: `pack.yaml` → existing pack.json → `meta` overrides.
 */
export async function buildPack(o: BuildOptions): Promise<BuildResult> {
  const progress = o.onProgress ?? ((m: string) => log(m));
  const dir = o.dir;
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`Not a folder: ${dir}`);
  const packPath = join(dir, 'pack.json');
  const old: Pack | undefined = existsSync(packPath) ? (JSON.parse(readFileSync(packPath, 'utf8')) as Pack) : undefined;
  const packYaml = readYaml(join(dir, 'pack.yaml')) ?? {};
  const itemsYaml = (readYaml(join(dir, 'items.yaml')) ?? {}) as Record<string, Record<string, unknown>>;
  const oldItems = new Map((old?.items ?? []).map((i) => [i.id, i]));

  const mediaRoot = existsSync(join(dir, 'media')) ? 'media' : '';
  const files = walk(mediaRoot ? join(dir, mediaRoot) : dir, dir, new Set(['thumbs', 'node_modules']));
  if (!files.length) throw new Error(`No media files found in ${join(dir, mediaRoot)} (supported: ${[...MEDIA_EXTS].join(', ')})`);

  // Group renditions by (folder + stem).
  const groups = new Map<string, string[]>();
  for (const rel of files) {
    const stem = rel.slice(0, rel.length - extname(rel).length);
    (groups.get(stem) ?? groups.set(stem, []).get(stem)!).push(rel);
  }

  const warnings: string[] = [];
  const added: string[] = [];
  const updated: string[] = [];
  const ids = new Set<string>();
  const items: PackItem[] = [];
  await mkdir(join(dir, 'thumbs'), { recursive: true });

  const entries = [...groups.entries()];
  const built = await mapLimit(entries, Math.max(3, Math.min(8, availableParallelism() - 1)), async ([stem, rels]) => {
    const id = slugify(basename(stem), 80);
    const side = { ...(itemsYaml[id] ?? {}), ...(readYaml(join(dir, `${stem}.yaml`)) ?? readYaml(join(dir, `${stem}.yml`)) ?? {}) };
    const prev = oldItems.get(id);
    // Probe + hash every rendition (cached by size+mtime via previous pack.json unless --full).
    const probed: { rel: string; ext: string; info: ProbeInfo; file: PackFile }[] = [];
    for (const rel of rels) {
      const abs = join(dir, ...rel.split('/'));
      const ext = extname(rel).slice(1).toLowerCase();
      let info: ProbeInfo;
      try {
        info = await probe(abs);
      } catch (e) {
        warnings.push(`${rel}: unreadable media, skipped (${(e as Error).message.split('\n')[0]!.slice(0, 120)})`);
        continue;
      }
      // Always re-hash: same-size re-encodes are common and a stale hash would break installs.
      const hashv = await sha256File(abs);
      probed.push({
        rel,
        ext,
        info,
        file: {
          path: rel,
          format: ext === 'jpeg' ? 'jpg' : ext,
          bytes: info.sizeBytes,
          sha256: hashv,
          role: 'main',
          ...(info.width ? { width: info.width, height: info.height } : {}),
          ...(info.hasAlpha ? { has_alpha: true } : {}),
        },
      });
    }
    if (!probed.length) return undefined;
    const kind: Kind = (side.kind as Kind) ?? folderKind(rels[0]!) ?? prev?.kind ?? inferKind(probed[0]!.ext, probed[0]!.info);
    // ffprobe can't tell whether a GIF palette actually uses transparency: trust the kind.
    for (const p of probed) {
      if (p.ext === 'gif') {
        p.info.hasAlpha = kind === 'sticker';
        if (p.info.hasAlpha) p.file.has_alpha = true;
        else delete p.file.has_alpha;
      }
    }
    const pref = MAIN_PREF[kind];
    probed.sort((a, b) => (pref.indexOf(a.ext) + 1 || 99) - (pref.indexOf(b.ext) + 1 || 99));
    probed.forEach((p, i) => (p.file.role = i === 0 ? 'main' : 'alt'));
    const main = probed[0]!;
    const mainAbs = join(dir, ...main.rel.split('/'));

    const thumbExt = main.info.hasAlpha || !main.info.hasVideo ? 'png' : 'jpg';
    const thumbRel = `thumbs/${id}.${thumbExt}`;
    const thumbAbs = join(dir, 'thumbs', `${id}.${thumbExt}`);
    const reuseThumb = !o.full && prev?.thumb?.path === thumbRel && existsSync(thumbAbs) && prev.files.find((f) => f.role === 'main')?.sha256 === main.file.sha256;
    if (!reuseThumb) await makeThumb(mainAbs, thumbAbs, main.info, kind);
    const thumbSha = await sha256File(thumbAbs);

    let green = (side.green_screen as boolean | undefined) ?? prev?.green_screen;
    if (green === undefined && (o.detectGreen ?? true) && (kind === 'clip' || kind === 'gif') && main.info.hasVideo && !main.info.hasAlpha) {
      green = !!(await detectKeyColor(mainAbs, Math.min(0.5, (main.info.duration ?? 1) / 2)));
    }

    const human: Record<string, unknown> = {};
    for (const k of HUMAN_FIELDS) {
      const v = side[k] ?? (prev as Record<string, unknown> | undefined)?.[k];
      if (v !== undefined) human[k] = v;
    }
    const title = (human.title as string) ?? titleCase(basename(stem));
    const item = {
      id,
      ...human,
      title,
      kind,
      description: (human.description as string) ?? `${title} (${kind}). TODO: describe what happens and when an editor would use it.`,
      tags: (human.tags as string[]) ?? basename(stem).split(/[-_\s]+/).filter((t) => t.length > 1).slice(0, 8),
      ...(main.info.duration !== undefined && kind !== 'image' ? { duration: main.info.duration } : {}),
      ...(main.info.width ? { width: main.info.width, height: main.info.height } : {}),
      ...(main.info.fps && main.info.duration && main.info.duration > 0.2 ? { fps: main.info.fps } : {}),
      has_audio: probed.some((p) => p.info.hasAudio),
      has_alpha: main.info.hasAlpha,
      green_screen: !!green,
      files: probed.map((p) => p.file),
      thumb: { path: thumbRel, sha256: thumbSha, bytes: statSync(thumbAbs).size },
      added: (human.added as string) ?? prev?.added ?? new Date().toISOString().slice(0, 10),
    } as PackItem;
    // Compare in canonical (schema) key order so unchanged items aren't reported as updated.
    const norm = (x: unknown) => {
      const r = ItemSchema.safeParse(x);
      return JSON.stringify(r.success ? r.data : x);
    };
    return { stem, item, isNew: !prev, changed: prev ? norm(prev) !== norm(item) : true };
  });

  for (const b of built) {
    if (!b) continue;
    if (ids.has(b.item.id)) {
      warnings.push(`two files map to item id "${b.item.id}" (${b.stem}); rename one`);
      continue;
    }
    ids.add(b.item.id);
    items.push(b.item);
    if (b.isNew) added.push(b.item.id);
    else if (b.changed) updated.push(b.item.id);
    progress(`  ${b.isNew ? '+' : b.changed ? '~' : '='} ${b.item.id} (${b.item.kind})`);
  }
  const removed = [...oldItems.keys()].filter((id) => !ids.has(id));

  // Remove stale thumbnails.
  for (const t of existsSync(join(dir, 'thumbs')) ? readdirSync(join(dir, 'thumbs')) : []) {
    if (!items.some((i) => i.thumb?.path === `thumbs/${t}`)) await rm(join(dir, 'thumbs', t), { force: true });
  }

  const langs = [...new Set(items.map((i) => i.language).filter(Boolean))] as string[];
  const regions = [...new Set(items.map((i) => i.region ?? 'GLOBAL'))];
  const base = { ...(old ?? {}), ...packYaml, ...(o.meta ?? {}) } as Record<string, unknown>;
  const raw: PackInput = {
    $schema: 'https://raw.githubusercontent.com/arcanue/grep-meme/main/packs/schema/pack.schema.json',
    format: FORMAT,
    name: (base.name as string) ?? slugify(basename(dir)),
    version: (base.version as string) ?? '0.1.0',
    title: (base.title as string) ?? titleCase(basename(dir)),
    description: (base.description as string) ?? 'TODO: describe this pack.',
    license: (base.license as string) ?? 'unknown',
    rights: (base.rights as Pack['rights']) ?? 'unverified',
    ...(base.attribution ? { attribution: base.attribution as string } : {}),
    authors: (base.authors as Pack['authors']) ?? [],
    ...(base.homepage ? { homepage: base.homepage as string } : {}),
    languages: (base.languages as string[] | undefined)?.length ? (base.languages as string[]) : langs.sort(),
    regions: (base.regions as string[] | undefined)?.length ? (base.regions as string[]) : regions.sort(),
    nsfw: (base.nsfw as boolean) ?? false,
    created: (base.created as string) ?? new Date().toISOString().slice(0, 10),
    items: items.sort((a, b) => a.id.localeCompare(b.id)),
  };
  const r = PackSchema.safeParse(raw);
  if (!r.success) throw new Error(`Generated pack.json is invalid — fix the sidecar YAML / pack.yaml:\n  ${formatIssues(r.error).slice(0, 20).join('\n  ')}`);
  await writeFile(packPath, JSON.stringify(r.data, null, 2) + '\n');
  const v = await validatePack(dir, { hashes: false });
  warnings.push(...v.warnings);
  return { path: packPath, pack: r.data, added, updated, removed, warnings };
}

export interface ValidateResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  pack?: Pack;
  pack_sha256?: string;
  bytes: number;
}

/** Schema + file existence + sha256 + policy checks (licensing, sizes, placeholders). */
export async function validatePack(dir: string, opts: { hashes?: boolean } = {}): Promise<ValidateResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const packPath = join(dir, 'pack.json');
  if (!existsSync(packPath)) return { ok: false, errors: [`${packPath} not found (run: grep-meme-packs build ${dir})`], warnings, bytes: 0 };
  const rawBytes = readFileSync(packPath);
  let json: unknown;
  try {
    json = JSON.parse(rawBytes.toString('utf8'));
  } catch (e) {
    return { ok: false, errors: [`pack.json is not valid JSON: ${(e as Error).message}`], warnings, bytes: 0 };
  }
  const r = PackSchema.safeParse(json);
  if (!r.success) return { ok: false, errors: formatIssues(r.error), warnings, bytes: 0 };
  const pack = r.data;
  let bytes = rawBytes.length;
  const check = async (rel: string, sha: string, size: number) => {
    const abs = join(dir, ...rel.split('/'));
    if (!existsSync(abs)) return errors.push(`missing file: ${rel}`);
    const st = statSync(abs);
    bytes += st.size;
    if (st.size !== size) return errors.push(`size mismatch: ${rel} (pack.json ${size}, disk ${st.size}) — rebuild`);
    if (opts.hashes !== false && (await sha256File(abs)) !== sha) errors.push(`sha256 mismatch: ${rel} — rebuild`);
  };
  for (const it of pack.items) {
    for (const f of it.files) {
      await check(f.path, f.sha256, f.bytes);
      if (f.bytes > 50 * 1024 * 1024) warnings.push(`${it.id}: ${f.path} is ${(f.bytes / 1048576).toFixed(0)} MB — consider re-encoding (packs should stay lazy-download friendly)`);
    }
    if (it.thumb) await check(it.thumb.path, it.thumb.sha256, it.thumb.bytes);
    else warnings.push(`${it.id}: no thumbnail`);
    if (/TODO/.test(it.description)) warnings.push(`${it.id}: description is a placeholder — write what happens + when to use it (powers search)`);
    if (it.kind === 'clip' && (it.duration ?? 0) > 60) warnings.push(`${it.id}: ${it.duration}s is long for a reaction clip — trim to the moment`);
    if (it.kind === 'sticker' && !it.has_alpha) warnings.push(`${it.id}: sticker without alpha — key it (prepare_clip chroma_key) or mark it as gif/image`);
    if (it.kind === 'clip' && !it.has_audio) warnings.push(`${it.id}: clip has no audio track`);
    const lic = it.license ?? pack.license;
    if (lic === 'unknown') warnings.push(`${it.id}: license unknown`);
  }
  if (/TODO/.test(pack.description)) warnings.push('pack description is a placeholder');
  if (pack.license === 'unknown') warnings.push('pack license is "unknown" — prefer CC0-1.0 / CC-BY-4.0, or state the real terms');
  if (pack.rights === 'unverified') warnings.push('pack rights are "unverified" (the default) — set rights: original / creator-contributed / open-license / public-domain once checked');
  if (/^CC-BY/i.test(pack.license) && !pack.attribution && pack.items.some((i) => !i.attribution)) warnings.push('CC-BY license but no attribution text');
  return { ok: errors.length === 0, errors, warnings, pack, pack_sha256: sha256(rawBytes), bytes };
}

/** Create a .tar.gz of a pack folder (pack.json + every referenced file only). */
export async function archivePack(dir: string, out: string): Promise<{ path: string; sha256: string; bytes: number }> {
  const v = await validatePack(dir);
  if (!v.ok || !v.pack) throw new Error(`Pack is invalid:\n  ${v.errors.join('\n  ')}`);
  const list = ['pack.json', ...v.pack.items.flatMap((i) => [...i.files.map((f) => f.path), ...(i.thumb ? [i.thumb.path] : [])])];
  for (const extra of ['README.md', 'LICENSE', 'ATTRIBUTION.md']) if (existsSync(join(dir, extra))) list.push(extra);
  const listFile = `${out}.list`;
  await writeFile(listFile, list.join('\n') + '\n');
  try {
    // COPYFILE_DISABLE keeps macOS tar from adding ._ resource-fork entries.
    process.env.COPYFILE_DISABLE = '1';
    const r = await run('tar', ['-czf', out, '-C', dir, '-T', listFile], { timeoutMs: 30 * 60_000 });
    if (r.code !== 0) throw new Error(`tar failed: ${r.stderr.slice(-300)}`);
  } finally {
    await rm(listFile, { force: true });
  }
  return { path: out, sha256: await sha256File(out), bytes: statSync(out).size };
}
