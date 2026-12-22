import { ensureDir, paths, settings } from '../config.ts';
import { log } from '../util.ts';
import { decodeMono } from './audio.ts';
import type { Chunk } from './transcript.ts';

const RATE = 16_000;

interface Recogniser {
  (pcm: Float32Array, opts: Record<string, unknown>): Promise<{ text: string; chunks?: { text: string; timestamp: [number, number | null] }[] }>;
  processor: (pcm: Float32Array) => Promise<Record<string, unknown>>;
  model: ((input: Record<string, unknown>) => Promise<{ logits: { dims: number[]; data: Float32Array } }>) & {
    generation_config: { lang_to_id?: Record<string, number>; decoder_start_token_id: number };
  };
}

let loading: Promise<{ asr: Recogniser; Tensor: new (type: string, data: bigint[], dims: number[]) => unknown } | null> | undefined;

function load() {
  if (!settings.asr) return Promise.resolve(null);
  loading ??= (async () => {
    try {
      const t = Date.now();
      const tf = await import('@huggingface/transformers');
      tf.env.cacheDir = ensureDir(paths.models);
      const asr = (await tf.pipeline('automatic-speech-recognition', settings.asrModel, { dtype: 'q8' })) as unknown as Recogniser;
      log(`speech model ${settings.asrModel} ready in ${Date.now() - t}ms`);
      return { asr, Tensor: tf.Tensor as never };
    } catch (e) {
      log(`transcription unavailable: ${(e as Error).message}`);
      loading = undefined; // e.g. offline on first use: try again next time
      return null;
    }
  })();
  return loading;
}

/** Whisper's own language guess from the first 30 seconds. transformers.js otherwise assumes English. */
async function detectLanguage(m: NonNullable<Awaited<ReturnType<typeof load>>>, pcm: Float32Array): Promise<string | undefined> {
  const cfg = m.asr.model.generation_config;
  if (!cfg.lang_to_id) return undefined; // English-only model
  try {
    const input = await m.asr.processor(pcm.slice(0, RATE * 30));
    const { logits } = await m.asr.model({ ...input, decoder_input_ids: new m.Tensor('int64', [BigInt(cfg.decoder_start_token_id)], [1, 1]) });
    let best: [string, number] | undefined;
    for (const [token, id] of Object.entries(cfg.lang_to_id)) {
      const score = logits.data[id]!;
      if (!best || score > best[1]) best = [token, score];
    }
    return best?.[0].replace(/[<|>]/g, '');
  } catch (e) {
    log(`language detection failed: ${(e as Error).message}`);
    return undefined;
  }
}

export interface Transcription {
  language?: string;
  chunks: Chunk[];
  text: string;
}

/** Whisper hears 30 seconds at a time. */
const WINDOW_SECONDS = 28;

/** End of the window that starts at `from`: the last measured pause that fits, so no word is split. */
export function windowEnd(from: number, duration: number, pauses: [number, number][], window = WINDOW_SECONDS): number {
  if (duration - from <= window) return duration;
  return pauses.map(([a, b]) => (a + b) / 2).filter((m) => m > from + 1 && m <= from + window).at(-1) ?? from + window;
}

/** Transcribe on this machine. Returns null when speech recognition is off or its model can't be loaded. */
export async function transcribe(file: string, language?: string, pauses: [number, number][] = []): Promise<Transcription | null> {
  const m = await load();
  if (!m) return null;
  const pcm = await decodeMono(file, RATE);
  if (pcm.length < RATE * 0.2) return { chunks: [], text: '' };
  const multilingual = !!m.asr.model.generation_config.lang_to_id;
  const lang = multilingual ? (language ?? (await detectLanguage(m, pcm))) : 'en';
  const chunks: Chunk[] = [];
  const text: string[] = [];
  const duration = pcm.length / RATE;
  let from = 0;
  while (duration - from >= 0.2) {
    const to = windowEnd(from, duration, pauses);
    const r = await m.asr(pcm.slice(Math.round(from * RATE), Math.round(to * RATE)), {
      return_timestamps: 'word',
      ...(multilingual ? { language: lang ?? 'en', task: 'transcribe' } : {}),
    });
    const heard = (r.chunks ?? [])
      .filter((c) => c.text.trim())
      .map((c) => ({ text: c.text.trim(), start: Math.min(to, from + c.timestamp[0]), end: Math.min(to, from + (c.timestamp[1] ?? c.timestamp[0] + 0.3)) }));
    chunks.push(...heard);
    text.push(r.text.trim());
    from = to;
  }
  return { language: lang, chunks, text: text.join(' ').trim() };
}
