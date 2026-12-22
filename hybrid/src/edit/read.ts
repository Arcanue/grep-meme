import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireFfmpeg, run } from '../media/bin.ts';
import { probe } from '../media/probe.ts';
import { transcribe } from './asr.ts';
import { HOP, decodeMono, envelope, islands, loudMoments, loudness, pausesBetween } from './audio.ts';
import { loadPlan, planPath, savePlan } from './plan.ts';
import { budget } from './rules.ts';
import { cellFor, sheet, type Cell } from './sheet.ts';
import { clock, estimate, r3, readTranscript, toLines, type Chunk } from './transcript.ts';
import type { Canvas, Line, MemePlan, Style, VideoMap } from './types.ts';

export interface ReadOptions {
  dir: string;
  video?: string;
  transcript?: string;
  script?: string;
  /** Run offline speech recognition when there is no transcript (default true). */
  transcribe?: boolean;
  language?: string;
  region?: string;
  style?: Style;
  purpose?: 'personal' | 'commercial';
  canvas?: Partial<Canvas>;
}

/** Videos longer than this need a transcript file, or an explicit transcribe: true. */
const AUTO_TRANSCRIBE_SECONDS = 20 * 60;
const FRAMES = 8;

async function sceneCuts(file: string): Promise<number[]> {
  const { ffmpeg } = requireFfmpeg();
  const r = await run(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-an', '-vf', "scale=320:-2,select='gt(scene,0.3)',showinfo", '-f', 'null', '-'], { timeoutMs: 15 * 60_000 });
  return [...r.stderr.matchAll(/pts_time:\s*([\d.]+)/g)].map((m) => r3(Number(m[1])));
}

/**
 * Turn a video (or a script for a video that doesn't exist yet) into a map the agent can write jokes
 * against: numbered lines with times and the quiet after each, cuts, loud moments, size and loudness.
 */
export async function readVideo(o: ReadOptions): Promise<{ plan: MemePlan; image?: Buffer; notes: string[]; frameTimes: number[] }> {
  const notes: string[] = [];
  const source = o.video ? resolve(o.video) : undefined;
  if (source && !existsSync(source)) throw new Error(`Video not found: ${source}`);
  if (o.transcript && !existsSync(resolve(o.transcript))) throw new Error(`Transcript not found: ${resolve(o.transcript)}`);
  if (!source && !o.transcript && !o.script) throw new Error('Pass video, or transcript / script when the video does not exist yet.');

  const info = source ? await probe(source) : undefined;
  const given = o.transcript ? readTranscript(resolve(o.transcript)) : o.script ? { chunks: estimate(o.script), timed: false } : undefined;
  if (given && !given.chunks.length) throw new Error('The script or transcript has no text in it.');

  const spoken = given?.chunks.at(-1)?.end ?? 0;
  const canvas: Canvas = {
    width: o.canvas?.width ?? info?.width ?? 1920,
    height: o.canvas?.height ?? info?.height ?? 1080,
    fps: o.canvas?.fps ?? info?.fps ?? 30,
    duration: r3(o.canvas?.duration ?? info?.duration ?? spoken),
  };

  let sound: [number, number][] = [];
  let pauses: [number, number][] = [];
  let peaks: number[] = [];
  let lufs: number | undefined;
  let cuts: number[] = [];
  if (source) {
    const [env, level, found] = await Promise.all([
      info!.hasAudio ? decodeMono(source).then((pcm) => envelope(pcm)) : Promise.resolve([] as number[]),
      info!.hasAudio ? loudness(source) : Promise.resolve({} as { lufs?: number }),
      info!.hasVideo ? sceneCuts(source) : Promise.resolve([] as number[]),
    ]);
    sound = islands(env);
    pauses = env.length ? pausesBetween(sound, Math.max(canvas.duration, env.length * HOP)).map(([a, b]) => [r3(a), r3(b)] as [number, number]) : [];
    peaks = loudMoments(env).map(r3);
    lufs = level.lufs;
    cuts = found;
  }

  let chunks: Chunk[] = given?.chunks ?? [];
  let transcript: VideoMap['transcript'] = given ? (given.timed ? 'file' : 'script') : 'none';
  let language = o.language?.toLowerCase();
  if (!given && info?.hasAudio && sound.length && o.transcribe !== false) {
    if (canvas.duration > AUTO_TRANSCRIBE_SECONDS && !o.transcribe) {
      notes.push(`The video is ${Math.round(canvas.duration / 60)} minutes long, so it was not transcribed. Pass a transcript file, or transcribe: true to do it here.`);
    } else {
      const t = await transcribe(source!, language, pauses);
      if (t?.chunks.length) {
        chunks = t.chunks;
        transcript = 'whisper';
        language ??= t.language;
        notes.push(`Transcribed on this machine${t.language ? ` (language: ${t.language})` : ''}. Names, numbers and mixed-language speech can be wrong; pass a transcript if you have one.`);
      } else if (!t) notes.push('No transcript, and offline speech recognition is off or its model could not be downloaded. Lines show when someone speaks, not what they say. Pass a transcript to fix that.');
    }
  }

  let lines: Line[];
  if (chunks.length) lines = toLines(chunks, transcript === 'script' ? [] : pauses, canvas.duration);
  else {
    lines = sound.map(([a, b], i) => ({ n: i + 1, start: r3(a), end: r3(b), text: '', gap: r3((sound[i + 1]?.[0] ?? canvas.duration) - b) }));
    if (lines.length) transcript = 'speech';
  }
  if (transcript === 'script') notes.push('Timings are estimates from the script (about 2.6 words per second). Run read_video again on the recorded video before placing anything.');

  const video: VideoMap = { ...(source ? { source } : {}), hasAudio: !!info?.hasAudio, canvas, lines, pauses, cuts, peaks, ...(lufs !== undefined ? { lufs } : {}), ...(language ? { language } : {}), transcript };
  const old = existsSync(planPath(o.dir)) ? loadPlan(o.dir) : undefined;
  if (old?.beats.length) notes.push(`Kept ${old.beats.length} beat(s) from the existing plan.`);
  const plan: MemePlan = {
    version: 1,
    video,
    audience: { ...(o.language || language ? { language: o.language?.toLowerCase() ?? language } : {}), ...(o.region ?? old?.audience.region ? { region: (o.region ?? old?.audience.region)!.toUpperCase() } : {}) },
    style: o.style ?? old?.style ?? 'balanced',
    purpose: o.purpose ?? old?.purpose ?? 'personal',
    beats: old?.beats ?? [],
    updated: '',
  };
  savePlan(o.dir, plan);

  let image: Buffer | undefined;
  const frameTimes: number[] = [];
  if (source && info!.hasVideo) {
    for (let i = 0; i < FRAMES; i++) frameTimes.push(r3(((i + 0.5) * canvas.duration) / FRAMES));
    const cells: Cell[] = frameTimes.map((at) => ({ src: source, at }));
    const vertical = canvas.height > canvas.width;
    image = await sheet(vertical ? [cells] : [cells.slice(0, FRAMES / 2), cells.slice(FRAMES / 2)], cellFor(canvas.width, canvas.height));
  }
  return { plan, image, notes, frameTimes };
}

const MAX_LINES = 300;

/** The map as text: one row per line, so the agent can anchor a beat by line number. */
export function describeVideo(plan: MemePlan, extra: { notes: string[]; frameTimes: number[] }): string {
  const { video: v } = plan;
  const c = v.canvas;
  const b = budget(c.duration, plan.style);
  const out = [
    `${v.source ?? 'No video yet'} · ${c.width}x${c.height} · ${c.fps} fps · ${clock(c.duration)}${v.lufs !== undefined ? ` · ${v.lufs} LUFS` : ''}${v.language ? ` · language ${v.language}` : ''}`,
    `Style ${plan.style}: ${b.min === b.max ? b.max : `${b.min} to ${b.max}`} meme moment(s) for this length. Purpose: ${plan.purpose}.`,
    '',
    'Lines (number, time, text, quiet after it):',
  ];
  const near = (t: number, l: Line) => t >= l.start - 0.1 && t <= l.end + 0.1;
  for (const l of v.lines.slice(0, MAX_LINES)) {
    const marks = [l.gap >= 0.3 ? `${l.gap.toFixed(1)}s quiet` : '', v.peaks.some((p) => near(p, l)) ? 'loud' : '', v.cuts.some((t) => near(t, l)) ? 'cut' : ''].filter(Boolean).join(', ');
    out.push(`${String(l.n).padStart(3)}  ${clock(l.start)}-${clock(l.end)}  ${l.text || '(speech)'}${marks ? `  [${marks}]` : ''}`);
  }
  if (!v.lines.length) out.push('  (none: place beats with "at" in seconds)');
  if (v.lines.length > MAX_LINES) out.push(`  … ${v.lines.length - MAX_LINES} more lines in ${'meme-plan.json'}`);
  if (v.cuts.length) out.push('', `Cuts: ${v.cuts.slice(0, 60).map(clock).join(' ')}`);
  if (v.peaks.length) out.push(`Loud moments: ${v.peaks.map(clock).join(' ')}`);
  if (extra.frameTimes.length) out.push(`Frames in the image, left to right then down: ${extra.frameTimes.map(clock).join(' ')}`);
  if (extra.notes.length) out.push('', ...extra.notes.map((n) => `Note: ${n}`));
  return out.join('\n');
}
