import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { env } from '../config.ts';
import { tokens } from '../util.ts';
import { requireFfmpeg, run, runBuffer, which } from './bin.ts';
import { inputArgs, probe } from './probe.ts';

/**
 * find_moment: meme templates are 10–60 s long, padded with title cards, long speech and promo end
 * cards ("download link in description"). This finds the short, punchy part an editor actually wants,
 * from cheap ffmpeg signals:
 *  - audio loudness per 50 ms window → "sound islands" and onsets;
 *  - frame differences on a tiny grey proxy → scene cuts and static stretches (title/end cards);
 *  - optionally a cue word, located with a whisper CLI when one is installed.
 * The result feeds straight into prepare_meme {start, end}.
 */

export interface MomentCandidate {
  start: number;
  end: number;
  /** 0..1, higher is better. Comparable within one call only. */
  score: number;
  reason: string;
}

export interface MomentResult {
  path: string;
  duration: number;
  candidates: MomentCandidate[];
  /** Scene cut times (s). */
  cuts: number[];
  /** Static stretches (likely title/end cards or freeze frames), [start, end] in seconds. */
  still: [number, number][];
  notes: string[];
}

export interface MomentOptions {
  path: string;
  /** A word or phrase heard in the wanted moment (e.g. "wow"). Needs a whisper CLI to locate. */
  cue?: string;
  /** Transcription language for the cue (ISO 639-1). Default: "en" for Latin-script cues, else auto. */
  language?: string;
  /** How many candidates to return (default 3). */
  max?: number;
  /** Longest moment to propose, seconds (default 6). */
  maxLength?: number;
}

const WIN = 0.05; // audio analysis window, seconds
const FPS = 10; // video analysis rate
const VW = 64;
const VH = 36;

/** Mono 8 kHz PCM → loudness in dBFS per WIN-second window. */
async function audioEnvelope(path: string, ffmpeg: string): Promise<number[]> {
  const rate = 8000;
  const buf = await runBuffer(ffmpeg, ['-v', 'error', '-i', path, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'], 120_000);
  const per = Math.round(rate * WIN);
  const n = Math.floor(buf.length / 2 / per);
  const out: number[] = new Array(n);
  for (let w = 0; w < n; w++) {
    let sum = 0;
    for (let i = 0; i < per; i++) {
      const v = buf.readInt16LE((w * per + i) * 2) / 32768;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / per);
    out[w] = rms > 0 ? 20 * Math.log10(rms) : -100;
  }
  return out;
}

/** Mean absolute grey-level difference between consecutive frames of a tiny proxy (0..255). */
async function motionSeries(path: string, ffmpeg: string): Promise<number[]> {
  const buf = await runBuffer(ffmpeg, ['-v', 'error', ...inputArgs(path), '-an', '-vf', `fps=${FPS},scale=${VW}:${VH}:flags=area,format=gray`, '-f', 'rawvideo', '-'], 120_000);
  const size = VW * VH;
  const frames = Math.floor(buf.length / size);
  const diffs: number[] = [];
  for (let f = 1; f < frames; f++) {
    let d = 0;
    for (let i = 0; i < size; i++) d += Math.abs(buf[f * size + i]! - buf[(f - 1) * size + i]!);
    diffs.push(d / size);
  }
  return diffs; // diffs[k] = change from frame k to k+1, at time (k+1)/FPS
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))]!;
};
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Contiguous runs of `true`, as [startIndex, endIndexExclusive]. */
function runs(mask: boolean[]): [number, number][] {
  const out: [number, number][] = [];
  let s = -1;
  mask.forEach((m, i) => {
    if (m && s < 0) s = i;
    if (!m && s >= 0) {
      out.push([s, i]);
      s = -1;
    }
  });
  if (s >= 0) out.push([s, mask.length]);
  return out;
}

