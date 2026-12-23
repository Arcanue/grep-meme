import MiniSearch from 'minisearch';
import type { MemeResult, Provider } from '../types.ts';
import { getJson } from '../util.ts';

// Docs: https://imgflip.com/api — get_memes (top 100 templates) needs no key.
interface ImgflipMeme {
  id: string;
  name: string;
  url: string;
  width: number;
  height: number;
  box_count: number;
  captions?: number;
}

let cache: { at: number; memes: ImgflipMeme[]; mini: MiniSearch } | undefined;

async function templates() {
  if (cache && Date.now() - cache.at < 24 * 3600_000) return cache;
  const res = await getJson<{ success: boolean; data?: { memes?: ImgflipMeme[] } }>('https://api.imgflip.com/get_memes');
  const memes = res.data?.memes ?? [];
  const mini = new MiniSearch({ fields: ['name'], storeFields: [], searchOptions: {
    // Very short words match too much. What only looks alike ("chi", "child") goes last in mergeResults.
    fuzzy: (term: string) => (term.length >= 4 ? 0.25 : false),
    prefix: (term: string) => term.length >= 3,
  } });
  mini.addAll(memes.map((m) => ({ id: m.id, name: m.name })));
  cache = { at: Date.now(), memes, mini };
  return cache;
}

function toResult(m: ImgflipMeme): MemeResult {
  const fmt = /\.(png|jpe?g|gif)$/i.exec(m.url)?.[1]?.toLowerCase().replace('jpeg', 'jpg') ?? 'jpg';
  return {
    id: `imgflip:${m.id}`,
    source: 'imgflip',
    kind: 'image',
    title: m.name,
    tags: ['template', `${m.box_count} text boxes`],
    width: m.width,
    height: m.height,
    previewUrl: m.url,
    pageUrl: `https://imgflip.com/meme/${m.id}`,
    media: [{ url: m.url, format: fmt, width: m.width, height: m.height, quality: 'hd' }],
    attribution: 'Template via imgflip.com',
  };
}

export const imgflip: Provider = {
  name: 'imgflip',
  kinds: ['image'],
  about: 'Imgflip — the 100 most-captioned meme image templates (blank, for overlays). No key needed.',
  available: () => ({ ok: true }),
  async search(q) {
    if (q.kinds?.length && !q.kinds.includes('image')) return [];
    const t = await templates();
    const byId = new Map(t.memes.map((m) => [m.id, m]));
    return t.mini
      .search(q.query)
      .slice(0, q.limit)
      .map((r) => byId.get(String(r.id)))
      .filter((m): m is ImgflipMeme => !!m)
      .map(toResult);
  },
  async trending(q) {
    if (q.kinds?.length && !q.kinds.includes('image')) return [];
    return (await templates()).memes.slice(0, q.limit).map(toResult);
  },
};
