import { existsSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { ensureDir } from '../config.ts';
import { requireFfmpeg, run } from '../media/bin.ts';
import { toStereo } from '../media/prep.ts';
import { inputArgs, probe } from '../media/probe.ts';
import { DUCK_RAMP_SECONDS } from './rules.ts';
import { cellFor, sheet, type Cell } from './sheet.ts';
import { loudness } from './audio.ts';
import { footageOf, type Item, type Timeline, type VideoMap } from './types.ts';

const n = (x: number) => String(Math.round(x * 1000) / 1000);

/** Volume of the original audio over time: down while a meme plays over it, with short ramps. */
export function duckExpression(items: Item[]): string | undefined {
  const parts = items.filter((i) => i.duckDb < 0).map((i) => {
    const floor = 10 ** (i.duckDb / 20);
    const r = DUCK_RAMP_SECONDS;
    // 0 outside the item, 1 inside, straight ramps on both sides.
    const inside = `clip(min((t-${n(i.at - r)})/${r}\\,(${n(i.at + i.hold + r)}-t)/${r})\\,0\\,1)`;
    return `(1-${n(1 - floor)}*${inside})`;
  });
  return parts.length ? parts.join('*') : undefined;
}

/** The whole edit as one ffmpeg filter graph. Exported for tests. */
export function filterGraph(t: Timeline, video: { hasAudio: boolean; duration: number; channels?: number }, draft: boolean): { inputs: Item[]; graph: string } {
  const scale = draft ? Math.min(1, 720 / Math.max(t.canvas.width, t.canvas.height)) : 1;
  const even = (x: number) => Math.max(2, Math.round((x * scale) / 2) * 2);
  const W = even(t.canvas.width);
  const H = even(t.canvas.height);
  const fps = t.canvas.fps;
  const inputs = t.items.filter((i) => i.file);
  const index = (i: Item) => inputs.indexOf(i) + 1;
  const g: string[] = [];
  const audio = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';

  // 1. The original video, cut open wherever an insert pauses it.
  const inserts = t.items.filter((i) => i.mode === 'insert');
  const marks = [0, ...inserts.map((i) => Math.min(i.srcAt, video.duration)), video.duration];
  const pieces = marks.slice(1).map((end, k) => [marks[k]!, end] as const);
  const kept = pieces.map(([a, b]) => b - a > 0.5 / fps);
  const cuts = kept.filter(Boolean).length;
  g.push(`[0:v]fps=${fps},scale=${W}:${H},setsar=1,format=yuv420p${cuts > 1 ? `,split=${cuts}${pieces.map((_, k) => (kept[k] ? `[s${k}]` : '')).join('')}` : `[s${kept.indexOf(true)}]`}`);
  if (video.hasAudio) g.push(`[0:a]${toStereo(video.channels)},${audio},apad=whole_dur=${n(video.duration)}${cuts > 1 ? `,asplit=${cuts}${pieces.map((_, k) => (kept[k] ? `[t${k}]` : '')).join('')}` : `[t${kept.indexOf(true)}]`}`);
  else pieces.forEach(([a, b], k) => kept[k] && g.push(`anullsrc=r=48000:cl=stereo,atrim=0:${n(b - a)}[a${k}]`));
  const order: string[] = [];
  pieces.forEach(([a, b], k) => {
    if (kept[k]) {
      g.push(`[s${k}]trim=${n(a)}:${n(b)},setpts=PTS-STARTPTS[v${k}]`);
      if (video.hasAudio) g.push(`[t${k}]atrim=${n(a)}:${n(b)},asetpts=PTS-STARTPTS[a${k}]`);
      order.push(`[v${k}][a${k}]`);
    }
    const ins = inserts[k];
    if (!ins) return;
    g.push(`[${index(ins)}:v]fps=${fps},scale=${W}:${H},setsar=1,format=yuv420p,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${n(ins.hold)},trim=0:${n(ins.hold)}[iv${k}]`);
    g.push(ins.hasAudio ? `[${index(ins)}:a]${audio},volume=${ins.gainDb}dB,apad,atrim=0:${n(ins.hold)},asetpts=PTS-STARTPTS[ia${k}]` : `anullsrc=r=48000:cl=stereo,atrim=0:${n(ins.hold)}[ia${k}]`);
    order.push(`[iv${k}][ia${k}]`);
  });
  g.push(order.length > 1 ? `${order.join('')}concat=n=${order.length}:v=1:a=1[base][voice]` : `${order[0]!.replace('][', ']null[base];[')}anull[voice]`);

  // 2. Zooms change the picture itself, then full-frame clips cover it, then overlays go on top.
  let last = 'base';
  let k = 0;
  const window = (i: Item) => `enable='gte(t,${n(i.at - 0.0005)})*lt(t,${n(i.at + i.hold - 0.0005)})'`;
  for (const i of t.items.filter((x) => x.role === 'zoom')) {
    const z = i.zoom!;
    g.push(`[${last}]split[p${k}][q${k}];[q${k}]scale=${even(t.canvas.width * z)}:${even(t.canvas.height * z)},crop=${W}:${H}[r${k}];[p${k}][r${k}]overlay=${window(i)}[l${k}]`);
    last = `l${k++}`;
  }
  const shown = (i: Item) => `setpts=PTS-STARTPTS+${n(i.at)}/TB`;
  for (const i of t.items.filter((x) => x.role === 'cutaway' && x.mode === 'over')) {
    g.push(`[${index(i)}:v]fps=${fps},scale=${W}:${H},setsar=1,${shown(i)}[m${k}];[${last}][m${k}]overlay=${window(i)}:eof_action=pass[l${k}]`);
    last = `l${k++}`;
  }
  for (const i of t.items.filter((x) => x.role === 'overlay')) {
    const b = i.box!;
    g.push(`[${index(i)}:v]fps=${fps},scale=${even(t.canvas.width * b.w)}:-2,${shown(i)}[m${k}];[${last}][m${k}]overlay=x=${Math.round(W * b.x)}:y=${Math.round(H * b.y)}:${window(i)}:eof_action=pass[l${k}]`);
    last = `l${k++}`;
  }
  g.push(`[${last}]format=yuv420p[v]`);

  // 3. Sound: the original ducks under clips that play over it, everything is mixed at its planned level.
  const duck = duckExpression(t.items);
  const tracks = t.items.filter((i) => i.hasAudio && i.mode === 'over' && i.file);
  g.push(`[voice]${duck ? `volume='${duck}':eval=frame` : 'anull'}[mix0]`);
  tracks.forEach((i, j) => g.push(`[${index(i)}:a]${audio},atrim=0:${n(i.hold)},afade=t=out:st=${n(Math.max(0, i.hold - 0.06))}:d=0.06,volume=${i.gainDb}dB,asetpts=PTS-STARTPTS,adelay=${Math.round(i.at * 1000)}:all=1[mix${j + 1}]`));
  g.push(`${['[mix0]', ...tracks.map((_, j) => `[mix${j + 1}]`)].join('')}${tracks.length ? `amix=inputs=${tracks.length + 1}:duration=first:normalize=0,` : ''}alimiter=limit=0.89:level=0[a]`);
  return { inputs, graph: g.join(';') };
}

export interface Rendered {
  path: string;
  duration: number;
  lufs?: number;
  peakDb?: number;
}

export function defaultRenderPath(source: string, draft: boolean): string {
  const ext = extname(source);
  return `${source.slice(0, source.length - ext.length)}.memes${draft ? '.draft' : ''}.mp4`;
}

/** Render the finished edit. Writes a new file; the original video is never touched. */
export async function renderTimeline(dir: string, t: Timeline, video: VideoMap, o: { draft: boolean; output?: string }): Promise<Rendered> {
  const { ffmpeg } = requireFfmpeg();
  if (video.source && !footageOf(video)) throw new Error('There is no picture to render onto yet, only sound. Use export and render the film with its own tool, then check it with review_file.');
  if (!video.source || !existsSync(video.source)) throw new Error('Nothing to render onto: the plan has no video file (or it moved). Run read_video with the video again.');
  const out = resolve(o.output ?? defaultRenderPath(video.source, o.draft));
  if (out === resolve(video.source)) throw new Error('The output would overwrite the original video. Choose another path.');
  ensureDir(dirname(out));
  const info = await probe(video.source);
  const { inputs, graph } = filterGraph(t, { hasAudio: info.hasAudio, channels: info.channels, duration: Math.min(video.canvas.duration, info.duration ?? Infinity) }, o.draft);
  const r = await run(
    ffmpeg,
    [
      '-hide_banner', '-v', 'error', '-y', '-i', video.source,
      ...inputs.flatMap((i) => inputArgs(join(resolve(dir), i.file!))),
      '-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-t', n(t.total),
      '-c:v', 'libx264', ...(o.draft ? ['-preset', 'ultrafast', '-crf', '28'] : ['-preset', 'medium', '-crf', '18']),
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out,
    ],
    { timeoutMs: 60 * 60_000 },
  );
  if (r.code !== 0) throw new Error(`ffmpeg could not render the edit: ${r.stderr.slice(-600)}`);
  const [done, level] = await Promise.all([probe(out), loudness(out)]);
  return { path: out, duration: done.duration ?? 0, ...level };
}

/** Four frames per beat from the finished video: just before, its first and last, and just after. */
export async function reviewSheet(file: string, t: Timeline): Promise<{ image: Buffer; rows: string[] }> {
  const step = 2 / t.canvas.fps;
  const shown = t.items.filter((i) => i.role !== 'sound');
  const items = shown.length ? shown : t.items;
  const clamp = (x: number) => Math.min(Math.max(0, x), t.total - step);
  const cells: Cell[][] = items.map((i) => [i.at - step * 1.5, i.at + Math.min(0.15, i.hold / 3), i.at + i.hold - step * 1.5, i.at + i.hold + step].map((at) => ({ src: file, at: clamp(at) })));
  return { image: await sheet(cells, cellFor(t.canvas.width, t.canvas.height, 260)), rows: items.map((i) => i.beat) };
}