/** Find word timings with a whisper CLI (whisper-ctranslate2 / openai-whisper), if installed. */
async function locateCue(path: string, cue: string, notes: string[], language?: string): Promise<{ start: number; end: number; word: string }[]> {
  const bin = env('GREP_MEME_WHISPER') ?? which('whisper-ctranslate2') ?? which('whisper');
  if (!bin) {
    notes.push(`cue "${cue}" not located: no whisper CLI found (pipx install whisper-ctranslate2, or set GREP_MEME_WHISPER). Ranked by sound and motion only.`);
    return [];
  }
  const dir = mkdtempSync(join(tmpdir(), 'grep-meme-stt-'));
  try {
    // Auto language detection on a 2-second Telugu meme picks a random script, so a Latin-script cue
    // ("wow") could never match. Transcribe in the cue's script: English for Latin cues, unless overridden.
    const lang = language ?? env('GREP_MEME_WHISPER_LANG') ?? (/^[\x00-\x7f]+$/.test(cue) ? 'en' : undefined);
    const args = [path, '--model', env('GREP_MEME_WHISPER_MODEL') ?? 'base', '--word_timestamps', 'True', '--output_format', 'json', '--output_dir', dir, ...(lang ? ['--language', lang] : [])];
    const r = await run(bin, args, { timeoutMs: 10 * 60_000 });
    const file = readdirSync(dir).find((f) => f.endsWith('.json'));
    if (r.code !== 0 || !file) {
      notes.push(`cue "${cue}": whisper failed (${(r.stderr || `exit ${r.code}`).trim().split('\n').at(-1)})`);
      return [];
    }
    const j = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { segments?: { start: number; end: number; text?: string; words?: { word: string; start: number; end: number }[] }[] };
    const want = tokens(cue);
    if (!want.length) return [];
    const words = (j.segments ?? []).flatMap((s) => s.words ?? (s.text ? [{ word: s.text, start: s.start, end: s.end }] : []));
    const hits: { start: number; end: number; word: string }[] = [];
    // Match the cue's first token, then extend over the following words while they continue the phrase.
    for (let i = 0; i < words.length; i++) {
      const w0 = tokens(words[i]!.word);
      if (!w0.includes(want[0]!)) continue;
      let k = i;
      for (let t = 1; t < want.length && k + 1 < words.length && tokens(words[k + 1]!.word).includes(want[t]!); t++) k++;
      hits.push({ start: words[i]!.start, end: words[k]!.end, word: words.slice(i, k + 1).map((w) => w.word.trim()).join(' ') });
    }
    if (!hits.length) notes.push(`cue "${cue}" was not heard in the transcript`);
    return hits;
  } catch (e) {
    notes.push(`cue "${cue}": ${(e as Error).message.split('\n')[0]}`);
    return [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function findMoment(o: MomentOptions): Promise<MomentResult> {
  const { ffmpeg } = requireFfmpeg();
  const path = resolve(o.path);
  if (!existsSync(path)) throw new Error(`File not found: ${path}`);
  const info = await probe(path);
  const duration = info.duration ?? 0;
  const max = Math.max(1, o.max ?? 3);
  const maxLen = Math.max(0.5, o.maxLength ?? 6);
  const notes: string[] = [];

  const [env_, motion] = await Promise.all([
    info.hasAudio ? audioEnvelope(path, ffmpeg).catch(() => [] as number[]) : Promise.resolve([] as number[]),
    info.hasVideo ? motionSeries(path, ffmpeg).catch(() => [] as number[]) : Promise.resolve([] as number[]),
  ]);

  // --- video: cuts and still stretches
  const cuts: number[] = [];
  const still: [number, number][] = [];
  const motionAt = (t: number) => motion[Math.min(motion.length - 1, Math.max(0, Math.round(t * FPS) - 1))] ?? 0;
  if (motion.length) {
    const typical = pct(motion, 0.5);
    motion.forEach((d, k) => {
      const prev = motion[k - 1] ?? 0;
      const next = motion[k + 1] ?? 0;
      if (d > 25 && d > 4 * Math.max(typical, 1) && d >= prev && d >= next) cuts.push(r2((k + 1) / FPS));
    });
    for (const [a, b] of runs(motion.map((d) => d < 0.6))) {
      if ((b - a) / FPS >= 0.7) still.push([r2(a / FPS), r2((b + 1) / FPS)]);
    }
  }
  const stillFrac = (s: number, e: number) => {
    let cov = 0;
    for (const [a, b] of still) cov += Math.max(0, Math.min(e, b) - Math.max(s, a));
    return e > s ? cov / (e - s) : 0;
  };

  // --- audio: sound islands
  let islands: [number, number][] = [];
  let floor = -100;
  let peak = -100;
  if (env_.length) {
    floor = pct(env_, 0.15);
    peak = pct(env_, 0.98);
    // Relative to the clip's own peak: a fixed floor-based threshold swallowed the long decay after a
    // scream (and the quiet chatter between template lines) into one island.
    const thr = Math.max(floor + 8, peak - 15, -55);
    // Hysteresis: below `low` counts as real silence between events.
    const low = Math.max(floor + 4, peak - 30, -65);
    const loud = env_.map((v) => v > thr);
    // Close short gaps (dips inside a word, drum hits), and longer ones that never fall to silence
    // ("chi … chi" with a breath between): those are one moment.
    const shortGap = Math.round(0.35 / WIN);
    const softGap = Math.round(0.7 / WIN);
    for (let i = 0; i < loud.length; i++) {
      if (loud[i]) continue;
      let j = i;
      while (j < loud.length && !loud[j]) j++;
      const inner = i > 0 && j < loud.length;
      const len = j - i;
      if (inner && (len <= shortGap || (len <= softGap && env_.slice(i, j).every((v) => v > low)))) for (let k = i; k < j; k++) loud[k] = true;
      i = j;
    }
    islands = runs(loud).map(([a, b]) => [a * WIN, b * WIN] as [number, number]).filter(([a, b]) => b - a >= 0.15);
    if (!islands.length) notes.push('no clear sound events: ranked by motion only');
  } else if (info.hasAudio) notes.push('audio could not be analysed');
  else notes.push('no audio track: ranked by motion only');

  // No audio signal: propose the moving stretches between still parts / cuts.
  if (!islands.length && duration > 0) {
    const bounds = [0, ...cuts, duration];
    for (let i = 0; i + 1 < bounds.length; i++) if (bounds[i + 1]! - bounds[i]! >= 0.4) islands.push([bounds[i]!, bounds[i + 1]!]);
  }

  const loudness = (s: number, e: number) => {
    const a = Math.floor(s / WIN);
    const b = Math.max(a + 1, Math.ceil(e / WIN));
    const xs = env_.slice(a, b);
    if (!xs.length) return 0;
    const mean = xs.reduce((x, y) => x + y, 0) / xs.length;
    return Math.max(0, Math.min(1, (mean - floor) / Math.max(6, peak - floor)));
  };
  const onset = (s: number) => {
    const i = Math.round(s / WIN);
    const before = env_.slice(Math.max(0, i - 4), i);
    const after = env_.slice(i, i + 4);
    if (!before.length || !after.length) return 0.5;
    const jump = Math.max(...after) - Math.min(...before);
    return Math.max(0, Math.min(1, jump / 24));
  };
  const moving = (s: number, e: number) => {
    if (!motion.length) return 0.5;
    let n = 0;
    let m = 0;
    for (let t = s + 0.05; t < e; t += 1 / FPS) {
      n++;
      if (motionAt(t) >= 0.6) m++;
    }
    return n ? m / n : 0;
  };

  // Long islands (speech, music beds) → the loudest maxLen window inside them.
  const windows: [number, number][] = [];
  for (const [a, b] of islands) {
    if (b - a <= maxLen) {
      windows.push([a, b]);
      continue;
    }
    let best = a;
    let bestL = -1;
    for (let s = a; s + maxLen <= b + 1e-6; s += 0.25) {
      const l = loudness(s, s + maxLen);
      if (l > bestL) [best, bestL] = [s, l];
    }
    windows.push([best, best + maxLen]);
  }

  const cueHits = o.cue ? await locateCue(path, o.cue, notes, o.language) : [];

  const cands: MomentCandidate[] = [];
  const pad = (s: number, e: number): [number, number] => [r2(Math.max(0, s - 0.1)), r2(Math.min(duration || e + 0.2, e + 0.2))];
  for (const [a, b] of windows) {
    const [s, e] = pad(a, b);
    const L = loudness(a, b);
    const O = onset(a);
    const M = moving(a, b);
    const S = stillFrac(a, b);
    const len = b - a;
    // Sound leads: many meme templates are a still photo with a loud sound (screaming chicken).
    let score = 0.55 * L + 0.25 * O + 0.2 * M;
    const why: string[] = [];
    if (L > 0.6) why.push('loud');
    if (O > 0.6) why.push('sharp onset');
    if (M > 0.6) why.push('on-screen motion');
    if (S > 0.5 && L < 0.5) {
      score -= 0.35;
      why.push('quiet and static (title/end card?)');
    }
    // A static stretch that runs to the end of a long template is almost always the promo end card.
    const endCard = still.find(([sa, sb]) => sb >= duration - 0.3 && sb - sa >= 1.5);
    if (endCard && duration > 6 && a >= endCard[0] - 0.2) {
      score -= 0.4;
      why.push('inside the end card');
    }
    if (len < 0.35) {
      score -= 0.2;
      why.push('very short');
    }
    cands.push({ start: s, end: e, score, reason: why.join(', ') || 'sound event' });
  }
  for (const h of cueHits) {
    const [s, e] = pad(h.start, h.end + 0.2);
    cands.push({ start: s, end: e, score: 1.2, reason: `heard "${h.word}"` });
  }

  const top: MomentCandidate[] = [];
  for (const c of cands.sort((x, y) => y.score - x.score)) {
    // drop near-duplicates of a better candidate
    if (top.some((t) => Math.min(t.end, c.end) - Math.max(t.start, c.start) > 0.6 * Math.min(t.end - t.start, c.end - c.start))) continue;
    top.push({ ...c, score: r2(Math.max(0, Math.min(1, c.score))) });
    if (top.length >= max) break;
  }
  if (!top.length && duration > 0) top.push({ start: 0, end: r2(Math.min(duration, maxLen)), score: 0, reason: 'no distinct moment found; start of clip' });

  return { path, duration, candidates: top, cuts, still, notes };
}
