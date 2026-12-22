import { requireFfmpeg, run, runBuffer } from '../media/bin.ts';

/** Seconds per loudness step. */
export const HOP = 0.02;
const RATE = 8000;
const SILENCE_DB = -90;

/** Decode any media file to mono 32-bit samples. Stereo is summed by power, so a centred sound reads 3 dB up, as in LUFS. */
export async function decodeMono(file: string, rate = RATE, start?: number, duration?: number): Promise<Float32Array> {
  const { ffmpeg } = requireFfmpeg();
  const buf = await runBuffer(
    ffmpeg,
    ['-v', 'error', ...(start ? ['-ss', String(start)] : []), ...(duration ? ['-t', String(duration)] : []), '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'],
    10 * 60_000,
  );
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length - (buf.length % 4)));
}

/** RMS level in dBFS for every HOP seconds. */
export function envelope(pcm: Float32Array, rate = RATE): number[] {
  const step = Math.round(rate * HOP);
  const out: number[] = [];
  for (let i = 0; i + step / 2 <= pcm.length; i += step) {
    const end = Math.min(pcm.length, i + step);
    let sum = 0;
    for (let j = i; j < end; j++) sum += pcm[j]! * pcm[j]!;
    const rms = Math.sqrt(sum / (end - i));
    out.push(rms > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(rms)) : SILENCE_DB);
  }
  return out;
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? SILENCE_DB;

/** Stretches of sound, separated by at least `minGap` seconds of relative quiet. */
export function islands(env: number[], minGap = 0.25, minLength = 0.06): [number, number][] {
  if (!env.length) return [];
  const sorted = [...env].sort((a, b) => a - b);
  // Relative to how loud the file gets, but clear of its noise floor (room tone, quiet music).
  const loud = quantile(sorted, 0.95);
  if (loud <= -65) return [];
  const threshold = Math.min(loud - 8, Math.max(loud - 26, quantile(sorted, 0.1) + 5));
  const out: [number, number][] = [];
  for (let i = 0; i < env.length; i++) {
    if (env[i]! < threshold) continue;
    const t = i * HOP;
    const last = out.at(-1);
    if (last && t - last[1] < minGap) last[1] = t + HOP;
    else out.push([t, t + HOP]);
  }
  return out.filter(([a, b]) => b - a >= minLength);
}

export function pausesBetween(sound: [number, number][], duration: number, minLength = 0.3): [number, number][] {
  const out: [number, number][] = [];
  let at = 0;
  for (const [a, b] of sound) {
    if (a - at >= minLength) out.push([at, a]);
    at = b;
  }
  if (duration - at >= minLength) out.push([at, duration]);
  return out;
}

/** Moments that stand out from normal speech level: laughs, shouts, impacts. */
export function loudMoments(env: number[], max = 8): number[] {
  const voiced = env.filter((x) => x > -60).sort((a, b) => a - b);
  if (voiced.length < 25) return [];
  const bar = quantile(voiced, 0.5) + 9;
  const hits = env.map((db, i) => ({ db, t: i * HOP })).filter((x) => x.db >= bar).sort((a, b) => b.db - a.db);
  const out: number[] = [];
  for (const h of hits) {
    if (out.length >= max) break;
    if (out.every((t) => Math.abs(t - h.t) > 2)) out.push(h.t);
  }
  return out.sort((a, b) => a - b);
}

/** Seconds until the sound actually starts, so a hit can be lined up by ear and not by file start. */
export function onsetOf(env: number[]): number {
  const peak = Math.max(...env, SILENCE_DB);
  if (peak <= -65) return 0;
  const i = env.findIndex((db) => db >= peak - 22);
  return i < 0 ? 0 : i * HOP;
}

/**
 * The part of a longer clip worth showing: the most energetic phrase, from just before it starts.
 * A long phrase is cut to `hold` seconds around where it hits.
 */
export function bestWindow(env: number[], hold: number, lead = 0.08): { start: number; end: number } {
  const duration = env.length * HOP;
  const parts = islands(env, 0.3);
  if (!parts.length) return { start: 0, end: Math.min(duration, hold) };
  const power = ([a, b]: [number, number]) => {
    let s = 0;
    for (let i = Math.floor(a / HOP); i < Math.min(env.length, Math.ceil(Math.min(b, a + hold) / HOP)); i++) s += 10 ** (env[i]! / 10);
    return s;
  };
  // Prefer the earlier phrase unless a later one is clearly stronger: the known moment usually comes first.
  let best = parts[0]!;
  for (const p of parts.slice(1)) if (power(p) > power(best) * 1.5) best = p;
  const start = Math.max(0, best[0] - lead);
  const end = Math.min(duration, start + hold, Math.max(best[1] + 0.2, start + 0.4));
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return { start: r(start), end: r(end) };
}

/** Integrated loudness and true peak, with mono measured as it is heard: on both speakers. Sounds too short for a LUFS reading fall back to their RMS level. */
export async function loudness(file: string): Promise<{ lufs?: number; peakDb?: number }> {
  const { ffmpeg } = requireFfmpeg();
  const r = await run(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', 'loudnorm=dual_mono=true:print_format=json', '-f', 'null', '-'], { timeoutMs: 10 * 60_000 });
  const m = /\{[^{}]*"input_i"[^{}]*\}/.exec(r.stderr);
  if (!m) return {};
  const j = JSON.parse(m[0]) as { input_i: string; input_tp: string };
  const peak = Number(j.input_tp);
  let lufs = Number(j.input_i);
  if (!Number.isFinite(lufs) || lufs <= -70) {
    const loud = envelope(await decodeMono(file)).filter((x) => x > -50);
    if (!loud.length) return {};
    lufs = 10 * Math.log10(loud.reduce((s, x) => s + 10 ** (x / 10), 0) / loud.length);
  }
  return { lufs: Math.round(lufs * 10) / 10, ...(Number.isFinite(peak) ? { peakDb: Math.round(peak * 10) / 10 } : {}) };
}
