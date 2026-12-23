import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import MiniSearch from 'minisearch';
import { ensureDir, env, paths } from '../config.ts';
import { RIGHTS, type Kind, type MemeResult, type Provider, type SearchQuery } from '../types.ts';
import { getJson, hash, log } from '../util.ts';

/**
 * Media packs installed by the grep-meme-packs plugin (or by hand) under ~/.grep-meme/packs. This is a
 * read-only view: installing, verifying and publishing stay in that plugin. Ids match its ids.
 */
interface PackFile { path: string; format: string; bytes?: number; sha256?: string; role?: string; width?: number; height?: number; has_alpha?: boolean }
interface PackItem {
  id: string; title: string; kind: Kind; quote?: string; description?: string; tags?: string[]; emotions?: string[]; aliases?: string[];
  language?: string; region?: string; duration?: number; width?: number; height?: number; has_audio?: boolean; has_alpha?: boolean; green_screen?: boolean;
  files: PackFile[]; thumb?: { path: string }; license?: string; rights?: string; attribution?: string; origin?: { url?: string }; nsfw?: boolean;
}
interface Pack { name: string; license: string; rights?: string; attribution?: string; homepage?: string; nsfw?: boolean; items: PackItem[] }

const BLOCKLIST_URL = 'https://raw.githubusercontent.com/arcanue/grep-meme/main/packs/registry/blocklist.json';
const BLOCKLIST_TTL_MS = 24 * 3600_000;

interface Block { pack?: string; item?: string; sha256?: string }

/** Takedowns apply here as well. Shares its cached copy with grep-meme-packs, which reads the same file. */
async function blocklist(): Promise<(pack: string, item: PackItem) => boolean> {
  const dir = join(paths.cache, 'packs');
  const file = join(dir, `remote-${hash(BLOCKLIST_URL, 12)}.json`);
  const fresh = existsSync(file) && Date.now() - statSync(file).mtimeMs < BLOCKLIST_TTL_MS;
  if (!fresh && !/^(1|true|yes|on)$/i.test(env('GREP_MEME_PACKS_OFFLINE') ?? '')) {
    try {
      const data = await getJson(BLOCKLIST_URL, { timeoutMs: 5000 });
      ensureDir(dir);
      writeFileSync(file, JSON.stringify(data));
    } catch (e) {
      log(`pack blocklist not refreshed: ${(e as Error).message}`);
    }
  }
  const entries: Block[] = [];
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((n) => n.startsWith('remote-') && n.endsWith('.json'))) {
      try {
        const j = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { entries?: Block[] };
        if (Array.isArray(j.entries)) entries.push(...j.entries);
      } catch {}
    }
  }
  const packs = new Set(entries.filter((e) => e.pack && !e.item && !e.sha256).map((e) => e.pack));
  const items = new Set(entries.filter((e) => e.pack && e.item).map((e) => `${e.pack}/${e.item}`));
  const hashes = new Set(entries.map((e) => e.sha256).filter(Boolean));
  return (pack, item) => packs.has(pack) || items.has(`${pack}/${item.id}`) || item.files.some((f) => f.sha256 && hashes.has(f.sha256));
}

function toResult(pack: Pack, dir: string, it: PackItem): MemeResult {
  const url = (rel: string) => pathToFileURL(join(dir, ...rel.split('/'))).href;
  return {
    id: `pack:${pack.name}/${it.id}`,
    source: 'packs',
    kind: it.kind,
    title: it.title,
    quote: it.quote,
    description: it.description,
    tags: it.tags ?? [],
    emotions: it.emotions,
    language: it.language,
    region: it.region,
    duration: it.duration,
    width: it.width,
    height: it.height,
    hasAudio: it.has_audio,
    transparent: it.has_alpha,
    greenScreen: it.green_screen,
    previewUrl: it.thumb ? url(it.thumb.path) : undefined,
    pageUrl: it.origin?.url ?? pack.homepage,
    media: it.files.map((f) => ({ url: url(f.path), format: f.format, width: f.width ?? it.width, height: f.height ?? it.height, size: f.bytes, quality: f.role === 'alt' ? 'md' : 'hd', transparent: f.has_alpha ?? it.has_alpha })),
    attribution: it.attribution ?? pack.attribution,
    license: it.license ?? pack.license,
    rights: it.rights ?? pack.rights ?? 'unverified',
    nsfw: it.nsfw || pack.nsfw,
  };
}

