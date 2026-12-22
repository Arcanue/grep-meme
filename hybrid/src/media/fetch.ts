import { copyFileSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { ensureDir, paths } from '../config.ts';
import { getMeme } from '../engine.ts';
import { forgetResolved, resolveRecipe, type Resolution } from '../providers/youtube.ts';
import type { Kind, MediaVariant, MemeResult } from '../types.ts';
import { rejectionCount } from '../memory.ts';
import { download, extOf, hash, localPath, log, slugify } from '../util.ts';
import { findYtdlp, run, ytdlpBaseArgs } from './bin.ts';
import { ALL_FORMATS, AUDIO_FORMATS, IMAGE_FORMATS, VIDEO_FORMATS, prepareMeme, type OutFormat } from './prep.ts';
import { probe, type ProbeInfo } from './probe.ts';

export interface FetchOptions {
  id?: string;
  url?: string;
  format?: OutFormat | 'original';
  start?: number;
  end?: number;
  /** Copy the result here (e.g. your Remotion `public/memes` folder). */
  destDir?: string;
  filename?: string;
  /** Max video height for yt-dlp downloads (default 1080). */
  maxHeight?: number;
  /**
   * Also save an audio-only mp3 next to a video result (default true), so every meme is available both as
   * video+audio and as sound. Ignored when the result itself is audio or the source has no audio track.
   */
  audio?: boolean;
}

export interface FetchedMeme {
  path: string;
  cachePath: string;
  id: string;
  title: string;
  kind: Kind;
  format: string;
  duration?: number;
  width?: number;
  height?: number;
  hasAudio: boolean;
  hasAlpha: boolean;
  sizeBytes: number;
  sourceUrl?: string;
  /** The part of the source this file holds, in source seconds; absent when it is the whole thing. */
  trim?: { start?: number; end?: number };
  /** Title of the video a recipe resolved to. */
  resolvedTitle?: string;
  attribution?: string;
  license?: string;
  cached: boolean;
  /** Audio-only (mp3) companion of a video result, when one was produced. */
  audioPath?: string;
  audioCachePath?: string;
  notes: string[];
}

/** True when a file plays everywhere (Windows Media Player / QuickTime / browsers / phones): H.264 + AAC (or silent) in mp4. */
function isUniversalMp4(info: ProbeInfo): boolean {
  return info.hasVideo && info.videoCodec === 'h264' && (!info.hasAudio || info.audioCodec === 'aac');
}

const DIRECT_EXT = new Set(['mp4', 'webm', 'mov', 'gif', 'webp', 'mp3', 'wav', 'ogg', 'm4a', 'png', 'jpg', 'jpeg']);

function defaultFormat(kind: Kind): OutFormat | 'original' {
  switch (kind) {
    case 'clip':
    case 'gif':
      return 'mp4';
    case 'sticker':
      return 'webm';
    case 'sfx':
      return 'mp3';
    case 'image':
      return 'original';
  }
}

function fromUrl(url: string): MemeResult {
  const ext = extOf(url);
  if (ext && DIRECT_EXT.has(ext)) {
    const fmt = ext === 'jpeg' ? 'jpg' : ext;
    const kind: Kind = ['mp3', 'wav', 'ogg', 'm4a'].includes(fmt) ? 'sfx' : ['png', 'jpg'].includes(fmt) ? 'image' : fmt === 'gif' || fmt === 'webp' ? 'gif' : 'clip';
    return { id: `url:${hash(url)}`, source: 'index', kind, title: basename(new URL(url).pathname, `.${ext}`), tags: [], media: [{ url, format: fmt }], pageUrl: url };
  }
  // Any page yt-dlp understands: YouTube, Instagram reels, X/Twitter, Reddit, TikTok, …
  return { id: `url:${hash(url)}`, source: 'youtube', kind: 'clip', title: url, tags: [], media: [], recipe: { url }, pageUrl: url };
}

/** Pick the best direct rendition for the target format. */
export function pickVariant(media: MediaVariant[], target: OutFormat | 'original', kind: Kind): MediaVariant | undefined {
  if (!media.length) return undefined;
  const byQ = (fmt: string) => media.find((m) => m.format === fmt && (m.quality ?? 'hd') === 'hd') ?? media.find((m) => m.format === fmt);
  if (target === 'original') return media[0];
  if (kind === 'sticker' || target === 'webm' || target === 'mov') {
    // Need alpha: transparent webm > webp (animated, alpha) > gif (1-bit alpha) > anything.
    return media.find((m) => m.format === 'webm' && m.transparent) ?? byQ('webp') ?? byQ('gif') ?? byQ('webm') ?? byQ('mp4') ?? media[0];
  }
  if ((AUDIO_FORMATS as readonly string[]).includes(target)) return byQ(target) ?? byQ('mp3') ?? byQ('ogg') ?? media[0];
  if ((IMAGE_FORMATS as readonly string[]).includes(target)) return byQ(target) ?? byQ('png') ?? byQ('jpg') ?? byQ('webp') ?? media[0];
  return byQ(target) ?? byQ('mp4') ?? byQ('webm') ?? byQ('gif') ?? byQ('webp') ?? byQ('png') ?? byQ('jpg') ?? media[0];
}

async function ytdlpDownload(url: string, base: string, audioOnly: boolean, start?: number, end?: number, maxHeight = 1080): Promise<string> {
  const bin = await findYtdlp();
  const args = [...ytdlpBaseArgs(), '-o', `${base}.%(ext)s`, '--print', 'after_move:filepath', '--no-simulate'];
  if (audioOnly) args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
  else
    args.push(
      '-f',
      // Prefer H.264 + AAC (plays in every default player); fall back to anything and let ffmpeg transcode.
      `bv*[height<=${maxHeight}][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=${maxHeight}][ext=mp4]+ba[ext=m4a]/bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}]/bv*+ba/b`,
      '--merge-output-format',
      'mp4',
    );
  if (start !== undefined || end !== undefined) {
    args.push('--download-sections', `*${start ?? 0}-${end ?? 'inf'}`, '--force-keyframes-at-cuts');
  }
  args.push(url);
  const r = await run(bin, args, { timeoutMs: 10 * 60_000 });
  const file = r.stdout.trim().split('\n').filter(Boolean).at(-1);
  if (r.code !== 0 || !file || !existsSync(file)) {
    throw new Error(`yt-dlp failed for ${url}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ')}`);
  }
  return file;
}

function findCached(base: string): string | undefined {
  const dir = paths.media;
  const prefix = basename(base) + '.';
  if (!existsSync(dir)) return undefined;
  const f = readdirSync(dir).find((n) => n.startsWith(prefix) && !n.endsWith('.part') && !n.includes('.raw.'));
  return f ? join(dir, f) : undefined;
}

/**
 * Fetch a meme to local disk: resolves index recipes / YouTube via yt-dlp, downloads direct media from
 * APIs, trims, converts to the requested format and (optionally) copies it into your project.
 */
export async function fetchMeme(o: FetchOptions): Promise<FetchedMeme> {
  if (!o.id && !o.url) throw new Error('Pass an id (from search_memes) or a url.');
  const meme = o.id ? await getMeme(o.id) : fromUrl(o.url!);
  if (!meme) throw new Error(`Unknown meme id "${o.id}". Run search_memes first (ids are remembered after a search).`);

  const target = o.format ?? defaultFormat(meme.kind);
  if (target !== 'original' && !(ALL_FORMATS as readonly string[]).includes(target)) throw new Error(`Unsupported format "${target}"`);
  const notes: string[] = [];
  const intent = { title: meme.title, quote: meme.quote, tags: meme.tags, kind: meme.kind };
  const asked = o.start !== undefined || o.end !== undefined;
  // Times the caller gave replace the known window; the known window belongs to one video only.
  const windowOf = (r?: Resolution) => (asked ? { start: o.start, end: o.end } : { start: r?.start, end: r?.end });
  let resolved = meme.recipe && (await resolveRecipe(meme.id, meme.recipe, intent));
  ensureDir(paths.media);

  // A meme whose video was rejected gets a new cache slot, or the wrong download would come straight back.
  const rejected = meme.recipe ? rejectionCount(meme.id) : 0;
  const slot = (r?: Resolution) => {
    const w = windowOf(r);
    const key = `${meme.id}|${target}|${w.start ?? ''}|${w.end ?? ''}|${o.maxHeight ?? ''}${rejected ? `|r${rejected}` : ''}${r ? `|${r.url}` : ''}`;
    return join(paths.media, `${slugify(meme.title, 40)}-${hash(key, 8)}`);
  };
  let base = slot(resolved);
  let finalPath = findCached(base);
  const cached = !!finalPath;
  let sourceUrl = resolved?.url ?? meme.pageUrl;
  let resolvedTitle = resolved?.title;

  if (!finalPath) {
    const audioTarget = target !== 'original' && (AUDIO_FORMATS as readonly string[]).includes(target);
    let raw: string;
    let trimmedAlready = false;

    if (meme.recipe && resolved) {
      const get = (r: Resolution) => ytdlpDownload(r.url, `${base}.raw`, audioTarget || meme.kind === 'sfx', windowOf(r).start, windowOf(r).end, o.maxHeight);
      try {
        raw = await get(resolved);
      } catch (e) {
        // Link rot: drop the cached/pinned pick and fall back to a fresh search if the recipe has one.
        if (!meme.recipe.search) throw e;
        log(`download failed (${(e as Error).message}); re-searching`);
        forgetResolved(meme.id);
        const lost = resolved;
        resolved = await resolveRecipe(meme.id, { ...meme.recipe, url: undefined }, intent, { fresh: true, unavailable: lost.url });
        base = slot(resolved);
        raw = await get(resolved);
        notes.push(`the known source (${lost.url}) was unavailable; a search found "${resolved.title}" instead, so check that it is the right clip${lost.start !== undefined || lost.end !== undefined ? '. The known start and end do not apply to it' : ''}`);
      }
      sourceUrl = resolved.url;
      resolvedTitle = resolved.title;
      if (resolved.via === 'search') notes.push(`resolved via YouTube search → "${resolved.title}"`);
      trimmedAlready = windowOf(resolved).start !== undefined || windowOf(resolved).end !== undefined;
    } else {
      const v = pickVariant(meme.media, target, meme.kind);
      if (!v) throw new Error(`No downloadable media for ${meme.id}`);
      const ext = v.format === 'jpeg' ? 'jpg' : v.format || extOf(v.url) || 'bin';
      raw = `${base}.raw.${ext}`;
      if (v.url.startsWith('file:')) copyFileSync(localPath(v.url), raw);
      else await download(v.url, raw);
      sourceUrl = meme.pageUrl ?? v.url;
    }

    const rawExt = extname(raw).slice(1).toLowerCase();
    const wantExt = target === 'original' ? rawExt : target;
    const { start, end } = windowOf(resolved);
    const needsTrim = !trimmedAlready && (start !== undefined || end !== undefined);
    // A "matching" mp4 can still be AV1/VP9/HEVC/Opus inside, which default players can't open: re-encode those.
    const rawPlayable = wantExt !== 'mp4' || rawExt !== 'mp4' || isUniversalMp4(await probe(raw));
    if (!rawPlayable) notes.push('source codec is not universally playable — re-encoded to H.264/AAC mp4');
    if (wantExt === rawExt && !needsTrim && target !== 'webm' && rawPlayable) {
      finalPath = `${base}.${rawExt}`;
      copyFileSync(raw, finalPath);
    } else {
      const fmt = (ALL_FORMATS as readonly string[]).includes(wantExt) ? (wantExt as OutFormat) : 'mp4';
      const prepped = await prepareMeme({
        input: raw,
        output: `${base}.${fmt}`,
        format: fmt,
        start: needsTrim ? start : undefined,
        end: needsTrim ? end : undefined,
      });
      finalPath = prepped.path;
      notes.push(...prepped.notes);
    }
    rmSync(raw, { force: true });
  } else if (extname(finalPath) === '.mp4' && !isUniversalMp4(await probe(finalPath))) {
    // Cached by an older version before the playability fix (e.g. AV1): upgrade it in place once.
    const tmp = `${base}-upgrade.mp4`; // not matched by findCached, so a crash here never poisons the cache
    await prepareMeme({ input: finalPath, output: tmp, format: 'mp4' });
    renameSync(tmp, finalPath);
    notes.push('cached copy was not universally playable — re-encoded to H.264/AAC mp4');
  }

  const info: ProbeInfo = await probe(finalPath);
  let out = finalPath;
  const fmt = extname(finalPath).slice(1);
  const stem = o.filename ? o.filename.replace(extname(o.filename), '') : slugify(meme.title, 40);
  if (o.destDir) {
    const dir = ensureDir(resolve(o.destDir));
    const ext = extname(finalPath);
    const name = o.filename ? (extname(o.filename) ? o.filename : `${o.filename}${ext}`) : `${stem}${ext}`;
    out = join(dir, name);
    copyFileSync(finalPath, out);
  }

  // Audio companion: every video meme also ships as a standalone mp3 (never fails the fetch).
  let audioPath: string | undefined;
  let audioCachePath: string | undefined;
  const isVideoOut = (VIDEO_FORMATS as readonly string[]).includes(fmt);
  if (o.audio !== false && isVideoOut && fmt !== 'gif') {
    if (!info.hasAudio) {
      notes.push('no audio track in this meme, so no mp3 was produced');
    } else {
      try {
        audioCachePath = `${base}-audio.mp3`;
        if (!existsSync(audioCachePath)) await prepareMeme({ input: finalPath, output: audioCachePath, format: 'mp3' });
        audioPath = audioCachePath;
        if (o.destDir) {
          audioPath = join(resolve(o.destDir), `${stem}.mp3`);
          copyFileSync(audioCachePath, audioPath);
        }
      } catch (e) {
        audioPath = audioCachePath = undefined;
        notes.push(`mp3 companion skipped: ${(e as Error).message.split('\n')[0]}`);
      }
    }
  }
  if ((IMAGE_FORMATS as readonly string[]).includes(fmt) && meme.kind !== 'image') notes.push('exported a still frame');
  if (meme.greenScreen && !info.hasAlpha) notes.push('this is a green-screen clip: run prepare_meme with chroma_key:"auto" to make it transparent');

  return {
    path: out,
    cachePath: finalPath,
    id: meme.id,
    title: meme.title,
    kind: meme.kind,
    format: fmt,
    duration: info.duration,
    width: info.width,
    height: info.height,
    hasAudio: info.hasAudio,
    hasAlpha: info.hasAlpha,
    sizeBytes: info.sizeBytes,
    sourceUrl,
    resolvedTitle,
    ...(windowOf(resolved).start !== undefined || windowOf(resolved).end !== undefined ? { trim: windowOf(resolved) } : {}),
    attribution: meme.attribution,
    license: meme.license,
    cached,
    ...(audioPath ? { audioPath, audioCachePath } : {}),
    notes,
  };
}
