import MiniSearch from 'minisearch';
import { pathToFileURL } from 'node:url';
import { rightsRank, settings } from '../config.ts';
import { filePath, isDownloaded, itemFiles, libraryGeneration, listInstalled, type InstalledPack } from '../pack/library.ts';
import { blocklist } from '../pack/remote.ts';
import type { PackItem } from '../pack/schema.ts';
import { LENGTHS, packItemId, parsePackItemId, type MemeResult, type SearchFilters } from '../types.ts';
import { SemanticIndex, cosine } from './semantic.ts';

export interface Entry {
  id: string;
  pack: InstalledPack;
  item: PackItem;
}

function itemText(e: Entry): string {
  const it = e.item;
  return [
    it.title,
    it.quote,
    it.description,
    it.aliases.join(', '),
    it.emotions.length ? `mood: ${it.emotions.join(', ')}` : '',
    `tags: ${it.tags.join(', ')}`,
    it.origin?.name,
    `${it.kind}`,
  ]
    .filter(Boolean)
    .join('. ');
}

export function rightsOf(e: Entry): string {
  return e.item.rights ?? e.pack.pack.rights;
}

/** Convert a pack item to the hybrid-compatible MemeResult shape. */
export function toResult(e: Entry, score?: number): MemeResult {
  const { pack: p, item: it } = e;
  const thumb = it.thumb && filePath(p, it.thumb.path);
  return {
    id: e.id,
    source: 'pack',
    kind: it.kind,
    title: it.title,
    ...(it.quote ? { quote: it.quote } : {}),
    description: it.description,
    tags: it.tags,
    ...(it.emotions.length ? { emotions: it.emotions } : {}),
    ...(it.language ? { language: it.language } : {}),
    region: it.region,
    ...(it.duration !== undefined ? { duration: it.duration } : {}),
    ...(it.width ? { width: it.width, height: it.height } : {}),
    hasAudio: it.has_audio,
    transparent: it.has_alpha,
    ...(it.green_screen ? { greenScreen: true } : {}),
    ...(thumb ? { previewUrl: pathToFileURL(thumb).href } : {}),
    ...(it.origin?.url ? { pageUrl: it.origin.url } : p.pack.homepage ? { pageUrl: p.pack.homepage } : {}),
    media: it.files.map((f) => ({
      url: pathToFileURL(filePath(p, f.path)).href,
      format: f.format,
      ...(f.width ?? it.width ? { width: f.width ?? it.width, height: f.height ?? it.height } : {}),
      size: f.bytes,
      quality: f.role === 'main' ? 'hd' : f.role,
      ...((f.has_alpha ?? it.has_alpha) ? { transparent: true } : {}),
    })),
    attribution: it.attribution ?? p.pack.attribution,
    license: it.license ?? p.pack.license,
    nsfw: it.nsfw || p.pack.nsfw,
    ...(score !== undefined ? { score } : {}),
    pack: p.name,
    packVersion: p.pack.version,
    rights: rightsOf(e),
    downloaded: isDownloaded(p, it),
  };
}

/** Hybrid (keyword + semantic, fused with reciprocal-rank fusion) search over installed packs. */
export class Catalog {
  private entries = new Map<string, Entry>();
  private mini: MiniSearch;
  readonly semantic: SemanticIndex;

  constructor(packs: InstalledPack[]) {
    this.mini = new MiniSearch({
      fields: ['title', 'quote', 'aliases', 'tags', 'emotions', 'origin', 'description', 'kind', 'pack'],
      storeFields: [],
      searchOptions: {
        boost: { title: 3, quote: 3, aliases: 2.5, tags: 2, emotions: 1.5, origin: 1.5, description: 1, kind: 0.5, pack: 0.5 },
        fuzzy: 0.2,
        prefix: true,
        combineWith: 'OR',
      },
    });
    const docs = [];
    for (const p of packs) {
      for (const item of p.pack.items) {
        const e: Entry = { id: packItemId(p.name, item.id), pack: p, item };
        this.entries.set(e.id, e);
        docs.push({
          id: e.id,
          title: item.title,
          quote: item.quote ?? '',
          aliases: item.aliases.join(' '),
          tags: item.tags.join(' '),
          emotions: item.emotions.join(' '),
          origin: item.origin?.name ?? '',
          description: item.description,
          kind: item.kind,
          pack: p.name,
        });
      }
    }
    this.mini.addAll(docs);
    this.semantic = new SemanticIndex([...this.entries.values()].map((e) => ({ id: e.id, text: itemText(e) })));
  }

  get size(): number {
    return this.entries.size;
  }

  get(id: string): Entry | undefined {
    const direct = this.entries.get(id);
    if (direct) return direct;
    const p = parsePackItemId(id);
    return p ? this.entries.get(packItemId(p.pack, p.item)) : undefined;
  }

  all(): Entry[] {
    return [...this.entries.values()];
  }

  /** Blocklisted / below-min-rights items are invisible everywhere (search, get, fetch). */
  visible(e: Entry): boolean {
    if (blocklist().item(e.pack.name, e.item.id, itemFiles(e.item))) return false;
    if (rightsRank(rightsOf(e) as never) < rightsRank(settings.minRights)) return false;
    return true;
  }

