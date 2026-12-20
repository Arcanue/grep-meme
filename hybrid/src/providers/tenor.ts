import { keys } from '../config.ts';
import type { Kind, MediaVariant, MemeResult, Provider, SearchQuery } from '../types.ts';
import { getJson, num } from '../util.ts';
import { interleaveSettled } from './klipy.ts';

// Docs: https://developers.google.com/tenor/guides/endpoints
// Google stopped accepting new Tenor API clients in Jan 2026 — this only helps if you already have a key.
const BASE = 'https://tenor.googleapis.com/v2';
const FORMATS = 'gif,mp4,webm,tinygif,tinymp4,webp_transparent,gif_transparent,tinygif_transparent';

interface TenorMedia {
  url: string;
  dims?: number[];
  duration?: number;
  size?: number;
}
interface TenorItem {
  id: string;
  title?: string;
  content_description?: string;
  tags?: string[];
  itemurl?: string;
  hasaudio?: boolean;
  media_formats?: Record<string, TenorMedia>;
}

function toResult(t: TenorItem, kind: Kind): MemeResult | undefined {
  const mf = t.media_formats ?? {};
  const media: MediaVariant[] = [];
  for (const [name, m] of Object.entries(mf)) {
    if (!m?.url) continue;
    const format = name.replace(/^(tiny|nano|medium)/, '').replace(/_transparent$/, '');
    media.push({
      url: m.url,
      format,
      width: num(m.dims?.[0]),
      height: num(m.dims?.[1]),
      size: num(m.size),
      quality: name.startsWith('nano') ? 'xs' : name.startsWith('tiny') ? 'sm' : name.startsWith('medium') ? 'md' : 'hd',
      transparent: name.endsWith('_transparent') || undefined,
    });
  }
  if (!media.length) return undefined;
  const best = mf.mp4 ?? mf.gif ?? mf.webp_transparent ?? Object.values(mf)[0];
  return {
    id: `tenor:${kind}:${t.id}`,
    source: 'tenor',
    kind,
    title: t.title || t.content_description || t.id,
    description: t.content_description,
    tags: t.tags ?? [],
    width: num(best?.dims?.[0]),
    height: num(best?.dims?.[1]),
    duration: num(best?.duration) || undefined,
    hasAudio: t.hasaudio ?? false,
    transparent: kind === 'sticker' || undefined,
    previewUrl: mf.tinygif?.url ?? mf.tinygif_transparent?.url ?? mf.gif?.url,
    pageUrl: t.itemurl,
    media,
    attribution: 'Via Tenor',
  };
}

async function call(kind: 'gif' | 'sticker', endpoint: 'search' | 'featured', q: Partial<SearchQuery> & { limit: number; safe: boolean }) {
  const p = new URLSearchParams({
    key: keys.tenor!,
    client_key: 'grep-meme',
    limit: String(Math.min(50, q.limit)),
    contentfilter: q.safe ? 'medium' : 'off',
    media_filter: FORMATS,
  });
  if (q.query) p.set('q', q.query);
  if (kind === 'sticker') p.set('searchfilter', 'sticker');
  if (q.region && q.region.toUpperCase() !== 'GLOBAL') p.set('country', q.region.toUpperCase());
  const res = await getJson<{ results?: TenorItem[] }>(`${BASE}/${endpoint}?${p}`);
  return (res.results ?? []).map((t) => toResult(t, kind)).filter((x): x is MemeResult => !!x);
}

function kindsFor(kinds?: Kind[]): ('gif' | 'sticker')[] {
  const ks = kinds?.length ? kinds : (['gif', 'sticker'] as Kind[]);
  return ks.filter((k): k is 'gif' | 'sticker' => k === 'gif' || k === 'sticker');
}

export const tenor: Provider = {
  name: 'tenor',
  kinds: ['gif', 'sticker'],
  about: 'Tenor API v2 — GIFs and transparent stickers. Legacy: Google closed new sign-ups in Jan 2026; works with an existing TENOR_API_KEY.',
  available: () => (keys.tenor ? { ok: true } : { ok: false, reason: 'set TENOR_API_KEY (existing keys only; no new sign-ups since Jan 2026)' }),
  async search(q) {
    const ks = kindsFor(q.kinds);
    const per = Math.ceil(q.limit / Math.max(1, ks.length));
    return interleaveSettled(await Promise.allSettled(ks.map((k) => call(k, 'search', { ...q, limit: per })))).slice(0, q.limit);
  },
  async trending(q) {
    const ks = kindsFor(q.kinds);
    const per = Math.ceil(q.limit / Math.max(1, ks.length));
    return interleaveSettled(await Promise.allSettled(ks.map((k) => call(k, 'featured', { ...q, limit: per })))).slice(0, q.limit);
  },
};
