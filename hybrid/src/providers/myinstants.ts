import { settings } from '../config.ts';
import type { MemeResult, Provider } from '../types.ts';
import { http } from '../util.ts';

// Myinstants has no official API; we read its public search/index pages (allowed by robots.txt)
// politely, one request per search. Sounds are user-uploaded — check rights before commercial use.
const BASE = 'https://www.myinstants.com';

function decode(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/** Parse Myinstants listing HTML into sound results. Exported for tests. */
export function parseMyinstants(html: string): MemeResult[] {
  const out: MemeResult[] = [];
  const seen = new Set<string>();
  const blocks = html.split('<div class="instant">').slice(1);
  for (const b of blocks) {
    const play = /onclick="play\('([^']+\.mp3)',\s*'[^']*',\s*'([^']+)'\)"/.exec(b);
    if (!play) continue;
    const [, mp3, slug] = play;
    const link = /<a href="(\/[a-z-]+\/instant\/[^"]+)"[^>]*class="instant-link[^"]*"[^>]*>([^<]+)<\/a>/.exec(b);
    if (!mp3 || !slug || seen.has(slug)) continue;
    seen.add(slug);
    const title = link?.[2] ? decode(link[2]) : slug.replace(/-\d+$/, '').replace(/-/g, ' ');
    out.push({
      id: `myinstants:${slug}`,
      source: 'myinstants',
      kind: 'sfx',
      title,
      tags: [],
      hasAudio: true,
      pageUrl: link?.[1] ? `${BASE}${link[1]}` : `${BASE}/en/instant/${slug}/`,
      media: [{ url: `${BASE}${mp3}`, format: 'mp3', quality: 'hd' }],
      attribution: 'Myinstants (user-uploaded sound)',
    });
  }
  return out;
}

export const myinstants: Provider = {
  name: 'myinstants',
  kinds: ['sfx'],
  about: 'Myinstants — the biggest meme soundboard, with sections per country. No key; reads public pages.',
  available: () => ({ ok: true }),
  async search(q) {
    if (q.kinds?.length && !q.kinds.includes('sfx')) return [];
    const res = await http(`${BASE}/en/search/?name=${encodeURIComponent(q.query)}`, { headers: { accept: 'text/html' } });
    return parseMyinstants(await res.text()).slice(0, q.limit);
  },
  async trending(q) {
    if (q.kinds?.length && !q.kinds.includes('sfx')) return [];
    const region = (q.region ?? settings.region)?.toLowerCase();
    const path = region && region !== 'global' ? `/en/index/${region}/` : '/en/index/us/';
    const res = await http(`${BASE}${path}`, { headers: { accept: 'text/html' } });
    return parseMyinstants(await res.text()).slice(0, q.limit);
  },
};
