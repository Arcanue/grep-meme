import { statSync } from 'node:fs';
import { requireFfmpeg, run } from './bin.ts';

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

export function inputArgs(path: string): string[] {
  // The native VP9 decoder drops alpha; libvpx keeps it (harmless for opaque WebM).
  return /\.webm$/i.test(path) ? ['-c:v', 'libvpx-vp9', '-i', path] : ['-i', path];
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
  return {
    duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur * 1000) / 1000 : undefined,
    width: sideways ? v?.height : v?.width,
    height: sideways ? v?.width : v?.height,
    fps: fps && Number.isFinite(fps) ? Math.round(fps * 100) / 100 : undefined,
    hasVideo: !!v,
    hasAudio: !!a,
    hasAlpha: !!v && (/a/.test(v.pix_fmt?.replace(/^(gray|ya)/, '') ?? '') || alphaTag === '1' || /^(gif|png|webp)$/.test(v.codec_name ?? '') && /a|pal8/.test(v.pix_fmt ?? '')),
    channels: a?.channels,
    videoCodec: v?.codec_name,
    audioCodec: a?.codec_name,
    sizeBytes: statSync(path).size,
  };
}
