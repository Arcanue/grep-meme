import { existsSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ensureItemFiles, filePath } from './pack/library.ts';
import type { PackFile } from './pack/schema.ts';
import { ALL_FORMATS, VIDEO_FORMATS, prepareMeme, type OutFormat, type PrepOptions } from './media/prep.ts';
import { probe } from './media/probe.ts';
import { previewFile, type PreviewImage } from './media/preview.ts';
import { getCatalog, rightsOf, toResult, type Entry } from './search/catalog.ts';
import type { MemeResult } from './types.ts';

export function getEntry(id: string): Entry {
  const c = getCatalog();
  const e = c.get(id);
  if (!e) throw new Error(`Unknown clip id "${id}". Ids look like pack:<pack>/<item>; get them from search_clips / trending_clips.`);
  if (!c.visible(e)) throw new Error(`${e.id} is unavailable (blocklisted or below GREP_MEME_PACKS_MIN_RIGHTS).`);
  return e;
}

export function getClip(id: string): MemeResult & { files: PackFile[]; pack_license: string; origin?: unknown; aliases: string[]; featured?: number } {
  const e = getEntry(id);
  return { ...toResult(e), files: e.item.files, pack_license: e.pack.pack.license, origin: e.item.origin, aliases: e.item.aliases, featured: e.item.featured };
}

/** Pick the rendition that best matches a requested format (or the main file). */
function pickFile(e: Entry, format?: string): { file: PackFile; exact: boolean } {
  const files = e.item.files;
  const main = files.find((f) => f.role === 'main') ?? files[0]!;
  if (!format || format === 'original') return { file: main, exact: true };
  const hit = files.find((f) => f.format === format);
  return hit ? { file: hit, exact: true } : { file: main, exact: false };
}

export interface FetchOptions {
  id: string;
  format?: OutFormat | 'original';
  destDir?: string;
  filename?: string;
  /** Pass-through edits; if any are set the file goes through prepare_clip on the way out. */
  prep?: Omit<PrepOptions, 'input' | 'output' | 'outDir' | 'format'>;
  /** Also write an audio-only mp3 next to a video result (default true). */
  audio?: boolean;
}

export interface FetchResult {
  id: string;
  path: string;
  library_path: string;
  format: string;
  kind: string;
  title: string;
  duration?: number;
  size?: string;
  has_audio: boolean;
  has_alpha: boolean;
  bytes?: number;
  license: string;
  rights: string;
  attribution?: string;
  /** Audio-only (mp3) companion of a video result, when one was produced. */
  audio_path?: string;
  notes: string[];
  remotion?: string;
  hyperframes?: string;
}

const hasPrep = (p?: FetchOptions['prep']) => !!p && Object.values(p).some((v) => v !== undefined && v !== false);

/**
 * Make sure the item is on disk (lazy download + sha256 check), then copy it to `destDir` (e.g.
 * Remotion's public/memes), converting / preparing on the way if asked. The library copy is never
 * modified.
 */
