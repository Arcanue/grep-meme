import { settings } from './config.ts';
import { entryToResult } from './index/load.ts';
import { freesound } from './providers/freesound.ts';
import { giphy } from './providers/giphy.ts';
import { imgflip } from './providers/imgflip.ts';
import { klipy } from './providers/klipy.ts';
import { myinstants } from './providers/myinstants.ts';
import { getPackItem, packs } from './providers/packs.ts';
import { tenor } from './providers/tenor.ts';
import { youtube } from './providers/youtube.ts';
import { getLocalSearch } from './search/local.ts';
import { recall, remember } from './store.ts';
import type { Kind, MemeResult, Provider, SearchQuery, SourceName } from './types.ts';
import { log, overlap, tokens, withTimeout } from './util.ts';

export const PROVIDERS: Provider[] = [packs, klipy, youtube, myinstants, freesound, imgflip, giphy, tenor];

export interface SourceStatus {
  name: SourceName;
  kinds: readonly Kind[];
  enabled: boolean;
  reason?: string;
  about: string;
}

export function sourceStatus(): SourceStatus[] {
  const local = getLocalSearch();
  const list: SourceStatus[] = [
    {
      name: 'index',
      kinds: ['clip', 'sfx', 'gif', 'sticker', 'image'],
      enabled: !settings.sources || settings.sources.has('index'),
      about: `Community meme index (${local.size} curated entries from many countries and languages; recipes fetched locally with yt-dlp).`,
    },
  ];
  for (const p of PROVIDERS) {
    const a = p.available();
    const allowed = !settings.sources || settings.sources.has(p.name);
    list.push({
      name: p.name,
      kinds: p.kinds,
      enabled: a.ok && allowed,
      reason: !allowed ? 'disabled by GREP_MEME_SOURCES' : a.reason,
      about: p.about,
    });
  }
  return list;
}

function activeProviders(kinds?: Kind[], only?: SourceName[]): Provider[] {
  return PROVIDERS.filter((p) => {
    if (settings.sources && !settings.sources.has(p.name)) return false;
    if (only?.length && !only.includes(p.name)) return false;
    if (!p.available().ok) return false;
    if (kinds?.length && !p.kinds.some((k) => kinds.includes(k))) return false;
    return true;
  });
}

export interface SearchOptions extends SearchQuery {
  sources?: SourceName[];
  mode?: 'hybrid' | 'keyword' | 'semantic';
}

export interface SearchOutcome {
  results: MemeResult[];
  errors: { source: SourceName; error: string }[];
  searched: SourceName[];
}

/**
 * Sources that only compare words (imgflip's fuzzy template names, the site searches of Myinstants and
 * Freesound): a result from them that shares no word with the query is almost always noise ("Soldier
 * protecting sleeping child" for "chi chi wow wow"). YouTube knows that a title in other words or in
 * another language can be the right meme, and GIF APIs match on hidden tags, so those are not judged.
 */
const TITLE_JUDGED = new Set<SourceName>(['imgflip', 'myinstants', 'freesound']);

/** Letters that tokens() does not split into words. Nothing can be said about such a query or title. */
const OTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Devanagari}\P{L}]/u;

/** True when a live result plausibly matches the query by its visible text. Exported for tests. */
export function liveMatches(r: MemeResult, query: string): boolean {
  if (!TITLE_JUDGED.has(r.source)) return true;
  const text = [r.title, r.quote, r.description, ...(r.tags ?? [])].filter(Boolean).join(' ');
  if (!tokens(query).length || OTHER_SCRIPT.test(query) || OTHER_SCRIPT.test(text)) return true;
  return overlap(query, text) > 0;
}

/**
 * Merge curated-index hits with live provider results, in bands:
 *  1. confident index hits (curated, with quotes & usage notes);
 *  2. best-guess index hits and live results, taking turns: for a described moment ("something is
 *     fishy") the right meme is often only a best guess, so live results must not push it out;
 *  3. live results that share no word with the query (only when a query is given).
 */
