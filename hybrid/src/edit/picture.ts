import { requireFfmpeg, run, runBuffer } from '../media/bin.ts';
import { isPurple } from '../media/prep.ts';
import { inputArgs, probe } from '../media/probe.ts';
import { HOP } from './audio.ts';
import type { Canvas } from './types.ts';

const FPS = 4;
const N = 24;

export interface Look {
  /** Stretches where the picture is one flat colour: fades, black intros, green screens before anyone walks in. */
  empty: [number, number][];
  /** Colour of the green or blue screen as #RRGGBB, if the clip is one. */
  screen?: string;
}

type Rgb = [number, number, number];

/** Saturated studio green or blue. Grass and sky have far more red and green in them, purple more red. */
const isKey = ([r, g, b]: Rgb) => (g > 120 && r < g * 0.6 && b < g * 0.65) || (b > 120 && r < b * 0.5 && g < b * 0.55 && !isPurple(r, g, b));

/** Judge raw RGB frames of size n x n, `fps` per second. */
export function lookAt(raw: Uint8Array, n = N, fps = FPS): Look {
  const size = n * n * 3;
  const frames = Math.floor(raw.length / size);
  const empty: [number, number][] = [];
  const keyed: Rgb[] = [];
  let withScreen = 0;
  let withPicture = 0;
  for (let f = 0; f < frames; f++) {
    const px: Rgb[] = [];
    for (let i = f * size; i < (f + 1) * size; i += 3) px.push([raw[i]!, raw[i + 1]!, raw[i + 2]!]);
    const mean = [0, 1, 2].map((c) => px.reduce((s, p) => s + p[c]!, 0) / px.length);
    const spread = Math.sqrt(px.reduce((s, p) => s + (p[0] - mean[0]!) ** 2 + (p[1] - mean[1]!) ** 2 + (p[2] - mean[2]!) ** 2, 0) / (px.length * 3));
    if (spread < 2.5) {
      const last = empty.at(-1);
      if (last && last[1] === f / fps) last[1] = (f + 1) / fps;
      else empty.push([f / fps, (f + 1) / fps]);
      continue;
    }
    withPicture++;
    const key = px.filter(isKey);
    if (key.length >= px.length * 0.12) {
      withScreen++;
      keyed.push(...key);
    }
  }
  const middle = (c: 0 | 1 | 2) => keyed.map((p) => p[c]).sort((a, b) => a - b)[keyed.length >> 1]!;
  const screen = withPicture && withScreen >= withPicture * 0.7 ? '#' + ([0, 1, 2] as const).map((c) => middle(c).toString(16).padStart(2, '0')).join('') : undefined;
  return { empty, ...(screen ? { screen } : {}) };
}

export async function lookAtFile(file: string, start = 0, duration?: number): Promise<Look> {
  const { ffmpeg } = requireFfmpeg();
  const raw = await runBuffer(ffmpeg, ['-v', 'error', ...(start ? ['-ss', String(start)] : []), ...inputArgs(file), ...(duration ? ['-t', String(duration)] : []), '-vf', `fps=${FPS},scale=${N}:${N}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return lookAt(raw);
}

/** Silence an envelope where there is nothing to see, so the best moment is one with a picture. */
export function hideEmpty(env: number[], empty: [number, number][]): number[] {
  const seen = env.map((v, i) => (empty.some(([a, b]) => i * HOP >= a && i * HOP < b) ? -90 : v));
  return seen.some((v) => v > -50) ? seen : env;
}

/** First moment with a picture. */
export function firstPicture(empty: [number, number][]): number {
  return empty[0]?.[0] === 0 ? empty[0][1] : 0;
}

/**
 * Put a keyed clip on a full frame: a still of the video at the moment the meme arrives, so it looks as if
 * the shot froze and the meme walked in. Without a video, a dark background.
 */
export async function overBackdrop(o: { keyed: string; output: string; canvas: Canvas; fill: boolean; video?: string; at: number }): Promise<void> {
  const { ffmpeg } = requireFfmpeg();
  const { width: W, height: H, fps } = o.canvas;
  // The sound of a film often outlasts its picture, so near the end there may be no frame left: step back to one.
  for (const back of o.video ? [0, 0.5, 2, 10, o.at] : [0]) {
    const input = o.video
      ? ['-ss', Math.max(0, o.at - back).toFixed(3), '-i', o.video]
      : ['-f', 'lavfi', '-i', `color=c=0x141414:s=${W}x${H}:r=${fps}:d=1`];
    const r = await run(ffmpeg, [
      '-v', 'error', '-y', ...input, ...inputArgs(o.keyed),
      '-filter_complex',
      `[0:v]trim=end_frame=1,setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=yuv420p,fps=${fps},tpad=stop=-1:stop_mode=clone[b];` +
        `[1:v]setpts=PTS-STARTPTS,fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=${o.fill ? `increase,crop=${W}:${H}` : 'decrease'}[f];[b][f]overlay=(W-w)/2:H-h:shortest=1[v]`,
      '-map', '[v]', '-map', '1:a?', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', o.output,
    ], { timeoutMs: 5 * 60_000 });
    if (r.code !== 0) throw new Error(`Could not put the green-screen clip over the video: ${r.stderr.slice(-300)}`);
    if ((await probe(o.output)).hasVideo) return;
  }
  throw new Error('Could not put the green-screen clip over the video: no picture found in it.');
}