export async function fetchClip(o: FetchOptions): Promise<FetchResult> {
  const e = getEntry(o.id);
  const { file, exact } = pickFile(e, o.format);
  await ensureItemFiles(e.pack, e.item, (f) => f === file);
  const libPath = filePath(e.pack, file.path);
  const notes: string[] = [];
  const base = o.filename ? o.filename.replace(/[\\/]/g, '_') : `${e.item.id}`;
  const wantFmt = o.format && o.format !== 'original' ? o.format : file.format;
  const destDir = o.destDir ? resolve(o.destDir) : undefined;

  let outPath: string;
  let fmt = file.format;
  let info: { duration?: number; width?: number; height?: number; hasAudio: boolean; hasAlpha: boolean; sizeBytes?: number } = {
    duration: e.item.duration,
    width: file.width ?? e.item.width,
    height: file.height ?? e.item.height,
    hasAudio: e.item.has_audio,
    hasAlpha: file.has_alpha ?? e.item.has_alpha,
    sizeBytes: file.bytes,
  };
  // An mp4 that isn't H.264/AAC (AV1, VP9, HEVC, Opus…) won't open in default players: transcode it.
  let transcode = false;
  if (exact && file.format === 'mp4' && !hasPrep(o.prep)) {
    try {
      const p = await probe(libPath);
      transcode = p.hasVideo && (p.videoCodec !== 'h264' || (p.hasAudio && p.audioCodec !== 'aac'));
    } catch {
      /* no ffprobe: keep the file as-is */
    }
  }
  if (!exact || hasPrep(o.prep) || transcode) {
    if (!(ALL_FORMATS as readonly string[]).includes(wantFmt)) throw new Error(`Unsupported format "${wantFmt}"`);
    const name = extname(base) ? base : `${base}.${wantFmt}`;
    const r = await prepareMeme({ ...(o.prep ?? {}), input: libPath, format: wantFmt as OutFormat, ...(destDir ? { output: join(destDir, name) } : {}) });
    outPath = r.path;
    fmt = r.format;
    info = r.info;
    notes.push(...r.notes);
    if (!exact) notes.push(`converted ${file.format} → ${r.format}`);
    if (transcode) notes.push('source codec is not universally playable — re-encoded to H.264/AAC mp4');
  } else if (destDir) {
    await mkdir(destDir, { recursive: true });
    const name = extname(base) ? base : `${base}.${file.format}`;
    outPath = join(destDir, name);
    if (resolve(outPath) !== resolve(libPath)) await copyFile(libPath, outPath);
  } else {
    outPath = libPath;
    notes.push('No dest_dir given: path points into the pack library (read-only — copy it before editing).');
  }

  // Audio companion: every video clip also ships as a standalone mp3 (never fails the fetch).
  let audioPath: string | undefined;
  if (o.audio !== false && (VIDEO_FORMATS as readonly string[]).includes(fmt) && fmt !== 'gif' && info.hasAudio) {
    try {
      const stem = extname(outPath) ? outPath.slice(0, -extname(outPath).length) : outPath;
      const a = await prepareMeme({ input: outPath, format: 'mp3', ...(destDir ? { output: `${stem}.mp3` } : {}) });
      audioPath = a.path;
    } catch (err) {
      notes.push(`mp3 companion skipped: ${(err as Error).message.split('\n')[0]}`);
    }
  }

  const license = e.item.license ?? e.pack.pack.license;
  const rights = rightsOf(e);
  if (rights === 'unverified') notes.push('Rights unverified: fine for personal/parody use; check before commercial publishing.');
  if (/BY/i.test(license)) notes.push(`License ${license} requires credit — put the attribution in the video description/credits.`);

  return {
    id: e.id,
    path: outPath,
    library_path: libPath,
    format: fmt,
    kind: e.item.kind,
    title: e.item.title,
    ...(info.duration ? { duration: info.duration } : {}),
    ...(info.width ? { size: `${info.width}x${info.height}` } : {}),
    has_audio: info.hasAudio,
    has_alpha: info.hasAlpha,
    ...(info.sizeBytes ? { bytes: info.sizeBytes } : {}),
    license,
    rights,
    ...(e.item.attribution ?? e.pack.pack.attribution ? { attribution: e.item.attribution ?? e.pack.pack.attribution } : {}),
    ...(audioPath ? { audio_path: audioPath } : {}),
    notes,
    ...snippets(outPath, e.item.kind, fmt, info.hasAudio),
  };
}

