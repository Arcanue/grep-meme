import { existsSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { stringify } from 'yaml';
import { USER_AGENT, ensureDir, paths } from '../config.ts';
import { directPicture, loadIndex, walkYaml, parseEntryFile } from '../index/load.ts';
import { IndexEntrySchema, KIND_DIRS, type IndexEntry, type IndexEntryInput } from '../index/schema.ts';
import { scoreCandidate, weakTitle, whyFailed, ytSearchDeep } from '../providers/youtube.ts';
import { hash, mapLimit, overlap, slugify } from '../util.ts';
import { runYtdlp } from '../media/bin.ts';
import { allConfirmed, type ConfirmedPick } from '../memory.ts';

export interface AddResult {
  file: string;
  entry: IndexEntry;
  duplicates: { id: string; title: string; why: string }[];
  verification?: LinkCheck;
  next: string;
}

/**
 * Id from the title. Titles in scripts the slug can't keep (Tamil, Telugu…) used to become "meme" (so
 * the second one collided) or fail validation: fall back to "meme-<hash>" so each stays unique.
 */
function autoId(title: string): string {
  const slug = slugify(title, 70);
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) && slug !== 'meme' ? slug : `meme-${hash(title, 8)}`;
}

/** Normalise free-form input into a valid entry (id from title, sorted unique tags, etc). */
export function normalizeEntry(input: Partial<IndexEntryInput> & { title: string }): IndexEntry {
  const tags = [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))];
  const raw = {
    ...input,
    id: input.id ?? autoId(input.title),
    tags: tags.length ? tags : [input.kind ?? 'meme'],
    emotions: input.emotions?.map((e) => e.trim().toLowerCase()),
    language: input.language?.toLowerCase(),
    region: input.region?.toUpperCase(),
    added_at: input.added_at ?? new Date().toISOString().slice(0, 10),
  };
  for (const k of Object.keys(raw) as (keyof typeof raw)[]) if (raw[k] === undefined) delete raw[k];
  if (raw.source) raw.source = Object.fromEntries(Object.entries(raw.source).filter(([, v]) => v !== undefined)) as typeof raw.source;
  const r = IndexEntrySchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
  return r.data;
}

export function findDuplicates(entry: IndexEntry, existing: IndexEntry[]): AddResult['duplicates'] {
  const dups: AddResult['duplicates'] = [];
  for (const e of existing) {
    if (e.id === entry.id) {
      dups.push({ id: e.id, title: e.title, why: 'same id' });
      continue;
    }
    if (entry.source.url && e.source.url && entry.source.url === e.source.url && e.source.start === entry.source.start) {
      dups.push({ id: e.id, title: e.title, why: 'same source url' });
      continue;
    }
    const a = `${entry.title} ${entry.quote ?? ''}`;
    const b = `${e.title} ${e.quote ?? ''}`;
    if (e.kind === entry.kind && overlap(a, b) >= 0.8 && overlap(b, a) >= 0.8) dups.push({ id: e.id, title: e.title, why: 'near-identical title/quote' });
  }
  return dups;
}

/** `unchecked`: neither good nor bad, because this computer could not get an answer about the video. */
export type LinkCheck = { ok: boolean; unchecked?: true; detail: string };