interface Library { items: Map<string, MemeResult>; mini: MiniSearch }
let library: Promise<Library> | undefined;
let stamp = '';

/** Changes whenever a pack is installed, updated or removed. */
function fingerprint(): string {
  if (!existsSync(paths.packs)) return '';
  return readdirSync(paths.packs)
    .filter((n) => !n.startsWith('.') && existsSync(join(paths.packs, n, 'pack.json')))
    .map((n) => `${n}:${statSync(join(paths.packs, n, 'pack.json')).mtimeMs}`)
    .join('|');
}

function getLibrary(): Promise<Library> {
  const now = fingerprint();
  if (library && now === stamp) return library;
  stamp = now;
  library = (async () => {
    const blocked = await blocklist();
    const minRights = Math.max(0, RIGHTS.indexOf(env('GREP_MEME_PACKS_MIN_RIGHTS') ?? 'unverified'));
    const items = new Map<string, MemeResult>();
    const mini = new MiniSearch({
      fields: ['title', 'quote', 'aliases', 'tags', 'emotions', 'description'],
      storeFields: [],
      searchOptions: { boost: { title: 3, quote: 3, aliases: 2.5, tags: 2, emotions: 1.5 }, prefix: (t) => t.length > 3, fuzzy: (t) => (t.length > 5 ? 0.15 : false), combineWith: 'OR' },
    });
    for (const name of now ? now.split('|').map((x) => x.slice(0, x.lastIndexOf(':'))) : []) {
      const dir = join(paths.packs, name);
      let pack: Pack;
      try {
        pack = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')) as Pack;
        if (!Array.isArray(pack.items)) throw new Error('no items');
      } catch (e) {
        log(`skipping pack ${name}: ${(e as Error).message}`);
        continue;
      }
      const docs = [];
      for (const it of pack.items) {
        // Lazy packs list items that aren't downloaded yet; fetching those is grep-meme-packs' job.
        if (blocked(pack.name, it) || !it.files?.length || !it.files.every((f) => existsSync(join(dir, ...f.path.split('/'))))) continue;
        const r = toResult(pack, dir, it);
        if (RIGHTS.indexOf(r.rights ?? 'unverified') < minRights) continue;
        items.set(r.id, r);
        docs.push({ id: r.id, title: it.title, quote: it.quote ?? '', aliases: (it.aliases ?? []).join(' '), tags: (it.tags ?? []).join(' '), emotions: (it.emotions ?? []).join(' '), description: (it.description ?? '').slice(0, 200) });
      }
      mini.addAll(docs);
    }
    return { items, mini };
  })();
  return library;
}

export async function getPackItem(id: string): Promise<MemeResult | undefined> {
  return (await getLibrary()).items.get(id);
}

export const packs: Provider = {
  name: 'packs',
  kinds: ['clip', 'gif', 'sticker', 'sfx', 'image'],
  about: 'Media packs installed with the grep-meme-packs plugin: files already on this machine, each with a license and rights status.',
  available: () => (fingerprint() ? { ok: true } : { ok: false, reason: 'no packs installed (optional: add the grep-meme-packs plugin and install one)' }),
  async search(q: SearchQuery): Promise<MemeResult[]> {
    const { items, mini } = await getLibrary();
    const out: MemeResult[] = [];
    for (const hit of mini.search(q.query)) {
      const r = items.get(String(hit.id))!;
      if (q.kinds?.length && !q.kinds.includes(r.kind)) continue;
      if (q.safe && r.nsfw) continue;
      if (q.region && q.region.toUpperCase() !== 'GLOBAL' && r.region && r.region !== 'GLOBAL' && r.region !== q.region.toUpperCase()) continue;
      out.push(r);
      if (out.length >= q.limit) break;
    }
    return out;
  },
};
