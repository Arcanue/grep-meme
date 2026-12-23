import MiniSearch from 'minisearch';
import type { IndexEntry } from '../index/schema.ts';
import { getIndex, entryToResult } from '../index/load.ts';
import type { MemeResult, SearchQuery } from '../types.ts';
import { SemanticIndex } from './semantic.ts';
import { otherScript } from '../util.ts';

/**
 * Text embedded for semantic search. Deliberately excludes tags/origin (keyword search covers those);
 * in our retrieval eval this format scored best (gte-small: MRR 0.975, hit@3 20/20).
 */
export function entryText(e: IndexEntry): string {
  return [e.title, e.quote, e.description, e.emotions.length ? `Mood: ${e.emotions.join(', ')}.` : undefined].filter(Boolean).join('. ');
}

const STOPWORDS = new Set(
  'a an and are as at be but by for from has have he her his i if in into is it its me my no not of on or our she so that the their them then there they this to was we were what when where which who why will with you your'.split(' '),
);

/** Weight of keyword vs semantic evidence in hybrid mode. */
const KW_WEIGHT = 0.4;
const SEM_WEIGHT = 0.6;
/**
 * gte-small cosines are compressed (correct answers ≈0.80-0.88, unrelated best-guesses ≈0.77-0.82), so a
 * hit is only "high confidence" with a high raw cosine or a keyword hit on title/quote/aliases.
 */
const SEM_CONFIDENT = 0.83;
const NAME_FIELDS = new Set(['title', 'quote', 'aliases']);

export interface Ranked {
  id: string;
  score: number;
  confident: boolean;
}

/** Hybrid (keyword + semantic, score-weighted fusion) search over the community index. */
export class LocalIndexSearch {
  private entries = new Map<string, IndexEntry>();
  private mini: MiniSearch;
  readonly semantic: SemanticIndex;

  constructor(entries: IndexEntry[]) {
    this.mini = new MiniSearch({
      fields: ['title', 'quote', 'aliases', 'tags', 'emotions', 'origin', 'description'],
      storeFields: [],
      processTerm: (t) => {
        const term = t.toLowerCase();
        return term.length < 2 || STOPWORDS.has(term) ? null : term;
      },
      searchOptions: {
        boost: { title: 3, quote: 3, aliases: 2.5, tags: 2, emotions: 1.5, origin: 1.5, description: 1 },
        fuzzy: (term) => (term.length > 4 ? 0.2 : false),
        prefix: (term) => term.length > 3,
        combineWith: 'OR',
      },
    });
    for (const e of entries) this.entries.set(e.id, e);
    this.mini.addAll(
      entries.map((e) => ({
        id: e.id,
        title: e.title,
        quote: e.quote ?? '',
        aliases: e.aliases.join(' '),
        tags: e.tags.join(' '),
        emotions: e.emotions.join(' '),
        origin: e.origin?.name ?? '',
        description: e.description,
      })),
    );
    this.semantic = new SemanticIndex(entries.map((e) => ({ id: e.id, text: entryText(e) })));
  }

  get size(): number {
    return this.entries.size;
  }

  get(id: string): IndexEntry | undefined {
    return this.entries.get(id);
  }

  all(): IndexEntry[] {
    return [...this.entries.values()];
  }

  private matchesFilters(e: IndexEntry, q: Omit<SearchQuery, 'query'>): boolean {
    if (q.kinds?.length && !q.kinds.includes(e.kind)) return false;
    if (q.safe && e.nsfw) return false;
    if (q.language && e.language && e.language !== q.language.toLowerCase()) return false;
    if (q.region && e.region !== 'GLOBAL' && e.region !== q.region.toUpperCase()) return false;
    return true;
  }

  /** Raw ranked ids with fused scores (exposed for evals/tests). */
  async rank(query: string, mode: 'hybrid' | 'keyword' | 'semantic' = 'hybrid'): Promise<Ranked[]> {
    const scores = new Map<string, number>();
    const confident = new Set<string>();
    let semanticUsed = false;

    if (mode !== 'keyword') {
      const sem = await this.semantic.search(query, 60, 0);
      if (sem?.length) {
        semanticUsed = true;
        // Min-max normalise cosine within the candidate list so weights are comparable to keyword scores.
        const max = sem[0]!.score;
        const min = sem[sem.length - 1]!.score;
        for (const r of sem) {
          scores.set(r.id, SEM_WEIGHT * (max > min ? (r.score - min) / (max - min) : 1));
          if (r.score >= SEM_CONFIDENT && !otherScript(query)) confident.add(r.id);
        }
      }
    }
    if (mode !== 'semantic' || !semanticUsed) {
      const kw = this.mini.search(query).slice(0, 60);
      const max = kw[0]?.score ?? 0;
      const w = semanticUsed ? KW_WEIGHT : 1;
      const qTerms = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1 && !STOPWORDS.has(t));
      for (const r of kw) {
        const id = String(r.id);
        scores.set(id, (scores.get(id) ?? 0) + w * (max ? r.score / max : 0));
        // Confident when at least half the query terms hit the meme's name/quote/aliases.
        const nameHits = Object.values(r.match).filter((fields) => fields.some((f) => NAME_FIELDS.has(f))).length;
        if (qTerms.length && nameHits / qTerms.length >= 0.5) confident.add(id);
      }
    }
    return [...scores.entries()].map(([id, score]) => ({ id, score, confident: confident.has(id) })).sort((a, b) => b.score - a.score);
  }

  async search(q: SearchQuery, mode: 'hybrid' | 'keyword' | 'semantic' = 'hybrid'): Promise<MemeResult[]> {
    // Filter first, then drop the weak tail relative to the best hit that survives the filters: measured
    // against the unfiltered best, "cid daya" with kinds:[sfx] returned nothing.
    const ranked = (await this.rank(q.query, mode)).filter(({ id }) => {
      const e = this.entries.get(id);
      return !!e && this.matchesFilters(e, q);
    });
    const best = ranked[0]?.score ?? 0;
    const out: MemeResult[] = [];
    for (const { id, score, confident } of ranked) {
      if (score < best * 0.35) break;
      const e = this.entries.get(id)!;
      out.push({ ...entryToResult(e), score: Math.round(score * 1000) / 1000, confidence: confident ? 'high' : 'low' });
      if (out.length >= q.limit) break;
    }
    return out;
  }

  /** "Trending" for the index = a random sample filtered by region/kind (the index has no popularity data). */
  sample(q: Omit<SearchQuery, 'query'>): MemeResult[] {
    const pool = this.all().filter((e) => this.matchesFilters(e, q));
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j]!, pool[i]!];
    }
    return pool.slice(0, q.limit).map(entryToResult);
  }
}

let local: LocalIndexSearch | undefined;
export function getLocalSearch(reload = false): LocalIndexSearch {
  if (!local || reload) local = new LocalIndexSearch(getIndex(reload).entries.map((l) => l.entry));
  return local;
}
