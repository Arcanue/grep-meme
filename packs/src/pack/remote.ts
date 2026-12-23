import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ensureDir, paths, settings } from '../config.ts';
import { compareVersions, getJson, hash, isUrl, log, writeFileAtomic } from '../util.ts';
import {
  BlocklistSchema,
  RegistrySchema,
  formatIssues,
  type BlockEntry,
  type Blocklist,
  type Registry,
  type RegistryPack,
} from './schema.ts';

/**
 * Fetch a JSON document (URL or local path) with an on-disk cache. Network failures fall back to the
 * last cached copy, so the client keeps working offline.
 */
async function cachedJson(src: string, force = false): Promise<{ data: unknown; from: 'network' | 'cache' | 'file' } | undefined> {
  if (!isUrl(src)) {
    const p = resolve(src);
    if (!existsSync(p)) {
      log(`registry/blocklist file not found: ${p}`);
      return undefined;
    }
    return { data: JSON.parse(readFileSync(p, 'utf8')), from: 'file' };
  }
  const cacheFile = join(ensureDir(paths.cache), `remote-${hash(src, 12)}.json`);
  const fresh = existsSync(cacheFile) && Date.now() - statSync(cacheFile).mtimeMs < settings.registryTtlMs;
  if (!force && fresh) return { data: JSON.parse(readFileSync(cacheFile, 'utf8')), from: 'cache' };
  if (!settings.offline) {
    try {
      const data = await getJson(src, 10_000);
      writeFileAtomic(cacheFile, JSON.stringify(data));
      return { data, from: 'network' };
    } catch (e) {
      log(`could not fetch ${src}: ${(e as Error).message}`);
    }
  }
  if (existsSync(cacheFile)) return { data: JSON.parse(readFileSync(cacheFile, 'utf8')), from: 'cache' };
  return undefined;
}

// ---------------------------------------------------------------- registry

export interface MergedRegistry {
  packs: Map<string, RegistryPack>;
  loaded: { src: string; from: string; packs: number }[];
  errors: string[];
}

let registryCache: MergedRegistry | undefined;

/**
 * Merge all configured registries + the bundled one. For the same pack name the highest version wins;
 * when two registries list the *same* version with the same pack_sha256 their sources are combined,
 * so independent mirror registries add redundancy instead of replacing each other.
 */
export async function loadRegistry(force = false): Promise<MergedRegistry> {
  if (registryCache && !force) return registryCache;
  const out: MergedRegistry = { packs: new Map(), loaded: [], errors: [] };
  for (const src of [...settings.registries, paths.bundledRegistry]) {
    const got = await cachedJson(src, force);
    if (!got) continue;
    const r = RegistrySchema.safeParse(got.data);
    if (!r.success) {
      out.errors.push(`${src}: ${formatIssues(r.error).join('; ')}`);
      continue;
    }
    out.loaded.push({ src, from: got.from, packs: r.data.packs.length });
    for (const p of r.data.packs) {
      const cur = out.packs.get(p.name);
      if (!cur || compareVersions(p.version, cur.version) > 0) out.packs.set(p.name, { ...p, sources: [...p.sources] });
      else if (cur.version === p.version && cur.pack_sha256 === p.pack_sha256) cur.sources.push(...p.sources);
    }
  }
  registryCache = out;
  return out;
}

export function readRegistryFile(path: string): Registry {
  const r = RegistrySchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!r.success) throw new Error(`Invalid registry ${path}:\n  ${formatIssues(r.error).join('\n  ')}`);
  return r.data;
}

// ---------------------------------------------------------------- blocklist

export class BlockIndex {
  private packs = new Map<string, BlockEntry>();
  private items = new Map<string, BlockEntry>();
  private hashes = new Map<string, BlockEntry>();
  readonly size: number;

  constructor(entries: BlockEntry[]) {
    for (const e of entries) {
      if (e.sha256) this.hashes.set(e.sha256, e);
      if (e.pack && e.item) this.items.set(`${e.pack}/${e.item}`, e);
      else if (e.pack && !e.sha256) this.packs.set(e.pack, e);
    }
    this.size = entries.length;
  }

  pack(name: string): BlockEntry | undefined {
    return this.packs.get(name);
  }

  /** Blocked if the pack, the item, or any of its file hashes is listed. */
  item(pack: string, item: string, sha256s: string[] = []): BlockEntry | undefined {
    return this.packs.get(pack) ?? this.items.get(`${pack}/${item}`) ?? sha256s.map((h) => this.hashes.get(h)).find(Boolean);
  }
}

function bundledBlocklist(): Blocklist {
  try {
    return BlocklistSchema.parse(JSON.parse(readFileSync(paths.bundledBlocklist, 'utf8')));
  } catch {
    return { format: 1, entries: [] };
  }
}

let blockCache: BlockIndex = new BlockIndex(bundledBlocklist().entries);
let blockLoaded = false;
/** When a list could not be read: ask again after a while, not never and not on every call. */
let blockRetryAt = 0;

/** Current blocklist (bundled copy until refreshBlocklist() has run). Sync for hot paths. */
export function blocklist(): BlockIndex {
  return blockCache;
}

/** Union of the bundled blocklist and every configured remote/local blocklist. */
export async function refreshBlocklist(force = false): Promise<BlockIndex> {
  if (!force && (blockLoaded || Date.now() < blockRetryAt)) return blockCache;
  let missing = false;
  const entries: BlockEntry[] = [...bundledBlocklist().entries];
  for (const src of settings.blocklists) {
    const got = await cachedJson(src, force);
    if (!got) {
      missing = true;
      continue;
    }
    const r = BlocklistSchema.safeParse(got.data);
    if (r.success) entries.push(...r.data.entries);
    else log(`invalid blocklist ${src}: ${formatIssues(r.error).join('; ')}`);
  }
  blockCache = new BlockIndex(entries);
  blockLoaded = !missing || settings.offline;
  blockRetryAt = Date.now() + 5 * 60_000;
  return blockCache;
}
