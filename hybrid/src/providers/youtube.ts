import { readFileSync } from 'node:fs';
import { ensureDir, paths } from '../config.ts';
import { findYtdlp, run, ytdlpBaseArgs } from '../media/bin.ts';
import type { Kind, MemeResult, Provider, SearchQuery, SourceRecipe } from '../types.ts';
import { log, overlap } from '../util.ts';
import { confirmedPick, isRejected, videoKey, writeJsonAtomic } from '../memory.ts';

export interface YtCandidate {
  id: string;
  url: string;
  title: string;
  duration?: number;
  channel?: string;
  thumbnail: string;
}

/** Flat YouTube search through yt-dlp (no download, ~1-2 s). */
export async function ytSearch(query: string, n = 10, maxDuration?: number): Promise<YtCandidate[]> {
  const bin = await findYtdlp();
  const r = await run(bin, [...ytdlpBaseArgs(), '--flat-playlist', '-J', `ytsearch${n}:${query}`], { timeoutMs: 30_000 });
  if (r.code !== 0) throw new Error(`yt-dlp search failed: ${r.stderr.slice(-300)}`);
  const data = JSON.parse(r.stdout) as { entries?: { id: string; title?: string; duration?: number; channel?: string; uploader?: string; url?: string }[] };
  return (data.entries ?? [])
    .filter((e) => e?.id && e.id.length === 11)
    .map((e) => ({
      id: e.id,
      url: `https://www.youtube.com/watch?v=${e.id}`,
      title: e.title ?? e.id,
      duration: e.duration ?? undefined,
      channel: e.channel ?? e.uploader,
      thumbnail: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`,
    }))
    .filter((c) => !maxDuration || c.duration === undefined || c.duration <= maxDuration);
}

/** Search 10 results; if none fit the duration limit, look deeper (search ranking varies run to run). */
export async function ytSearchDeep(query: string, maxDuration?: number): Promise<YtCandidate[]> {
  const first = await ytSearch(query, 10, maxDuration);
  return first.length ? first : ytSearch(query, 25, maxDuration);
}

const BAD = /\b(compilation|full (episode|movie)|episode \d+|part \d+|reaction to|explained|review|podcast|live stream|1 hour|10 hours|tutorial)\b/i;
const GOOD = /\b(template|meme|green ?screen|sound effect|sfx|no copyright|chroma)\b/i;

/** Score a YouTube candidate for an intended meme (higher = better). */
export function scoreCandidate(c: YtCandidate, intent: { title: string; quote?: string; tags?: string[]; greenScreen?: boolean; kind?: Kind }): number {
  const text = [intent.title, intent.quote, ...(intent.tags ?? [])].filter(Boolean).join(' ');
  let s = overlap(text, c.title) * 3 + overlap(c.title, text);
  if (GOOD.test(c.title)) s += 0.5;
  if (BAD.test(c.title)) s -= 1.5;
  if (intent.greenScreen) s += /green ?screen|chroma/i.test(c.title) ? 1 : -0.3;
  if (c.duration !== undefined) {
    const ideal = intent.kind === 'sfx' ? 5 : 10;
    if (c.duration <= ideal * 2) s += 0.5;
    if (c.duration > 60) s -= 1;
  }
  return s;
}

/** `insteadOf` is the pinned video this one stands in for, because YouTube says the pin is gone. */
type ResolvedCache = Record<string, { url: string; title: string; duration?: number; at: string; insteadOf?: string }>;

/** How long a stand-in is used before the pinned video is tried again. */
const STAND_IN_DAYS = 7;

const NOT_NOW =
  /not a bot|too many requests|rate.?limit|try again later|HTTP Error (429|5\d\d)|timed out|urlopen error|unable to download (webpage|api page)|name resolution|getaddrinfo|network is unreachable|connection (refused|reset|aborted)/i;
const NOT_HERE = /in your (country|region)|from your location|geo.?restrict|confirm your age|age.?restricted/i;
const GONE = /video unavailable|not available|no longer available|private video|removed|terminated|does not exist|members.only/i;

/**
 * Why yt-dlp could not get a video. `not-now` says nothing about the video: YouTube limits this computer or
 * the connection failed. `not-here` is a video this computer can never get (country or age limit).
 */
export function whyFailed(message: string): 'not-now' | 'not-here' | 'gone' | 'unknown' {
  if (NOT_NOW.test(message)) return 'not-now';
  if (NOT_HERE.test(message)) return 'not-here';
  return GONE.test(message) ? 'gone' : 'unknown';
}

function readResolved(): ResolvedCache {
  try {
    return JSON.parse(readFileSync(paths.resolved, 'utf8')) as ResolvedCache;
  } catch {
    return {};
  }
}

/** Re-read right before writing, in one synchronous step, so parallel lookups keep each other's results. */
function updateResolved(fn: (all: ResolvedCache) => void): void {
  const all = readResolved();
  fn(all);
  ensureDir(paths.cache);
  writeJsonAtomic(paths.resolved, all, 2);
}

export function forgetResolved(key: string): void {
  updateResolved((all) => delete all[key]);
}

export function rememberResolved(key: string, r: Resolution): void {
  updateResolved((all) => {
    all[key] = { url: r.url, title: r.title ?? r.url, duration: r.duration, at: new Date().toISOString(), ...(r.insteadOf ? { insteadOf: r.insteadOf } : {}) };
  });
}

/** True when the chosen video's title shares little with the meme's title, quote, aliases or main tags. */
export function weakTitle(intent: { title: string; quote?: string; tags?: string[]; aliases?: string[] }, found: string): boolean {
  const names = [intent.title, intent.quote, ...(intent.aliases ?? []), (intent.tags ?? []).slice(0, 2).join(' ')].filter((t): t is string => !!t);
  return Math.max(0, ...names.map((t) => overlap(t, found))) < 0.34;
}

/** Start and end only mean something together with the video they were measured in, so they travel with its url. */
export type Resolution = {
  url: string;
  title?: string;
  duration?: number;
  start?: number;
  end?: number;
  via: 'confirmed' | 'pinned' | 'cached' | 'search';
  /** The pinned video this one stands in for. */
  insteadOf?: string;
};

const listed = (urls: string[], url: string) => urls.some((u) => videoKey(u) === videoKey(url));

/** The video a recipe points at, if that is already known without searching. `skip` holds videos that just failed. */
export function knownResolution(key: string, recipe: SourceRecipe, skip: string[] = []): Resolution | undefined {
  const known = confirmedPick(key);
  if (known && !listed(skip, known.url)) return { url: known.url, title: known.title, start: known.start, end: known.end, via: 'confirmed' };
  const cached = readResolved()[key];
  const hit = cached && !isRejected(key, cached.url) && !listed(skip, cached.url) ? cached : undefined;
  const pin = recipe.url && !(recipe.search && isRejected(key, recipe.url)) && !listed(skip, recipe.url) ? recipe.url : undefined;
  const replaced = !!pin && !!hit?.insteadOf && listed([hit.insteadOf], pin) && Date.now() - Date.parse(hit.at) < STAND_IN_DAYS * 86_400_000;
  if (pin && !replaced) return { url: pin, start: recipe.start, end: recipe.end, via: 'pinned' };
  return hit ? { url: hit.url, title: hit.title, duration: hit.duration, via: 'cached', ...(replaced ? { insteadOf: hit.insteadOf } : {}) } : undefined;
}

/**
 * Turn a recipe into a concrete video. One the user confirmed in an earlier edit wins, then the pinned
 * one, then the last search result; otherwise search YouTube, pick the best candidate and remember it.
 * Videos that were rejected for this meme are never picked again. `skip` holds videos that just failed to
 * download. Then the result is only a proposal: call rememberResolved once it has been downloaded.
 */
export async function resolveRecipe(
  key: string,
  recipe: SourceRecipe,
  intent: { title: string; quote?: string; tags?: string[]; kind?: Kind },
  skip: string[] = [],
): Promise<Resolution> {
  const known = knownResolution(key, recipe, skip);
  if (known) return known;
  if (!recipe.search) throw new Error('recipe has neither url nor search');
  const maxDuration = recipe.maxDuration ?? (intent.kind === 'sfx' ? 30 : 90);
  const allowed = (list: YtCandidate[]) => list.filter((c) => !isRejected(key, c.url) && !listed(skip, c.url));
  let cands = allowed(await ytSearchDeep(recipe.search, maxDuration));
  if (!cands.length) cands = allowed(await ytSearch(recipe.search, 25, maxDuration));
  if (!cands.length) throw new Error(`No YouTube results ≤${maxDuration}s left for "${recipe.search}"`);
  const best = cands
    .map((c, i) => ({ c, s: scoreCandidate(c, { ...intent, greenScreen: recipe.greenScreen }) - i * 0.05 }))
    .sort((a, b) => b.s - a.s)[0]!.c;
  const found: Resolution = { url: best.url, title: best.title, duration: best.duration, via: 'search' };
  if (!skip.length) rememberResolved(key, found);
  log(`resolved ${key} → ${best.url} (${best.title})`);
  return found;
}

export const youtube: Provider = {
  name: 'youtube',
  kinds: ['clip', 'sfx'],
  about: 'Live YouTube search (via yt-dlp) for short meme templates, green-screen clips and sound effects. No key needed.',
  available: () => ({ ok: true }),
  async search(q: SearchQuery): Promise<MemeResult[]> {
    const kinds = q.kinds?.length ? q.kinds : (['clip', 'sfx'] as Kind[]);
    const wantSfx = kinds.includes('sfx') && !kinds.includes('clip');
    const hasHint = /\b(meme|template|sound|sfx|green ?screen)\b/i.test(q.query);
    const query = hasHint ? q.query : `${q.query} ${wantSfx ? 'sound effect' : 'meme template'}`;
    const max = wantSfx ? 30 : 60;
    const cands = await ytSearch(query, Math.min(q.limit + 4, 15), max);
    return cands.slice(0, q.limit).map((c) => {
      const kind: Kind = wantSfx || /sound effect|sfx/i.test(c.title) ? 'sfx' : 'clip';
      return {
        id: `youtube:${c.id}`,
        source: 'youtube',
        kind,
        title: c.title,
        tags: [],
        duration: c.duration,
        hasAudio: true,
        greenScreen: /green ?screen|chroma/i.test(c.title) || undefined,
        previewUrl: c.thumbnail,
        pageUrl: c.url,
        media: [],
        recipe: { url: c.url },
        attribution: c.channel ? `YouTube: ${c.channel}` : 'YouTube',
      } satisfies MemeResult;
    });
  },
};
