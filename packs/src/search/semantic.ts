// Ported from grep-meme (hybrid) src/search/semantic.ts (shares the ~/.grep-meme/models cache).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDir, paths, settings } from '../config.ts';
import { hash, log, writeFileAtomic } from '../util.ts';

type Extractor = (texts: string[], opts: { pooling: 'mean'; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;

let extractorPromise: Promise<Extractor | null> | undefined;
let failedAt = 0;

/** Lazily load a small local embedding model (downloaded once to ~/.grep-meme/models). */
export function loadEmbedder(): Promise<Extractor | null> {
  if (!settings.semantic) return Promise.resolve(null);
  // A failed load (e.g. a network blip while the model downloads) is retried after a minute instead of
  // disabling semantic search until the server restarts.
  if (extractorPromise && failedAt && Date.now() - failedAt > 60_000) {
    extractorPromise = undefined;
    failedAt = 0;
  }
  extractorPromise ??= (async () => {
    try {
      const t = Date.now();
      const tf = await import('@huggingface/transformers');
      tf.env.cacheDir = ensureDir(paths.models);
      const ex = (await tf.pipeline('feature-extraction', settings.embeddingModel, { dtype: 'q8' })) as unknown as Extractor;
      log(`embedding model ${settings.embeddingModel} ready in ${Date.now() - t}ms`);
      return ex;
    } catch (e) {
      log(`semantic search unavailable for now (model failed to load; will retry): ${(e as Error).message}`);
      failedAt = Date.now();
      return null;
    }
  })();
  return extractorPromise;
}

async function embed(texts: string[]): Promise<Float32Array[] | null> {
  const ex = await loadEmbedder();
  if (!ex || !texts.length) return ex ? [] : null;
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 32) {
    const batch = texts.slice(i, i + 32);
    const t = await ex(batch, { pooling: 'mean', normalize: true });
    const dim = t.dims[t.dims.length - 1]!;
    for (let j = 0; j < batch.length; j++) out.push(t.data.slice(j * dim, (j + 1) * dim));
  }
  return out;
}

function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s; // vectors are normalized
}

/**
 * Embedding store for index entries. Vectors are cached on disk keyed by a hash of the entry text,
 * so only new/changed entries get re-embedded.
 */
export class SemanticIndex {
  private vectors = new Map<string, Float32Array>();
  private cacheFile = join(paths.cache, `embeddings-${hash(settings.embeddingModel, 8)}.json`);

  /** Raw vector for an id (after build), used by similar_clips. */
  vector(id: string): Float32Array | undefined {
    return this.vectors.get(id);
  }
  private ready: Promise<boolean> | undefined;
  private docs: { id: string; text: string }[];

  constructor(docs: { id: string; text: string }[]) {
    this.docs = docs;
  }

  build(): Promise<boolean> {
    this.ready ??= (async () => {
      let disk: Record<string, number[]> = {};
      try {
        disk = JSON.parse(readFileSync(this.cacheFile, 'utf8'));
      } catch {}
      const missing: { id: string; text: string; key: string }[] = [];
      for (const d of this.docs) {
        const key = hash(d.text, 16);
        const v = disk[key];
        if (v) this.vectors.set(d.id, Float32Array.from(v));
        else missing.push({ ...d, key });
      }
      if (missing.length) {
        const vecs = await embed(missing.map((m) => m.text));
        if (!vecs) return false;
        missing.forEach((m, i) => {
          this.vectors.set(m.id, vecs[i]!);
          disk[m.key] = Array.from(vecs[i]!, (x) => Math.round(x * 1e5) / 1e5);
        });
        try {
          ensureDir(paths.cache);
          writeFileAtomic(this.cacheFile, JSON.stringify(disk));
        } catch {}
      } else if (!(await loadEmbedder())) {
        return false;
      }
      return true;
    })();
    const ready = this.ready;
    // Don't memoise a failure: the next search may find the model loadable again.
    const forget = () => {
      if (this.ready === ready) this.ready = undefined;
    };
    // The caller gets the error; here it only must not end the process as an unhandled rejection.
    void ready.then((ok) => void (ok || forget()), forget);
    return ready;
  }

  /** Returns ids sorted by similarity, or null if semantic search is unavailable. */
  async search(query: string, k = 30, minScore = 0.2): Promise<{ id: string; score: number }[] | null> {
    if (!(await this.build())) return null;
    const q = await embed([query]);
    if (!q?.[0]) return null;
    const scored: { id: string; score: number }[] = [];
    for (const [id, v] of this.vectors) {
      const score = cosine(q[0], v);
      if (score >= minScore) scored.push({ id, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, k);
  }
}

export { cosine };
