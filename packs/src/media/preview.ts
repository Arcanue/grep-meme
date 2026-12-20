import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { findFfmpeg, runBuffer } from './bin.ts';
import { inputArgs, probe } from './probe.ts';

export interface PreviewImage {
  data: string; // base64
  mimeType: 'image/jpeg' | 'image/png';
  caption: string;
}

function ff(): string {
  const { ffmpeg } = findFfmpeg();
  if (!ffmpeg) throw new Error('ffmpeg is needed for previews (brew install ffmpeg)');
  return ffmpeg;
}

/**
 * N-frame contact sheet so the agent can *see* motion. Transparent media is composited over a
 * checkerboard so alpha is visible.
 */
export async function contactSheet(input: string, duration: number | undefined, alpha?: { width: number; height: number }, frames = 4): Promise<Buffer> {
  const d = duration && duration > 0 ? duration : 4;
  const rate = (frames / d).toFixed(4);
  const out = ['-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4', '-'];
  if (alpha) {
    const W = 320;
    const H = Math.max(2, Math.round((W * alpha.height) / alpha.width / 2) * 2);
    const fc =
      `color=c=white:s=${W}x${H}:r=${rate},format=gray,geq=lum='if(mod(floor(X/16)+floor(Y/16),2),190,250)',format=rgba[bg];` +
      `[0:v]fps=${rate},scale=${W}:${H},format=rgba[fg];[bg][fg]overlay=shortest=1,tile=${frames}x1:padding=4:color=white`;
    try {
      return await runBuffer(ff(), ['-v', 'error', ...inputArgs(input), '-filter_complex', fc, ...out], 60_000);
    } catch {
      // Fall back to the plain sheet if the checkerboard graph fails on an odd input.
    }
  }
  return runBuffer(ff(), ['-v', 'error', ...inputArgs(input), '-vf', `fps=${rate},scale=320:-2,tile=${frames}x1:padding=4:color=white`, ...out], 60_000);
}

async function stillFrame(input: string): Promise<Buffer> {
  return runBuffer(ff(), ['-v', 'error', ...inputArgs(input), '-frames:v', '1', '-vf', 'scale=480:-2', '-f', 'image2pipe', '-vcodec', 'png', '-'], 30_000);
}

/** Waveform image for audio-only items (shows length, punch and silence at a glance). */
export async function waveform(input: string): Promise<Buffer> {
  return runBuffer(ff(), ['-v', 'error', '-i', input, '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=640x120:colors=0x3366CC:scale=sqrt', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-'], 30_000);
}

export async function previewFile(path: string, caption?: string): Promise<PreviewImage> {
  const p = resolve(path);
  if (!existsSync(p)) throw new Error(`File not found: ${p}`);
  const info = await probe(p);
  const cap = caption ?? `${p}`;
  const facts = [info.width && `${info.width}x${info.height}`, info.duration && `${info.duration}s`, info.hasAudio && 'audio', info.hasAlpha && 'transparent (checkerboard = alpha)'].filter(Boolean).join(', ');
  if (!info.hasVideo) {
    if (!info.hasAudio) throw new Error('No audio or video stream to preview.');
    return { data: (await waveform(p)).toString('base64'), mimeType: 'image/png', caption: `${cap} — waveform, ${facts}` };
  }
  const still = !info.duration || info.duration < 0.3 || /^(png|jpe?g)$/i.test(extname(p).slice(1));
  if (still) {
    if (/\.(png|jpe?g)$/i.test(p) && info.sizeBytes < 1_500_000) {
      return { data: readFileSync(p).toString('base64'), mimeType: /\.png$/i.test(p) ? 'image/png' : 'image/jpeg', caption: `${cap} — ${facts}` };
    }
    return { data: (await stillFrame(p)).toString('base64'), mimeType: 'image/png', caption: `${cap} — ${facts}` };
  }
  return { data: (await contactSheet(p, info.duration, info.hasAlpha && info.width && info.height ? { width: info.width, height: info.height } : undefined)).toString('base64'), mimeType: 'image/jpeg', caption: `${cap} — ${facts}` };
}