  matches(e: Entry, f: Omit<SearchFilters, 'limit'>): boolean {
    const it = e.item;
    if (!this.visible(e)) return false;
    if (f.kinds?.length && !f.kinds.includes(it.kind)) return false;
    if (f.safe && (it.nsfw || e.pack.pack.nsfw)) return false;
    if (f.packs?.length && !f.packs.includes(e.pack.name)) return false;
    if (f.language && it.language && it.language !== f.language.toLowerCase()) return false;
    if (f.region && it.region !== 'GLOBAL' && it.region !== f.region.toUpperCase()) return false;
    if (f.hasAudio !== undefined && it.has_audio !== f.hasAudio) return false;
    if (f.transparent !== undefined && it.has_alpha !== f.transparent) return false;
    if (f.tags?.length) {
      const have = new Set(it.tags.map((t) => t.toLowerCase()));
      if (!f.tags.every((t) => have.has(t.toLowerCase()))) return false;
    }
    if (f.length) {
      const [lo, hi] = LENGTHS[f.length];
      const d = it.duration ?? 0;
      if (it.duration === undefined || d < lo || d >= hi) return false;
    }
    return true;
  }

  async search(query: string, f: SearchFilters, mode: 'hybrid' | 'keyword' | 'semantic' = 'hybrid'): Promise<{ results: MemeResult[]; semantic: boolean }> {
    const K = 60;
    const fused = new Map<string, number>();
    // Filters are applied before taking the top 80: filtering afterwards returned nothing when 80
    // matching items of another kind outranked the wanted ones (e.g. 100 "shocked" clips vs 5 sfx).
    const ok = (id: string) => {
      const e = this.entries.get(id);
      return !!e && this.matches(e, f);
    };
    if (mode !== 'semantic') {
      this.mini.search(query, { filter: (r) => ok(String(r.id)) }).slice(0, 80).forEach((r, rank) => {
        fused.set(String(r.id), (fused.get(String(r.id)) ?? 0) + 1 / (K + rank));
      });
    }
    let semanticUsed = false;
    if (mode !== 'keyword') {
      const all = await this.semantic.search(query, this.entries.size, 0.2);
      const sem = all?.filter((r) => ok(r.id)).slice(0, 80);
      if (sem) {
        semanticUsed = true;
        sem.forEach((r, rank) => {
          const w = r.score > 0.5 ? 1.5 : 1;
          fused.set(r.id, (fused.get(r.id) ?? 0) + w / (K + rank));
        });
      }
    }
    if (mode === 'semantic' && !semanticUsed) return this.search(query, f, 'keyword');
    const results: MemeResult[] = [];
    for (const [id, score] of [...fused.entries()].sort((a, b) => b[1] - a[1])) {
      const e = this.entries.get(id);
      if (!e || !this.matches(e, f)) continue;
      results.push(toResult(e, Math.round(score * 1e4) / 1e4));
      if (results.length >= f.limit) break;
    }
    return { results, semantic: semanticUsed };
  }

  /** Browse without a query (clipkaboom's filter-only search): newest/featured first. */
  browse(f: SearchFilters): MemeResult[] {
    return this.all()
      .filter((e) => this.matches(e, f))
      .sort((a, b) => (a.item.featured ?? 1e9) - (b.item.featured ?? 1e9) || (b.item.added ?? '').localeCompare(a.item.added ?? ''))
      .slice(0, f.limit)
      .map((e) => toResult(e));
  }

  /**
   * Curated "trending": items with a `featured` rank, interleaved across packs (rank 1 of each pack
   * first), topped up with a shuffled sample when there aren't enough.
   */
  trending(f: SearchFilters): MemeResult[] {
    const pool = this.all().filter((e) => this.matches(e, f));
    const featured = pool.filter((e) => e.item.featured).sort((a, b) => a.item.featured! - b.item.featured! || a.pack.name.localeCompare(b.pack.name));
    const rest = pool.filter((e) => !e.item.featured);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j]!, rest[i]!];
    }
    return [...featured, ...rest].slice(0, f.limit).map((e) => toResult(e));
  }

  /** Nearest neighbours by embedding; falls back to tag/emotion overlap when the model is unavailable. */
  async similar(id: string, f: SearchFilters): Promise<{ results: MemeResult[]; method: 'semantic' | 'tags' }> {
    const base = this.get(id);
    if (!base) throw new Error(`Unknown id "${id}"`);
    const pool = this.all().filter((e) => e.id !== base.id && this.matches(e, f));
    if (await this.semantic.build()) {
      const v = this.semantic.vector(base.id);
      if (v) {
        const scored = pool
          .map((e) => ({ e, s: this.semantic.vector(e.id) ? cosine(v, this.semantic.vector(e.id)!) : -1 }))
          .sort((a, b) => b.s - a.s)
          .slice(0, f.limit);
        return { results: scored.map(({ e, s }) => toResult(e, Math.round(s * 1e4) / 1e4)), method: 'semantic' };
      }
    }
    const feats = (e: Entry) => new Set([...e.item.tags, ...e.item.emotions, e.item.kind, e.item.language ?? ''].map((x) => x.toLowerCase()));
    const bf = feats(base);
    const scored = pool
      .map((e) => {
        const ef = feats(e);
        const inter = [...ef].filter((x) => bf.has(x)).length;
        return { e, s: inter / (bf.size + ef.size - inter || 1) };
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, f.limit);
    return { results: scored.map(({ e, s }) => toResult(e, Math.round(s * 1e4) / 1e4)), method: 'tags' };
  }
}

let current: { gen: number; catalog: Catalog } | undefined;

/** Catalog over the installed library; rebuilt automatically after install/remove. */
export function getCatalog(): Catalog {
  const gen = libraryGeneration();
  if (!current || current.gen !== gen) current = { gen, catalog: new Catalog(listInstalled()) };
  return current.catalog;
}