/** Ready-to-paste usage for Remotion (when the file sits under a public/ dir) and HyperFrames/HTML. */
function snippets(path: string, kind: string, fmt: string, audio: boolean): { remotion?: string; hyperframes?: string } {
  const parts = resolve(path).split(sep);
  const pub = parts.lastIndexOf('public');
  const out: { remotion?: string; hyperframes?: string } = {};
  const isAudio = ['mp3', 'wav', 'm4a', 'ogg'].includes(fmt);
  const isStill = ['png', 'jpg', 'webp'].includes(fmt);
  if (pub >= 0) {
    const rel = parts.slice(pub + 1).join('/');
    out.remotion = isAudio
      ? `<Sequence from={AT} durationInFrames={DUR}><Audio src={staticFile('${rel}')} volume={0.9} /></Sequence>`
      : isStill
        ? `<Sequence from={AT} durationInFrames={DUR}><Img src={staticFile('${rel}')} /></Sequence>`
        : fmt === 'gif'
          ? `<Sequence from={AT} durationInFrames={DUR}><Gif src={staticFile('${rel}')} /></Sequence> // @remotion/gif`
          : `<Sequence from={AT} durationInFrames={DUR}><OffthreadVideo src={staticFile('${rel}')}${fmt === 'webm' ? ' transparent' : ''}${audio ? '' : ' muted'} /></Sequence>`;
  }
  out.hyperframes = hyperframesSnippet(hyperframesSrc(path), kind, fmt, audio, isAudio, isStill);
  return out;
}

/**
 * The src for an HTML/HyperFrames page. The MCP server's cwd is wherever the client started it (often
 * not the project), so a cwd-relative path came out as "../../../../tmp/…". Prefer the project root
 * (the folder holding public/), then cwd when the file is inside it, else the absolute path.
 * Exported for tests.
 */
export function hyperframesSrc(path: string, cwd = process.cwd()): string {
  const abs = resolve(path);
  const parts = abs.split(sep);
  const pub = parts.lastIndexOf('public');
  if (pub > 0) return parts.slice(pub).join('/');
  const rel = relative(cwd, abs);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel.split(sep).join('/');
  return abs.split(sep).join('/');
}

function hyperframesSnippet(src: string, kind: string, fmt: string, audio: boolean, isAudio: boolean, isStill: boolean): string {
  return isAudio ? `<audio src="${src}" data-start="AT"></audio>` : isStill ? `<img src="${src}" data-start="AT" data-duration="DUR">` : `<video src="${src}" data-start="AT" data-duration="DUR"${audio ? '' : ' muted'} playsinline${kind === 'sticker' ? ' style="position:absolute"' : ''}></video>`;
}

export async function prepareClip(o: Omit<PrepOptions, 'input'> & { id?: string; input?: string }) {
  let input = o.input;
  if (o.id) {
    const e = getEntry(o.id);
    const main = e.item.files.find((f) => f.role === 'main') ?? e.item.files[0]!;
    await ensureItemFiles(e.pack, e.item, (f) => f === main);
    input = filePath(e.pack, main.path);
  }
  if (!input) throw new Error('Pass id or input.');
  return prepareMeme({ ...o, input });
}

/** Preview an item: contact sheet / still / waveform from the local file, or its thumbnail when not downloaded yet. */
export async function previewClip(id?: string, path?: string): Promise<PreviewImage> {
  if (path) return previewFile(path);
  if (!id) throw new Error('Pass id or path.');
  const e = getEntry(id);
  const caption = `${e.item.title} [${e.item.kind}, ${e.id}]${e.item.quote ? ` — "${e.item.quote}"` : ''}`;
  const main = e.item.files.find((f) => f.role === 'main') ?? e.item.files[0]!;
  const local = filePath(e.pack, main.path);
  if (existsSync(local)) return previewFile(local, caption);
  if (e.item.kind === 'sfx') {
    await ensureItemFiles(e.pack, e.item, (f) => f === main);
    return previewFile(local, caption);
  }
  if (e.item.thumb && existsSync(filePath(e.pack, e.item.thumb.path))) {
    return previewFile(filePath(e.pack, e.item.thumb.path), `${caption} (thumbnail — media not downloaded yet; fetch_clip downloads it)`);
  }
  await ensureItemFiles(e.pack, e.item, (f) => f === main);
  return previewFile(local, caption);
}