export function mergeResults(indexHits: MemeResult[], live: MemeResult[][], limit: number, query?: string): MemeResult[] {
  const strong = indexHits.filter((r) => r.confidence === 'high').slice(0, Math.ceil(limit / 2));
  const weak = indexHits.filter((r) => !strong.includes(r));
  const onTopic = query ? live.map((q) => q.filter((r) => liveMatches(r, query))) : live;
  const offTopic = query ? live.map((q) => q.filter((r) => !liveMatches(r, query))) : [];
  const merged: MemeResult[] = [...strong];
  const seen = new Set(merged.map((r) => r.id));
  const push = (r: MemeResult | undefined) => {
    if (r && !seen.has(r.id) && merged.length < limit) {
      merged.push(r);
      seen.add(r.id);
    }
  };
  const roundRobin = (lists: MemeResult[][]) => {
    for (let i = 0; merged.length < limit && lists.some((q) => q.length > i); i++) for (const q of lists) push(q[i]);
  };
  roundRobin([weak, ...onTopic]);
  roundRobin(offTopic);
  return merged;
}

/**
 * Search all enabled sources in parallel. Ordering: see mergeResults.
 */
export async function searchMemes(o: SearchOptions): Promise<SearchOutcome> {
  const useIndex = (!settings.sources || settings.sources.has('index')) && (!o.sources?.length || o.sources.includes('index'));
  const providers = activeProviders(o.kinds, o.sources);
  const errors: SearchOutcome['errors'] = [];
  const perProvider = Math.max(4, Math.ceil(o.limit / Math.max(1, providers.length)) + 2);

  const [indexHits, ...live] = await Promise.all([
    useIndex ? getLocalSearch().search({ ...o, limit: o.limit }, o.mode) : Promise.resolve([] as MemeResult[]),
    ...providers.map((p) =>
      withTimeout(p.search({ ...o, limit: perProvider }), p.name === 'youtube' ? 25_000 : settings.timeoutMs + 2000, p.name).catch((e: Error) => {
        errors.push({ source: p.name, error: e.message.slice(0, 200) });
        log(`${p.name} search failed: ${e.message}`);
        return [] as MemeResult[];
      }),
    ),
  ]);

  const filtered = live.map((list) =>
    list.filter((r) => (!o.kinds?.length || o.kinds.includes(r.kind)) && (!o.safe || !r.nsfw)),
  );

  const merged = mergeResults(indexHits, filtered, o.limit, o.query);
  remember(merged);
  return { results: merged, errors, searched: [...(useIndex ? (['index'] as SourceName[]) : []), ...providers.map((p) => p.name)] };
}

export async function trendingMemes(o: Omit<SearchOptions, 'query'>): Promise<SearchOutcome> {
  const providers = activeProviders(o.kinds, o.sources).filter((p) => p.trending);
  const errors: SearchOutcome['errors'] = [];
  const per = Math.max(4, Math.ceil(o.limit / Math.max(1, providers.length + 1)));
  const lists = await Promise.all(
    providers.map((p) =>
      withTimeout(p.trending!({ ...o, limit: per }), settings.timeoutMs + 2000, p.name).catch((e: Error) => {
        errors.push({ source: p.name, error: e.message.slice(0, 200) });
        return [] as MemeResult[];
      }),
    ),
  );
  const useIndex = (!settings.sources || settings.sources.has('index')) && (!o.sources?.length || o.sources.includes('index'));
  if (useIndex) lists.unshift(getLocalSearch().sample({ ...o, limit: per }));
  const out: MemeResult[] = [];
  const max = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < max && out.length < o.limit; i++) for (const l of lists) if (l[i] && out.length < o.limit) out.push(l[i]!);
  remember(out);
  return { results: out, errors, searched: [...(useIndex ? (['index'] as SourceName[]) : []), ...providers.map((p) => p.name)] };
}

/** Look up a meme by id: index entries, installed pack items, previously-seen results, or a bare YouTube id/url. */
export async function getMeme(id: string): Promise<MemeResult | undefined> {
  if (id.startsWith('pack:')) return getPackItem(id);
  if (id.startsWith('index:')) {
    const e = getLocalSearch().get(id.slice(6));
    return e ? entryToResult(e) : undefined;
  }
  const r = recall(id);
  if (r) return r;
  const yt = /^youtube:([\w-]{11})$/.exec(id);
  if (yt) {
    const url = `https://www.youtube.com/watch?v=${yt[1]}`;
    return { id, source: 'youtube', kind: 'clip', title: yt[1]!, tags: [], media: [], recipe: { url }, pageUrl: url, previewUrl: `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg` };
  }
  // Bare index id without prefix.
  const e = getLocalSearch().get(id);
  return e ? entryToResult(e) : undefined;
}
