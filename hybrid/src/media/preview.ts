import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getMeme } from '../engine.ts';
import type { MemeResult } from '../types.ts';
import { http, localPath, overlap } from '../util.ts';
import { findFfmpeg, runBuffer } from './bin.ts';
import { cellFor, sheet } from '../edit/sheet.ts';
import { inputArgs, probe } from './probe.ts';

export interface PreviewImage {
  data: string; // base64
  mimeType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  caption: string;
}

/** 4-frame contact sheet (JPEG) of a local file or remote video URL, so the agent can *see* the meme. */
async function contactSheet(input: string, duration?: number, frames = 4): Promise<Buffer> {
  const { ffmpeg } = findFfmpeg();
  if (!ffmpeg) throw new Error('ffmpeg needed for previews');
  const d = duration && duration > 0 ? duration : 4;
  const vf = `fps=${(frames / d).toFixed(4)},scale=320:-2,tile=${frames}x1:padding=4:color=white`;
  return runBuffer(ffmpeg, ['-v', 'error', ...inputArgs(input), '-vf', vf, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4', '-'], 60_000);
}

async function stillFrame(input: string): Promise<Buffer> {
  const { ffmpeg } = findFfmpeg();
  if (!ffmpeg) throw new Error('ffmpeg needed for previews');
  return runBuffer(ffmpeg, ['-v', 'error', ...inputArgs(input), '-frames:v', '1', '-vf', 'scale=480:-2', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4', '-'], 30_000);
}

export async function previewLocal(path: string): Promise<PreviewImage> {
  const p = resolve(path);
  if (!existsSync(p)) throw new Error(`File not found: ${p}`);
  const info = await probe(p);
  if (!info.hasVideo) throw new Error('Audio-only file: nothing to preview visually.');
  const d = info.duration ?? 0;
  // Longer files get twice the frames: this is how a caller finds the moment to trim to.
  const n = d > 5 ? 8 : 4;
  const times = d > 0.3 ? Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) * d * 100) / n) / 100) : [];
  const cells = times.map((at) => ({ src: p, at }));
  const buf = times.length ? await sheet(n > 4 ? [cells.slice(0, 4), cells.slice(4)] : [cells], cellFor(info.width ?? 16, info.height ?? 9, 280)) : await stillFrame(p);
  return { data: buf.toString('base64'), mimeType: 'image/jpeg', caption: `${p} — ${info.width}x${info.height}${info.duration ? `, ${info.duration}s` : ''}${info.hasAlpha ? ', transparent' : ''}${times.length ? `, frames at ${times.join(', ')} s` : ''}` };
}

async function remoteImage(url: string): Promise<{ buf: Buffer; mime: PreviewImage['mimeType'] }> {
  const res = await http(url, { timeoutMs: 15_000 });
  const type = res.headers.get('content-type') ?? '';
  const buf = Buffer.from(await res.arrayBuffer());
  const mime = (type.includes('png') ? 'image/png' : type.includes('gif') ? 'image/gif' : type.includes('webp') ? 'image/webp' : 'image/jpeg') as PreviewImage['mimeType'];
  return { buf, mime };
}

export async function previewMeme(id: string): Promise<PreviewImage> {
  const m: MemeResult | undefined = await getMeme(id);
  if (!m) throw new Error(`Unknown meme id "${id}". Run search_memes first.`);
  if (m.kind === 'sfx') throw new Error('Sound effects have no visual preview — check title/duration instead.');
  const caption = `${m.title} [${m.kind}, ${m.source}]`;

  // Video-ish media with a direct mp4: build a contact sheet straight from the URL (shows motion).
  const mp4 = m.media.find((v) => v.format === 'mp4');
  if (mp4 && findFfmpeg().ffmpeg) {
    try {
      const buf = await contactSheet(localPath(mp4.url), m.duration);
      return { data: buf.toString('base64'), mimeType: 'image/jpeg', caption };
    } catch {}
  }
  let url = m.previewUrl;
  if (!url && m.recipe) {
    // Index entries: look at the best YouTube candidate's thumbnail without downloading.
    const { resolveRecipe } = await import('../providers/youtube.ts');
    const r = await resolveRecipe(m.id, m.recipe, { title: m.title, quote: m.quote, tags: m.tags, kind: m.kind });
    const vid = /[?&]v=([\w-]{11})|youtu\.be\/([\w-]{11})|shorts\/([\w-]{11})/.exec(r.url);
    const v = vid?.[1] ?? vid?.[2] ?? vid?.[3];
    if (v) url = `https://i.ytimg.com/vi/${v}/hqdefault.jpg`;
    if (r.title && overlap(m.title, r.title) < 0.3) {
      return { ...(await toPreview(url, caption)), caption: `${caption} — best match: "${r.title}" (weak title match; verify)` };
    }
  }
  if (!url) url = m.media.find((v) => ['png', 'jpg', 'webp', 'gif'].includes(v.format))?.url;
  if (!url) throw new Error('No preview available for this item.');
  return toPreview(url, caption);
}

async function toPreview(url: string | undefined, caption: string): Promise<PreviewImage> {
  if (!url) throw new Error('No preview available for this item.');
  if (url.startsWith('file:')) return { ...(await previewLocal(localPath(url))), caption };
  const { buf, mime } = await remoteImage(url);
  // Big animated GIF/WebP → convert to a compact JPEG contact sheet.
  if ((mime === 'image/gif' || mime === 'image/webp') && buf.length > 700_000 && findFfmpeg().ffmpeg) {
    try {
      const sheet = await contactSheet(url);
      return { data: sheet.toString('base64'), mimeType: 'image/jpeg', caption };
    } catch {}
  }
  return { data: buf.toString('base64'), mimeType: mime, caption };
}
