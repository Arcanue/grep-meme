import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { settings } from '../config.ts';
import { download, http, log, redact, sha256File } from '../util.ts';
import type { PackSource } from './schema.ts';

/** GitHub release assets can't contain "/", so packs are uploaded with "/" → "__". */
export const ghAssetName = (rel: string) => rel.replaceAll('/', '__');

const enc = (rel: string) => rel.split('/').map(encodeURIComponent).join('/');

/** Where `rel` (a path inside the pack, e.g. "media/x.mp4" or "pack.json") lives for a source. */
export function locate(src: PackSource, rel: string): { url: string } | { path: string } | undefined {
  switch (src.type) {
    case 'hf': {
      const prefix = src.path ? src.path.replace(/^\/+|\/+$/g, '') + '/' : '';
      return { url: `${settings.hfEndpoint}/datasets/${src.repo}/resolve/${encodeURIComponent(src.revision ?? 'main')}/${enc(prefix + rel)}` };
    }
    case 'github-release':
      return { url: `https://github.com/${src.repo}/releases/download/${encodeURIComponent(src.tag)}/${encodeURIComponent(ghAssetName(rel))}` };
    case 'http':
      return { url: src.base.replace(/\/+$/, '') + '/' + enc(rel) };
    case 'dir': {
      const base = isAbsolute(src.path) ? src.path : resolve(src.path);
      return { path: join(base, ...rel.split('/')) };
    }
    case 'archive':
      return undefined; // whole-archive only
  }
}

export function describeSource(src: PackSource): string {
  switch (src.type) {
    case 'hf':
      return `hf:${src.repo}@${src.revision ?? 'main'}${src.path ? '/' + src.path : ''}`;
    case 'github-release':
      return `github:${src.repo}#${src.tag}`;
    case 'http':
      return src.base;
    case 'archive':
      return src.url;
    case 'dir':
      return `dir:${src.path}`;
  }
}

/** Registry sources + user-configured mirrors (`GREP_MEME_PACKS_MIRRORS`), local first, network next. */
export function withMirrors(sources: PackSource[], pack: string, version: string): PackSource[] {
  const extra: PackSource[] = settings.mirrors.map((m) =>
    /^https?:\/\//.test(m) ? { type: 'http', base: `${m.replace(/\/+$/, '')}/${pack}/${version}/` } : { type: 'dir', path: join(m, pack, version) },
  );
  const all = [...sources, ...extra];
  const seen = new Set<string>();
  const unique = all.filter((s) => {
    const k = describeSource(s);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // Prefer local dirs (fast, offline), then per-file hosts; archives last (they're all-or-nothing).
  const rank = (s: PackSource) => (s.type === 'dir' ? 0 : s.type === 'archive' ? 2 : 1);
  return unique.sort((a, b) => rank(a) - rank(b));
}

/** Read a small file (pack.json) from the first source that has it. */
export async function readFromSources(sources: PackSource[], rel: string): Promise<{ data: Buffer; source: PackSource }> {
  const errors: string[] = [];
  for (const src of sources) {
    const loc = locate(src, rel);
    if (!loc) continue;
    try {
      if ('path' in loc) {
        if (!existsSync(loc.path)) throw new Error(`not found: ${loc.path}`);
        return { data: await readFile(loc.path), source: src };
      }
      const res = await http(loc.url, { timeoutMs: settings.timeoutMs });
      return { data: Buffer.from(await res.arrayBuffer()), source: src };
    } catch (e) {
      errors.push(`${describeSource(src)}: ${(e as Error).message}`);
    }
  }
  throw new Error(`Could not read ${rel} from any source:\n  ${errors.join('\n  ') || '(no per-file sources; archive-only pack)'}`);
}

/**
 * Fetch one pack file to `dest`, verifying sha256, trying each source in turn (so a takedown or
 * outage on one host falls through to the next mirror).
 */
export async function fetchFile(sources: PackSource[], rel: string, dest: string, sha: string): Promise<PackSource> {
  const errors: string[] = [];
  for (const src of sources) {
    const loc = locate(src, rel);
    if (!loc) continue;
    try {
      if ('path' in loc) {
        if (!existsSync(loc.path)) throw new Error('not found');
        const got = await sha256File(loc.path);
        if (got !== sha) throw new Error(`sha256 mismatch (${got.slice(0, 12)}…)`);
        await mkdir(dirname(dest), { recursive: true });
        // Copy to a temp name, re-check, then rename: an interrupted copy must never leave a truncated
        // file at `dest`, which existsSync-based "already downloaded" checks would trust forever.
        const tmp = `${dest}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.part`;
        try {
          await copyFile(loc.path, tmp);
          if ((await sha256File(tmp)) !== sha) throw new Error('sha256 mismatch after copy');
          await rename(tmp, dest);
        } catch (e) {
          await rm(tmp, { force: true });
          throw e;
        }
      } else {
        await download(loc.url, dest, { sha256: sha });
      }
      return src;
    } catch (e) {
      const msg = `${describeSource(src)}: ${(e as Error).message}`;
      log(`fetch ${rel} failed from ${redact(msg)}`);
      errors.push(msg);
    }
  }
  throw new Error(`Could not fetch ${rel} from any source:\n  ${errors.join('\n  ') || '(no per-file sources)'}`);
}
