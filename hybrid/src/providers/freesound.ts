import { keys } from '../config.ts';
import type { MemeResult, Provider } from '../types.ts';
import { HttpError, getJson } from '../util.ts';

// Docs: https://freesound.org/docs/api/ — previews (128 kbps mp3) are downloadable with a plain API token.
const FIELDS = 'id,name,tags,username,license,duration,previews,url,description';

interface FsSound {
  id: number;
  name: string;
  tags?: string[];
  username?: string;
  license?: string;
  duration?: number;
  url?: string;
  description?: string;
  previews?: Record<string, string>;
}

function licenseShort(l?: string): string | undefined {
  if (!l) return undefined;
  if (/zero|publicdomain|cc0|Creative Commons 0/i.test(l)) return 'CC0';
  if (/by-nc/i.test(l) || /NonCommercial/i.test(l)) return 'CC BY-NC';
  if (/sampling/i.test(l)) return 'Sampling+';
  if (/by/i.test(l) || /Attribution/i.test(l)) return 'CC BY';
  return l;
}

function toResult(s: FsSound): MemeResult {
  const lic = licenseShort(s.license);
  const p = s.previews ?? {};
  return {
    id: `freesound:${s.id}`,
    source: 'freesound',
    kind: 'sfx',
    title: s.name.replace(/\.(wav|mp3|ogg|flac|aiff?)$/i, ''),
    description: s.description?.slice(0, 200),
    tags: s.tags ?? [],
    duration: s.duration,
    hasAudio: true,
    pageUrl: s.url,
    media: [
      p['preview-hq-mp3'] && { url: p['preview-hq-mp3'], format: 'mp3', quality: 'hd' },
      p['preview-hq-ogg'] && { url: p['preview-hq-ogg'], format: 'ogg', quality: 'hd' },
      p['preview-lq-mp3'] && { url: p['preview-lq-mp3'], format: 'mp3', quality: 'sm' },
    ].filter(Boolean) as MemeResult['media'],
    license: lic,
    attribution: `"${s.name}" by ${s.username ?? 'unknown'} (freesound.org) — ${lic ?? s.license ?? 'see page'}`,
  };
}

let endpoint = 'https://freesound.org/apiv2/search/';

async function search(params: URLSearchParams): Promise<FsSound[]> {
  try {
    return (await getJson<{ results?: FsSound[] }>(`${endpoint}?${params}`)).results ?? [];
  } catch (e) {
    // Older deployments expose text search at /search/text/.
    if (e instanceof HttpError && e.status === 404 && !endpoint.endsWith('text/')) {
      endpoint = 'https://freesound.org/apiv2/search/text/';
      return (await getJson<{ results?: FsSound[] }>(`${endpoint}?${params}`)).results ?? [];
    }
    throw e;
  }
}

export const freesound: Provider = {
  name: 'freesound',
  kinds: ['sfx'],
  about: 'Freesound API — Creative-Commons sound effects with clear licenses. Free key: https://freesound.org/apiv2/apply',
  available: () => (keys.freesound ? { ok: true } : { ok: false, reason: 'set FREESOUND_API_KEY (free at https://freesound.org/apiv2/apply)' }),
  async search(q) {
    if (q.kinds?.length && !q.kinds.includes('sfx')) return [];
    const p = new URLSearchParams({
      query: q.query,
      fields: FIELDS,
      page_size: String(Math.min(50, q.limit)),
      filter: 'duration:[0 TO 30]',
      sort: 'score',
      token: keys.freesound!,
    });
    return (await search(p)).map(toResult);
  },
  async trending(q) {
    if (q.kinds?.length && !q.kinds.includes('sfx')) return [];
    const p = new URLSearchParams({
      query: 'meme',
      fields: FIELDS,
      page_size: String(Math.min(50, q.limit)),
      filter: 'duration:[0 TO 15]',
      sort: 'downloads_desc',
      token: keys.freesound!,
    });
    return (await search(p)).map(toResult);
  },
};
