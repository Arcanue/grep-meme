import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireFfmpeg, run } from '../media/bin.ts';
import { probe } from '../media/probe.ts';
import { transcribe } from './asr.ts';
import { HOP, decodeMono, envelope, islands, loudMoments, loudness, pausesBetween } from './audio.ts';
import { loadPlan, planPath, savePlan } from './plan.ts';
import { budget } from './rules.ts';
import { cellFor, sheet, type Cell } from './sheet.ts';
import { clock, estimate, follow, r3, readTranscript, spread, toLines, type Chunk } from './transcript.ts';
import type { Canvas, Line, MemePlan, Style, VideoMap } from './types.ts';

export interface ReadOptions {
  dir: string;
  video?: string;
  transcript?: string;
  script?: string;
  /** What is on screen when, for a film made in code with nobody talking. */
  scenes?: { text: string; start: number; end: number }[];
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
  const r = await run(ffmpeg, ['-hide_banner', '-nostats', '-v', 'error', '-i', file, '-an', '-vf', "scale=320:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-", '-f', 'null', '-'], { timeoutMs: 15 * 60_000 });
  return findCuts([...r.stdout.matchAll(/pts_time:\s*([\d.]+)\s+lavfi\.scene_score=([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]));
}

/**
 * Cuts from how much each frame differs from the last. A big change is a cut. So is a small one that comes out
 * of nowhere: from one dark screen to the next hardly anything changes, but nothing moves around it either.
 */
export function findCuts(scores: [time: number, score: number][]): number[] {
  return scores
    .filter(([, s], i) => {
      if (i === 0 || s > 0.3) return i > 0;
      if (s < 0.02) return false;
      const around = scores.slice(Math.max(1, i - 8), i + 9).filter((x) => x !== scores[i]);
      return around.every(([, o]) => o < s / 12);
    })
    .map(([t]) => r3(t));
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
  const scenes = o.scenes?.length ? [...o.scenes].sort((a, b) => a.start - b.start) : undefined;
  const wrong = scenes?.find((s, i) => s.end <= s.start || (i > 0 && s.start < scenes[i - 1]!.end - 0.01));
  if (wrong) throw new Error(`Scene "${wrong.text}" ends before it starts, or overlaps the one before it.`);
  if (!source && !o.transcript && !o.script && !scenes && !o.canvas?.duration) {
    throw new Error('Pass what exists so far: video (a render or the voice-over), transcript, scenes, script, or at least canvas.duration.');
  }
  const old = existsSync(planPath(o.dir)) ? loadPlan(o.dir) : undefined;

  const info = source ? await probe(source) : undefined;
  const given = o.transcript ? readTranscript(resolve(o.transcript)) : o.script ? { chunks: estimate(o.script), timed: false } : undefined;
  if (given && !given.chunks.length) throw new Error('The script or transcript has no text in it.');

  const spoken = Math.max(given?.chunks.at(-1)?.end ?? 0, scenes?.at(-1)?.end ?? 0);
  // A voice-over has no size, so keep the one the plan already has.
  const before = old?.video.canvas;
  const canvas: Canvas = {
    width: o.canvas?.width ?? info?.width ?? before?.width ?? 1920,
    height: o.canvas?.height ?? info?.height ?? before?.height ?? 1080,
    fps: o.canvas?.fps ?? info?.fps ?? before?.fps ?? 30,
    // Scenes can go on after the last word of a voice-over. Only a picture says how long the film is.
    duration: r3(o.canvas?.duration ?? (info?.duration === undefined ? spoken : info.hasVideo ? info.duration : Math.max(info.duration, scenes?.at(-1)?.end ?? 0))),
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

  if (scenes && !chunks.length) {
    chunks = scenes;
    transcript = 'scenes';
  } else if (scenes) cuts = [...new Set([...cuts, ...scenes.slice(1).map((s) => r3(s.start))])].sort((a, b) => a - b);

  let lines: Line[];
  if (transcript === 'scenes') lines = chunks.map((c, i) => ({ n: i + 1, start: r3(c.start), end: r3(c.end), text: c.text, gap: r3(Math.max(0, (chunks[i + 1]?.start ?? canvas.duration) - c.end)) }));
  else if (chunks.length) lines = toLines(chunks, transcript === 'script' ? [] : pauses, canvas.duration);
  else {
    lines = sound.map(([a, b], i) => ({ n: i + 1, start: r3(a), end: r3(b), text: '', gap: r3((sound[i + 1]?.[0] ?? canvas.duration) - b) }));
    if (lines.length) transcript = 'speech';
  }
  // Word times are as rough as the rest of a script's timing, but they let a beat ask for a word now and find it later.
  if (transcript === 'script') lines = lines.map((l) => ({ ...l, words: spread(l) }));
  if (transcript === 'script') notes.push('Timings are estimates from the script (about 2.6 words per second). Cast and pick now. Before placing, run read_video again with the voice-over, the scene times or a draft render: beats find their lines again.');

  const video: VideoMap = { ...(source ? { source } : {}), hasAudio: !!info?.hasAudio, ...(info?.channels === 1 ? { mono: true } : {}), hasVideo: !!info?.hasVideo, canvas, lines, pauses, cuts, peaks, ...(lufs !== undefined ? { lufs } : {}), ...(language ? { language } : {}), transcript };
  if (old?.beats.length) notes.push(`Kept ${old.beats.length} beat(s) from the existing plan.`, ...followBeats(old, video));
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

  // Dense, unbroken speech is a different kind of film: there is no quiet to put a meme in.
  const talking = lines.reduce((s, l) => s + l.end - l.start, 0);
  const pace = (60 * lines.reduce((s, l) => s + l.text.split(/\s+/).filter(Boolean).length, 0)) / Math.max(1, talking);
  if (!o.style && plan.style !== 'narrated' && ['file', 'whisper'].includes(transcript) && canvas.duration >= 20 && pace >= 180 && talking / canvas.duration >= 0.88) {
    notes.push(`Quick narration: about ${Math.round(pace)} words a minute and hardly a pause. If pictures carry this film rather than a face on camera, call read_video again with style narrated.`);
  }

  let image: Buffer | undefined;
  const frameTimes: number[] = [];
  if (source && info!.hasVideo) {
    // One frame per shot when there are more shots than frames, so no screen goes unseen.
    const edges = [0, ...cuts, canvas.duration];
    const shots = edges.slice(1).map((end, i) => (edges[i]! + end) / 2);
    const most = 2 * FRAMES;
    if (shots.length <= FRAMES) for (let i = 0; i < FRAMES; i++) frameTimes.push(r3(((i + 0.5) * canvas.duration) / FRAMES));
    else for (let i = 0; i < Math.min(most, shots.length); i++) frameTimes.push(r3(shots[Math.floor((i * shots.length) / Math.min(most, shots.length))]!));
    const cells: Cell[] = frameTimes.map((at) => ({ src: source, at }));
    const across = canvas.height > canvas.width ? FRAMES : FRAMES / 2;
    image = await sheet(Array.from({ length: Math.ceil(cells.length / across) }, (_, i) => cells.slice(i * across, (i + 1) * across)), cellFor(canvas.width, canvas.height));
  }
  return { plan, image, notes, frameTimes };
}

/** Move beats to the lines they react to, wherever those are now, and say what changed. */
function followBeats(old: MemePlan, video: VideoMap): string[] {
  const notes: string[] = [];
  const length = Math.max(1, old.video.lines.at(-1)?.end ?? 1);
  for (const b of old.beats) {
    const n = b.afterLine ?? b.onLine;
    if (n === undefined || !b.anchorText) continue;
    const was = (old.video.lines.find((l) => l.n === n)?.start ?? 0) / length;
    const line = follow(b.anchorText, was, video.lines, b.afterLine !== undefined);
    if (!line) {
      notes.push(`${b.id}: the line it reacts to ("${b.anchorText}") is gone. Cast it again on another line, or remove it.`);
      continue;
    }
    if (line.n !== n) notes.push(`${b.id}: its line is now line ${line.n} (was ${n}).`);
    if (b.afterLine !== undefined) b.afterLine = line.n;
    else b.onLine = line.n;
    b.anchorText = line.text;
  }
  const { canvas: a } = old.video;
  const { canvas: c } = video;
  const refit = old.beats.filter((b) => b.role === 'cutaway' && b.asset);
  if (refit.length && (a.width !== c.width || a.height !== c.height || a.fps !== c.fps)) {
    notes.push(`The film is now ${c.width}x${c.height} at ${c.fps} fps, so these clips no longer fit; pick them again: ${refit.map((b) => b.id).join(', ')}.`);
  }
  return notes;
}

const MAX_LINES = 300;

/** The map as text: one row per line, so the agent can anchor a beat by line number. */
export function describeVideo(plan: MemePlan, extra: { notes: string[]; frameTimes: number[] }): string {
  const { video: v } = plan;
  const c = v.canvas;
  const b = budget(c.duration, plan.style);
  const out = [
    `${v.source ?? 'No video yet'}${v.source && v.hasVideo === false ? ' (sound only)' : ''} · ${c.width}x${c.height} · ${c.fps} fps · ${clock(c.duration)}${v.lufs !== undefined ? ` · ${v.lufs} LUFS` : ''}${v.language ? ` · language ${v.language}` : ''}`,
    `Style ${plan.style}: ${b.min === b.max ? b.max : `${b.min} to ${b.max}`} meme moment(s) for this length. An opening and an ending clip come on top. Purpose: ${plan.purpose}.`,
    '',
    v.transcript === 'scenes' ? 'Scenes, used as lines (number, time, what is on screen):' : 'Lines (number, time, text, quiet after it):',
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
