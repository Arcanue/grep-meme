import { readFileSync, writeFileSync } from 'node:fs';
import { ensureDir, paths } from '../config.ts';
import { findYtdlp, run, ytdlpBaseArgs } from '../media/bin.ts';
import type { Kind, MemeResult, Provider, SearchQuery, SourceRecipe } from '../types.ts';
import { log, overlap } from '../util.ts';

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

type ResolvedCache = Record<string, { url: string; title: string; duration?: number; at: string }>;

function readResolved(): ResolvedCache {
  try {
    return JSON.parse(readFileSync(paths.resolved, 'utf8')) as ResolvedCache;
  } catch {
    return {};
  }
}

export function forgetResolved(key: string): void {
  const all = readResolved();
  delete all[key];
  ensureDir(paths.cache);
  writeFileSync(paths.resolved, JSON.stringify(all, null, 2));
}

/**
 * Turn a recipe into a concrete video URL. Pinned URL wins; otherwise search YouTube, pick the best
 * candidate and remember the choice (so repeat fetches are stable and fast).
 */
export async function resolveRecipe(
  key: string,
  recipe: SourceRecipe,
  intent: { title: string; quote?: string; tags?: string[]; kind?: Kind },
): Promise<{ url: string; title?: string; duration?: number; via: 'pinned' | 'cached' | 'search' }> {
  if (recipe.url) return { url: recipe.url, via: 'pinned' };
  const cache = readResolved();
  const hit = cache[key];
  if (hit) return { ...hit, via: 'cached' };
  if (!recipe.search) throw new Error('recipe has neither url nor search');
  const maxDuration = recipe.maxDuration ?? (intent.kind === 'sfx' ? 30 : 90);
  const cands = await ytSearchDeep(recipe.search, maxDuration);
  if (!cands.length) throw new Error(`No YouTube results ≤${maxDuration}s for "${recipe.search}"`);
  const best = cands
    .map((c, i) => ({ c, s: scoreCandidate(c, { ...intent, greenScreen: recipe.greenScreen }) - i * 0.05 }))
    .sort((a, b) => b.s - a.s)[0]!.c;
  cache[key] = { url: best.url, title: best.title, duration: best.duration, at: new Date().toISOString() };
  ensureDir(paths.cache);
  writeFileSync(paths.resolved, JSON.stringify(cache, null, 2));
  log(`resolved ${key} → ${best.url} (${best.title})`);
  return { url: best.url, title: best.title, duration: best.duration, via: 'search' };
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