/** Check that an entry's source still yields media: pinned URL exists, or search returns a short candidate. */
export async function verifySource(entry: IndexEntry): Promise<LinkCheck> {
  try {
    if (directPicture(entry)) {
      const r = await fetch(entry.source.url!, { method: 'HEAD', headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) });
      const type = r.headers.get('content-type') ?? '';
      return r.ok && type.startsWith('image/') ? { ok: true, detail: `picture ok: ${type}` } : { ok: false, detail: `picture failed: HTTP ${r.status} ${type}` };
    }
    if (entry.source.url) {
      const r = await runYtdlp(['--simulate', '--print', '%(duration)s|%(title)s', entry.source.url], 60_000);
      if (r.code === 0) {
        const length = Number.parseFloat(r.stdout);
        if (Math.max(entry.source.start ?? 0, (entry.source.end ?? 0) - 0.5) > length) return { ok: false, detail: `pinned window ends at ${entry.source.end}s, but the video is ${length}s long` };
        return { ok: true, detail: `url ok: ${r.stdout.trim().slice(0, 120)}` };
      }
      const why = r.stderr.trim().split('\n').at(-1) ?? '';
      const kind = whyFailed(why);
      if (kind === 'gone') return { ok: false, detail: `the pinned video is gone, pin another one: ${why.slice(0, 160)}` };
      if (kind === 'unknown' && !entry.source.search) return { ok: false, detail: `url failed: ${why}` };
      return { ok: false, unchecked: true, detail: `the pin could not be checked from here: ${why.slice(0, 160)}` };
    }
    const max = entry.source.max_duration ?? (entry.kind === 'sfx' ? 30 : 90);
    const c = await ytSearchDeep(entry.source.search!, max);
    if (!c.length) return { ok: false, detail: `search "${entry.source.search}" returned nothing ≤${max}s` };
    // Same picker fetch_meme uses; "weak" = the chosen title shares little with the meme's title, quote or aliases.
    const intent = { title: entry.title, quote: entry.quote, tags: entry.tags, kind: entry.kind, greenScreen: entry.source.green_screen };
    const best = c.map((x, i) => ({ x, s: scoreCandidate(x, intent) - i * 0.05 })).sort((a, b) => b.s - a.s)[0]!.x;
    return {
      ok: true,
      detail: `${c.length} candidates ≤${max}s; picks: "${best.title}" (${best.duration ?? '?'}s)${weakTitle(entry, best.title) ? ' — WEAK MATCH, refine the search query' : ''}`,
    };
  } catch (e) {
    const detail = (e as Error).message;
    return { ok: false, ...(whyFailed(detail) === 'not-now' ? { unchecked: true as const } : {}), detail };
  }
}

/**
 * Write an entry as YAML. Default target is your personal index (~/.grep-meme/index), which is loaded
 * automatically. Pass repoDir (a clone of grep-meme) to write it where a PR can pick it up.
 */
export async function addEntry(
  input: Partial<IndexEntryInput> & { title: string },
  opts: { repoDir?: string; verify?: boolean; overwrite?: boolean } = {},
): Promise<AddResult> {
  const entry = normalizeEntry(input);
  const existing = loadIndex().entries.map((l) => l.entry);
  const duplicates = findDuplicates(entry, existing);
  if (duplicates.some((d) => d.why === 'same id') && !opts.overwrite) {
    throw new Error(`An entry with id "${entry.id}" already exists. Pick a different id, or replace it from the CLI with --overwrite.`);
  }
  const verification = opts.verify ? await verifySource(entry) : undefined;

  const root = opts.repoDir ? resolve(opts.repoDir, existsSync(resolve(opts.repoDir, 'hybrid/index')) ? 'hybrid/index' : 'index') : paths.userIndex;
  const dir = ensureDir(join(root, KIND_DIRS[entry.kind]));
  const file = join(dir, `${entry.id}.yaml`);
  if (existsSync(file) && !opts.overwrite) throw new Error(`File exists: ${file}`);
  writeFileSync(file, toYaml(entry));

  const next = opts.repoDir
    ? `Saved to the repo. To contribute: cd ${resolve(opts.repoDir)} && git checkout -b add-${entry.id} && git add ${relative(resolve(opts.repoDir), file)} && git commit -m "index: add ${entry.id}" && gh pr create --fill`
    : `Saved to your personal index (${paths.userIndex}); it's searchable now. To share it with everyone, run: grep-meme add --from ${file} --repo <path-to-your-grep-meme-clone> and open a PR.`;
  return { file, entry, duplicates, verification, next };
}

export function toYaml(e: IndexEntry): string {
  // Stable, human-friendly key order; drop empty arrays/defaults to keep files short.
  const ordered: Record<string, unknown> = {
    id: e.id,
    title: e.title,
    kind: e.kind,
    quote: e.quote,
    description: e.description,
    tags: e.tags,
    emotions: e.emotions.length ? e.emotions : undefined,
    aliases: e.aliases.length ? e.aliases : undefined,
    language: e.language,
    region: e.region,
    origin: e.origin,
    source: Object.fromEntries(Object.entries(e.source).filter(([k, v]) => v !== undefined && !(k === 'green_screen' && v === false))),
    nsfw: e.nsfw || undefined,
    added_by: e.added_by,
    added_at: e.added_at,
  };
  for (const k of Object.keys(ordered)) if (ordered[k] === undefined) delete ordered[k];
  return stringify(ordered, { lineWidth: 0 });
}

