import { keys, settings, state } from '../config.ts';
import type { Kind, MediaVariant, MemeResult, Provider, SearchQuery } from '../types.ts';
import { getJson, num } from '../util.ts';

// Docs: https://docs.klipy.com — GIFs, stickers, clips (video+audio) and static memes.
const BASE = 'https://api.klipy.com/api/v1';
const TYPE_FOR_KIND: Partial<Record<Kind, string>> = { gif: 'gifs', sticker: 'stickers', clip: 'clips', image: 'memes' };
const KIND_FOR_TYPE: Record<string, Kind> = { gifs: 'gif', stickers: 'sticker', clips: 'clip', memes: 'image' };

type Rendition = { url?: string; width?: number; height?: number; size?: number };
interface KlipyItem {
  id?: number;
  slug: string;
  title?: string;
  url?: string;
  type?: string;
  tags?: string[];
  // gifs/stickers/memes: file.{hd,md,sm,xs}.{gif,webp,mp4,webm,jpg,png}; clips: file.{mp4,gif,webp} = url string
  file?: Record<string, Record<string, Rendition> | string>;
  file_meta?: Record<string, { width?: number; height?: number }>;
  duration?: number;
}
interface KlipyResponse {
  result?: boolean;
  data?: { data?: KlipyItem[]; has_next?: boolean };
}

function variants(item: KlipyItem, kind: Kind): MediaVariant[] {
  const out: MediaVariant[] = [];
  const file = item.file ?? {};
  for (const [k, v] of Object.entries(file)) {
    if (typeof v === 'string') {
      // clip shape
      const meta = item.file_meta?.[k];
      out.push({ url: v, format: k, width: meta?.width, height: meta?.height, quality: 'hd' });
    } else if (v && typeof v === 'object') {
      for (const [fmt, r] of Object.entries(v)) {
        if (!r?.url) continue;
        out.push({
          url: r.url,
          format: fmt,
          width: num(r.width),
          height: num(r.height),
          size: num(r.size),
          quality: k,
          transparent: kind === 'sticker' && ['webp', 'gif', 'png', 'webm'].includes(fmt) ? true : undefined,
        });
      }
    }
  }
  const rank: Record<string, number> = { hd: 0, md: 1, sm: 2, xs: 3 };
  return out.sort((a, b) => (rank[a.quality ?? 'hd'] ?? 9) - (rank[b.quality ?? 'hd'] ?? 9));
}

export function toResult(item: KlipyItem, type: string): MemeResult | undefined {
  if (!item?.slug || item.type === 'ad') return undefined;
  const kind = KIND_FOR_TYPE[type]!;
  const media = variants(item, kind);
  if (!media.length) return undefined;
  const primary = media.find((m) => m.format === 'mp4') ?? media[0]!;
  const preview =
    media.find((m) => m.format === 'webp' && m.quality === 'sm') ??
    media.find((m) => m.format === 'jpg' || m.format === 'png') ??
    media.find((m) => m.format === 'gif');
  return {
    id: `klipy:${type}:${item.slug}`,
    source: 'klipy',
    kind,
    title: item.title || item.slug.replace(/-/g, ' '),
    tags: item.tags ?? [],
    width: primary.width,
    height: primary.height,
    duration: num(item.duration),
    transparent: kind === 'sticker' || undefined,
    hasAudio: kind === 'clip' ? true : kind === 'gif' || kind === 'sticker' ? false : undefined,
    previewUrl: preview?.url,
    pageUrl: item.url ?? `https://klipy.com/${type}/${item.slug}`,
    media,
    attribution: 'Powered by KLIPY',
  };
}

async function call(type: string, endpoint: 'search' | 'trending', q: Partial<SearchQuery> & { limit: number; safe: boolean }): Promise<MemeResult[]> {
  const p = new URLSearchParams({
    page: '1',
    per_page: String(Math.max(8, Math.min(50, q.limit))),
    customer_id: state().customerId,
    content_filter: q.safe ? 'medium' : 'off',
  });
  if (q.query) p.set('q', q.query);
  const region = (q.region ?? settings.region)?.toLowerCase();
  if (region && region !== 'global') p.set('locale', region);
  const res = await getJson<KlipyResponse>(`${BASE}/${keys.klipy}/${type}/${endpoint}?${p}`);
  return (res.data?.data ?? []).map((i) => toResult(i, type)).filter((x): x is MemeResult => !!x).slice(0, q.limit);
}

function typesFor(kinds?: Kind[]): string[] {
  const ks = kinds?.length ? kinds : (['gif', 'sticker', 'clip', 'image'] as Kind[]);
  return [...new Set(ks.map((k) => TYPE_FOR_KIND[k]).filter((x): x is string => !!x))];
}

export const klipy: Provider = {
  name: 'klipy',
  kinds: ['gif', 'sticker', 'clip', 'image'],
  about: 'KLIPY API — GIFs, transparent stickers, short clips with audio and static memes. Free key: https://partner.klipy.com/api-keys',
  available: () => (keys.klipy ? { ok: true } : { ok: false, reason: 'set KLIPY_API_KEY (free at https://partner.klipy.com/api-keys)' }),
  async search(q) {
    const types = typesFor(q.kinds);
    const per = Math.max(4, Math.ceil(q.limit / types.length));
    const lists = await Promise.allSettled(types.map((t) => call(t, 'search', { ...q, limit: per })));
    return interleaveSettled(lists).slice(0, q.limit);
  },
  async trending(q) {
    const types = typesFor(q.kinds);
    const per = Math.max(4, Math.ceil(q.limit / types.length));
    const lists = await Promise.allSettled(types.map((t) => call(t, 'trending', { ...q, limit: per })));
    return interleaveSettled(lists).slice(0, q.limit);
  },
};

export function interleaveSettled(lists: PromiseSettledResult<MemeResult[]>[]): MemeResult[] {
  const ok = lists.filter((l): l is PromiseFulfilledResult<MemeResult[]> => l.status === 'fulfilled').map((l) => l.value);
  if (!ok.length) {
    const firstErr = lists.find((l): l is PromiseRejectedResult => l.status === 'rejected');
    if (firstErr) throw firstErr.reason;
  }
  const out: MemeResult[] = [];
  const max = Math.max(0, ...ok.map((l) => l.length));
  for (let i = 0; i < max; i++) for (const l of ok) if (l[i]) out.push(l[i]!);
  return out;
}
