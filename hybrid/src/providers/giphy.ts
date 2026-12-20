import { keys } from '../config.ts';
import type { Kind, MediaVariant, MemeResult, Provider, SearchQuery } from '../types.ts';
import { getJson, num } from '../util.ts';
import { interleaveSettled } from './klipy.ts';

// Docs: https://developers.giphy.com/docs/api/endpoint
// NOTE: GIPHY's API terms forbid caching/storing their media. This provider is opt-in (only active
// when you set GIPHY_API_KEY yourself) and you are responsible for complying with GIPHY's terms.
const BASE = 'https://api.giphy.com/v1';

interface GiphyImage {
  url?: string;
  width?: string;
  height?: string;
  mp4?: string;
  webp?: string;
  size?: string;
  mp4_size?: string;
}
interface GiphyItem {
  id: string;
  title?: string;
  alt_text?: string;
  url?: string;
  rating?: string;
  user?: { display_name?: string; username?: string };
  images?: Record<string, GiphyImage>;
}

function toResult(g: GiphyItem, kind: Kind): MemeResult | undefined {
  const o = g.images?.original;
  if (!o) return undefined;
  const w = num(o.width);
  const h = num(o.height);
  const media: MediaVariant[] = [];
  if (o.mp4) media.push({ url: o.mp4, format: 'mp4', width: w, height: h, size: num(o.mp4_size), quality: 'hd' });
  if (o.webp) media.push({ url: o.webp, format: 'webp', width: w, height: h, quality: 'hd', transparent: kind === 'sticker' || undefined });
  if (o.url) media.push({ url: o.url, format: 'gif', width: w, height: h, size: num(o.size), quality: 'hd', transparent: kind === 'sticker' || undefined });
  const fh = g.images?.fixed_height;
  if (fh?.mp4) media.push({ url: fh.mp4, format: 'mp4', width: num(fh.width), height: num(fh.height), quality: 'md' });
  return {
    id: `giphy:${kind}:${g.id}`,
    source: 'giphy',
    kind,
    title: g.title || g.alt_text || g.id,
    tags: [],
    width: w,
    height: h,
    hasAudio: false,
    transparent: kind === 'sticker' || undefined,
    previewUrl: g.images?.fixed_height_small?.url ?? g.images?.preview_gif?.url ?? fh?.url,
    pageUrl: g.url,
    media,
    attribution: `Powered by GIPHY${g.user?.display_name ? ` — ${g.user.display_name}` : ''}`,
    nsfw: g.rating === 'r' || undefined,
  };
}

async function call(kind: 'gif' | 'sticker', endpoint: 'search' | 'trending', q: Partial<SearchQuery> & { limit: number; safe: boolean }) {
  const p = new URLSearchParams({ api_key: keys.giphy!, limit: String(Math.min(50, q.limit)), rating: q.safe ? 'pg-13' : 'r' });
  if (q.query) p.set('q', q.query.slice(0, 50));
  if (q.language) p.set('lang', q.language);
  const res = await getJson<{ data?: GiphyItem[] }>(`${BASE}/${kind === 'gif' ? 'gifs' : 'stickers'}/${endpoint}?${p}`);
  return (res.data ?? []).map((g) => toResult(g, kind)).filter((x): x is MemeResult => !!x);
}

function kindsFor(kinds?: Kind[]): ('gif' | 'sticker')[] {
  const ks = kinds?.length ? kinds : (['gif', 'sticker'] as Kind[]);
  return ks.filter((k): k is 'gif' | 'sticker' => k === 'gif' || k === 'sticker');
}

export const giphy: Provider = {
  name: 'giphy',
  kinds: ['gif', 'sticker'],
  about: 'GIPHY API — GIFs and stickers. Opt-in: set GIPHY_API_KEY. GIPHY terms forbid storing their media; you are responsible for compliance.',
  available: () => (keys.giphy ? { ok: true } : { ok: false, reason: 'opt-in: set GIPHY_API_KEY (https://developers.giphy.com/dashboard/)' }),
  async search(q) {
    const ks = kindsFor(q.kinds);
    const per = Math.ceil(q.limit / Math.max(1, ks.length));
    return interleaveSettled(await Promise.allSettled(ks.map((k) => call(k, 'search', { ...q, limit: per })))).slice(0, q.limit);
  },
  async trending(q) {
    const ks = kindsFor(q.kinds);
    const per = Math.ceil(q.limit / Math.max(1, ks.length));
    return interleaveSettled(await Promise.allSettled(ks.map((k) => call(k, 'trending', { ...q, limit: per })))).slice(0, q.limit);
  },
};
