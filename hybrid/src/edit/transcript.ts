import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { Line } from './types.ts';

/** A timed piece of text: a word, or a whole caption. */
export interface Chunk {
  text: string;
  start: number;
  end: number;
}

const SENTENCE_END = /[.?!।॥。！？…]["'”’)]*$/;
/** Speaking rate used to give an untimed script rough timings. */
const WORDS_PER_SECOND = 2.6;

const stamp = (s: string): number => {
  const p = s.trim().replace(',', '.').split(':').map(Number);
  return p.reduce((t, x) => t * 60 + x, 0);
};

function parseCaptions(text: string): Chunk[] {
  const out: Chunk[] = [];
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const rows = block.split('\n');
    const i = rows.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = rows[i]!.split('-->');
    const start = stamp(a!);
    const end = stamp(b!.trim().split(/\s+/)[0]!);
    const body = rows.slice(i + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (body && Number.isFinite(start) && end > start) out.push({ text: body, start, end });
  }
  return out;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined);

function chunkOf(o: Record<string, unknown>): Chunk | undefined {
  const text = o.text ?? o.word ?? o.punctuated_word;
  if (typeof text !== 'string' || !text.trim()) return undefined;
  if (typeof o.type === 'string' && /spacing|audio_event/.test(o.type)) return undefined;
  const pair = Array.isArray(o.timestamp) ? o.timestamp : undefined;
  const off = o.offsets as { from?: number; to?: number } | undefined;
  const ms = (v: unknown) => (num(v) === undefined ? undefined : num(v)! / 1000);
  const start = num(o.start) ?? num(pair?.[0]) ?? ms(o.startMs) ?? ms(off?.from);
  const end = num(o.end) ?? num(pair?.[1]) ?? ms(o.endMs) ?? ms(off?.to);
  if (start === undefined) return undefined;
  return { text: text.trim(), start, end: end !== undefined && end > start ? end : start + 0.2 };
}

/** Where the tools keep their timed text, finest timing first. */
const CONTAINERS = ['words', 'segments', 'chunks', 'transcription', 'captions', 'results', 'channels', 'alternatives', 'transcript'];

/** Whisper, whisper.cpp, OpenAI, ElevenLabs, Deepgram-style and Remotion caption JSON. */
function parseJson(value: unknown): Chunk[] {
  if (Array.isArray(value)) {
    const nested = value.flatMap((v) => (v && typeof v === 'object' && !Array.isArray(v) && CONTAINERS.some((k) => Array.isArray((v as Record<string, unknown>)[k])) ? parseJson(v) : []));
    if (nested.length) return nested;
    return value.map((v) => (v && typeof v === 'object' ? chunkOf(v as Record<string, unknown>) : undefined)).filter((c): c is Chunk => !!c);
  }
  if (!value || typeof value !== 'object') return [];
  const o = value as Record<string, unknown>;
  for (const key of CONTAINERS) {
    if (o[key] && typeof o[key] === 'object') {
      const got = parseJson(o[key]);
      if (got.length) return got;
    }
  }
  return [];
}

export function parseTranscript(text: string, ext: string): { chunks: Chunk[]; timed: boolean } {
  if (/\.?(srt|vtt)$/i.test(ext) || text.includes('-->')) return { chunks: parseCaptions(text), timed: true };
  if (/\.?json$/i.test(ext) || /^\s*[[{]/.test(text)) return { chunks: parseJson(JSON.parse(text)), timed: true };
  return { chunks: estimate(text), timed: false };
}

export function readTranscript(file: string): { chunks: Chunk[]; timed: boolean } {
  const r = parseTranscript(readFileSync(file, 'utf8'), extname(file));
  if (!r.chunks.length) throw new Error(`No timed text found in ${file}. Supported: SRT, VTT, transcript JSON with start/end times, or plain text.`);
  return r;
}

/** Rough timings for a script that hasn't been recorded yet. */
export function estimate(script: string): Chunk[] {
  const out: Chunk[] = [];
  let t = 0;
  for (const s of script.replace(/\s+/g, ' ').match(/[^.?!।。！？…]+[.?!।。！？…]*["'”’)]*/g) ?? []) {
    const body = s.trim();
    if (!body) continue;
    const d = Math.max(0.6, body.split(' ').length / WORDS_PER_SECOND);
    out.push({ text: body, start: t, end: t + d });
    t += d + 0.35;
  }
  return out;
}

/**
 * Group words or captions into numbered lines. Speech recognisers stretch the last word of a sentence
 * over the silence that follows, so line edges are snapped to the pauses measured in the audio.
 */
export function toLines(chunks: Chunk[], pauses: [number, number][], duration: number): Line[] {
  const words = chunks.every((c) => !/\s/.test(c.text));
  const groups: Chunk[][] = [];
  let cur: Chunk[] = [];
  const flush = () => {
    if (cur.length) groups.push(cur);
    cur = [];
  };
  // Recognisers stretch a word over the silence after it and drop full stops, so ask the audio too.
  const silenceBetween = (p: Chunk, c: Chunk) => pauses.some(([a, b]) => b - a > 0.6 && a > p.start && b <= c.start + 0.25);
  for (const c of chunks) {
    const prev = cur.at(-1);
    if (prev && (c.start - prev.end > 0.6 || silenceBetween(prev, c) || (words && cur.length >= 22))) flush();
    cur.push(c);
    if (!words || SENTENCE_END.test(c.text)) flush();
  }
  flush();

  const lines = groups.map((g) => {
    let start = g[0]!.start;
    let end = g.at(-1)!.end;
    const lead = pauses.find(([a, b]) => a <= start + 0.05 && b > start && b < end);
    if (lead) start = lead[1];
    const tail = pauses.find(([a, b]) => a > start + 0.15 && a < end + 0.25 && b >= end - 0.1);
    if (tail) end = tail[0];
    return { start, end, text: g.map((c) => c.text).join(' '), words: words ? g.map((c) => [c.text, r3(c.start)] as [string, number]) : undefined };
  });
  return lines.map((l, i) => ({
    n: i + 1,
    start: r3(l.start),
    end: r3(l.end),
    text: l.text,
    gap: r3(Math.max(0, (lines[i + 1]?.start ?? Math.max(duration, l.end)) - l.end)),
    ...(l.words ? { words: l.words } : {}),
  }));
}

export const r3 = (n: number): number => Math.round(n * 1000) / 1000;

const plain = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/** Start time of a word inside a line. */
export function wordTime(line: Line, word: string): number | undefined {
  const want = plain(word);
  return line.words?.find(([w]) => plain(w) === want)?.[1] ?? line.words?.find(([w]) => want.length > 2 && plain(w).startsWith(want))?.[1];
}

/** Words of a line spread evenly over its length, by how long each one is. */
export function spread(line: Line): [string, number][] {
  const words = line.text.split(/\s+/).filter(Boolean);
  const total = words.reduce((s, w) => s + w.length + 1, 0);
  let at = 0;
  return words.map((w) => {
    const start = line.start + ((line.end - line.start) * at) / total;
    at += w.length + 1;
    return [w, r3(start)];
  });
}

/** Words to compare by; scripts written without spaces are compared by character. */
const tokens = (s: string) =>
  s.split(/\s+/).flatMap((w) => {
    const p = plain(w);
    return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(p) ? [...p] : p ? [p] : [];
  });

/**
 * Find the line that says what `text` said, after the script was recorded, re-cut or transcribed anew.
 * `was` is where it used to be (0 to 1), to tell repeated lines apart. `after` returns the line where the
 * words end, for beats that react to them; otherwise the line where they begin.
 */
export function follow(text: string, was: number, lines: Line[], after: boolean): Line | undefined {
  const want = tokens(text);
  const said = lines.flatMap((line) => tokens(line.text).map((word) => ({ word, line })));
  const end = Math.max(1, lines.at(-1)?.end ?? 1);
  let best: { score: number; far: number; line: Line } | undefined;
  for (let i = 0; want.length && i < said.length; i++) {
    const left = new Map<string, number>();
    for (const w of want) left.set(w, (left.get(w) ?? 0) + 1);
    const hits = said.slice(i, i + want.length).filter(({ word }) => {
      const n = left.get(word) ?? 0;
      if (n) left.set(word, n - 1);
      return n > 0;
    });
    const score = hits.length / want.length;
    if (score < 0.5) continue;
    const line = (after ? hits.at(-1) : hits[0])!.line;
    const far = Math.abs(line.start / end - was);
    if (!best || score > best.score || (score === best.score && far < best.far)) best = { score, far, line };
  }
  return best?.line;
}

export function clock(t: number): string {
  const s = Math.max(0, t);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}
