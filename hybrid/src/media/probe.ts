import { statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { findFfmpeg, requireFfmpeg, run, runBuffer } from './bin.ts';

export interface ProbeInfo {
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  hasAlpha: boolean;
  /** Audio channels. */
  channels?: number;
  videoCodec?: string;
  audioCodec?: string;
  sizeBytes: number;
}

const webmCodecs = new Map<string, string | undefined>();

/** Video codec of a .webm (vp8 / vp9 / av1), via a quick synchronous ffprobe; cached until the file changes. */
function webmCodec(path: string): string | undefined {
  const st = statSync(path, { throwIfNoEntry: false });
  const key = `${path}|${st?.mtimeMs}|${st?.size}`;
  if (webmCodecs.has(key)) return webmCodecs.get(key);
  const { ffprobe } = findFfmpeg();
  let codec: string | undefined;
  if (ffprobe) {
    const r = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', path], { encoding: 'utf8', timeout: 20_000 });
    codec = r.status === 0 ? r.stdout.trim().split('\n')[0]?.trim() || undefined : undefined;
  }
  webmCodecs.set(key, codec);
  return codec;
}

export function inputArgs(path: string): string[] {
  if (!/\.webm$/i.test(path)) return ['-i', path];
  // ffmpeg's native VP8/VP9 decoders drop the alpha channel; libvpx keeps it. Pick the libvpx decoder
  // that matches the codec: forcing libvpx-vp9 on every .webm broke VP8 (Reddit/4chan) and AV1 files.
  const codec = webmCodec(path);
  if (codec === 'vp9') return ['-c:v', 'libvpx-vp9', '-i', path];
  if (codec === 'vp8') return ['-c:v', 'libvpx', '-i', path];
  return ['-i', path];
}

/** Pixel formats that carry an alpha plane. Matching a bare "a" also caught "pal8" and "gray". */
const ALPHA_PIX = /^(yuva|rgba|bgra|argb|abgr|gbrap|ya[0-9]|rgba64|bgra64)/;

/**
 * Which alpha check a stream needs:
 *  - 'yes' / 'no' when the pixel format settles it;
 *  - 'sample' for GIF (ffmpeg always decodes it as bgra), palette PNG (pal8) and alpha-capable
 *    still/animated image codecs, where only the pixels tell whether anything is transparent.
 * Exported for tests.
 */
export function alphaFromStream(codec: string | undefined, pixFmt: string | undefined, alphaTag?: string): 'yes' | 'no' | 'sample' {
  if (alphaTag === '1') return 'yes';
  const pf = pixFmt ?? '';
  if (/^(gif|png|apng|webp)$/.test(codec ?? '')) return pf === 'pal8' || ALPHA_PIX.test(pf) ? 'sample' : 'no';
  if (pf === 'pal8') return 'sample';
  return ALPHA_PIX.test(pf) ? 'yes' : 'no';
}

/** Decode a few frames to RGBA and report whether any pixel is noticeably transparent. (Without eof_action, ffmpeg 9 gives no frame for a still picture.) */
async function samplesHaveAlpha(path: string): Promise<boolean> {
  const { ffmpeg } = requireFfmpeg();
  const N = 64;
  try {
    const buf = await runBuffer(ffmpeg, ['-v', 'error', ...inputArgs(path), '-vf', `fps=4:eof_action=pass,scale=${N}:${N}:flags=neighbor`, '-frames:v', '6', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], 30_000);
    for (let i = 3; i < buf.length; i += 4) if (buf[i]! < 250) return true;
    return false;
  } catch {
    return false;
  }
}

export async function probe(path: string): Promise<ProbeInfo> {
  const { ffprobe } = requireFfmpeg();
  const r = await run(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path], { timeoutMs: 30_000 });
  if (r.code !== 0) throw new Error(`ffprobe failed for ${path}: ${r.stderr.slice(-300)}`);
  const j = JSON.parse(r.stdout) as {
    format?: { duration?: string };
    streams?: { codec_type: string; codec_name?: string; width?: number; height?: number; channels?: number; pix_fmt?: string; avg_frame_rate?: string; duration?: string; tags?: Record<string, string>; side_data_list?: { rotation?: number }[] }[];
  };
  const v = j.streams?.find((s) => s.codec_type === 'video');
  const a = j.streams?.find((s) => s.codec_type === 'audio');
  const fpsParts = v?.avg_frame_rate?.split('/').map(Number);
  const fps = fpsParts && fpsParts[1] ? fpsParts[0]! / fpsParts[1] : undefined;
  const dur = Number(j.format?.duration ?? v?.duration ?? a?.duration);
  // Phones store upright video sideways plus a rotation; report the size people see (ffmpeg rotates on decode).
  const sideways = Math.abs(v?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0) % 180 === 90;
  const alphaTag = v?.tags?.alpha_mode ?? v?.tags?.ALPHA_MODE;
  const alphaKind = v ? alphaFromStream(v.codec_name, v.pix_fmt, alphaTag) : 'no';
  const hasAlpha = alphaKind === 'yes' || (alphaKind === 'sample' && (await samplesHaveAlpha(path)));
  return {
    duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur * 1000) / 1000 : undefined,
    width: sideways ? v?.height : v?.width,
    height: sideways ? v?.width : v?.height,
    fps: fps && Number.isFinite(fps) ? Math.round(fps * 100) / 100 : undefined,
    hasVideo: !!v,
    hasAudio: !!a,
    hasAlpha,
    channels: a?.channels,
    videoCodec: v?.codec_name,
    audioCodec: a?.codec_name,
    sizeBytes: statSync(path).size,
  };
}