export interface Pin extends Omit<ConfirmedPick, 'at'> {
  id: string;
  written: boolean;
  note?: string;
}

/**
 * Videos confirmed while editing, ready to share: with repoDir, pin each one in its index entry. The
 * search query stays as the fallback for when the video disappears.
 */
export function exportPins(repoDir?: string): Pin[] {
  const root = repoDir ? resolve(repoDir, existsSync(resolve(repoDir, 'hybrid/index')) ? 'hybrid/index' : 'index') : undefined;
  if (root && !existsSync(root)) throw new Error(`No index folder in ${resolve(repoDir!)}. Point --repo at a clone of grep-meme.`);
  const files = root ? walkYaml(root) : [];
  return Object.entries(allConfirmed()).map(([key, { at: _at, ...pick }]) => {
    const id = key.replace(/^index:/, '');
    const pin: Pin = { id, ...pick, written: false };
    if (!root) return pin;
    const file = files.find((f) => basename(f) === `${id}.yaml`);
    const entry = file ? parseEntryFile(file).entry : undefined;
    if (!file || !entry) return { ...pin, note: 'not in this index' };
    if (entry.source.url === pick.url && entry.source.start === pick.start && entry.source.end === pick.end) return { ...pin, note: 'already pinned' };
    writeFileSync(file, toYaml({ ...entry, source: { ...entry.source, url: pick.url, start: pick.start, end: pick.end } }));
    return { ...pin, written: true };
  });
}

export interface ValidateReport {
  files: number;
  valid: number;
  errors: { file: string; message: string }[];
  warnings: { file: string; message: string }[];
}

/** Schema + uniqueness + filename checks for a directory of entries (used in CI). */
export function validateDir(dir: string): ValidateReport {
  const files = walkYaml(dir);
  const errors: ValidateReport['errors'] = [];
  const warnings: ValidateReport['warnings'] = [];
  const seen = new Map<string, string>();
  const entries: { e: IndexEntry; file: string }[] = [];
  for (const file of files) {
    const rel = relative(process.cwd(), file);
    const { entry, issue } = parseEntryFile(file);
    if (!entry) {
      errors.push({ file: rel, message: issue ?? 'invalid' });
      continue;
    }
    if (!file.endsWith(`/${entry.id}.yaml`) && !file.endsWith(`\\${entry.id}.yaml`)) errors.push({ file: rel, message: `filename must be ${entry.id}.yaml` });
    if (!file.includes(`${KIND_DIRS[entry.kind]}`)) warnings.push({ file: rel, message: `kind "${entry.kind}" usually lives in ${KIND_DIRS[entry.kind]}/` });
    if (seen.has(entry.id)) errors.push({ file: rel, message: `duplicate id "${entry.id}" (also in ${seen.get(entry.id)})` });
    seen.set(entry.id, rel);
    if (!entry.source.search && entry.source.url && !directPicture(entry)) warnings.push({ file: rel, message: 'pinned url without a search fallback — add source.search so link rot can self-heal' });
    if (entry.source.start !== undefined && !entry.source.url) warnings.push({ file: rel, message: 'start/end without a pinned url: they only apply to one video' });
    if (!entry.source.url) warnings.push({ file: rel, message: 'no pinned video: the search can fetch the wrong upload' });
    entries.push({ e: entry, file: rel });
  }
  for (let i = 0; i < entries.length; i++) {
    const others = entries.slice(i + 1).map((x) => x.e);
    for (const d of findDuplicates(entries[i]!.e, others)) {
      if (d.why !== 'same id') warnings.push({ file: entries[i]!.file, message: `possible duplicate of ${d.id} (${d.why})` });
    }
  }
  return { files: files.length, valid: entries.length, errors, warnings };
}

export async function checkLinks(dir: string, opts: { concurrency?: number; only?: string[] } = {}): Promise<({ id: string; file: string } & LinkCheck)[]> {
  const files = walkYaml(dir).filter((f) => !opts.only?.length || opts.only.some((o) => f.endsWith(o) || f.includes(o)));
  const entries = files.map((f) => ({ f, e: parseEntryFile(f).entry })).filter((x): x is { f: string; e: IndexEntry } => !!x.e);
  return mapLimit(entries, opts.concurrency ?? 4, async ({ f, e }) => {
    const v = await verifySource(e);
    return { id: e.id, file: relative(process.cwd(), f), ...v };
  });
}
