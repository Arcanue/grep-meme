/**
 * Pre-download the hybrid plugin's curated meme index (famous Indian + global reaction clips and
 * meme sounds) into a LOCAL-ONLY pack, so they work offline and through the packs tools.
 *
 * Uses hybrid's own `fetch` (yt-dlp + ffmpeg). These are third-party copyrighted moments: the pack
 * is marked rights "unverified", is never added to the registry and must never be published.
 *
 *   node scripts/import/hybrid-index.ts [--only id1,id2] [--no-install] [--concurrency 3]
 */
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { parse } from 'yaml';
import { finish } from './fsd50k.ts';
import { exists, log, mapLimit, packDir, writePackSources } from './lib.ts';

const pexec = promisify(execFile);
const HYBRID = resolve(import.meta.dirname, '../../../hybrid');
const { values: o } = parseArgs({ options: { only: { type: 'string' }, 'no-install': { type: 'boolean' }, concurrency: { type: 'string' } }, strict: false });

interface Entry {
  id: string;
  title: string;
  kind: 'clip' | 'sfx' | 'gif' | 'sticker' | 'image';
  quote?: string;
  description: string;
  tags?: string[];
  emotions?: string[];
  aliases?: string[];
  language?: string;
  region?: string;
  nsfw?: boolean;
  origin?: { type?: string; name?: string; year?: number; creator?: string; url?: string };
}

const ORIGIN_TYPES = new Set(['original', 'creator', 'film', 'tv', 'web-series', 'viral', 'news', 'game', 'anime', 'music', 'ad', 'stream', 'stock', 'other']);

async function main(): Promise<void> {
  const only = typeof o.only === 'string' ? new Set(o.only.split(',')) : undefined;
  const entries: Entry[] = [];
  for (const sub of readdirSync(join(HYBRID, 'index'), { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    for (const f of readdirSync(join(HYBRID, 'index', sub.name))) {
      if (!f.endsWith('.yaml')) continue;
      const e = parse(readFileSync(join(HYBRID, 'index', sub.name, f), 'utf8')) as Entry;
      if (!only || only.has(e.id)) entries.push(e);
    }
  }
  const dir = packDir('desi-meme-classics-local');
  log(`hybrid index: ${entries.length} entries → ${dir}`);
  const items: Record<string, Record<string, unknown>> = {};
  let ok = 0;
  const failed: string[] = [];
  await mapLimit(entries, Number(o.concurrency ?? 3), async (e) => {
    const sub = e.kind === 'sfx' ? 'sfx' : e.kind === 'clip' ? 'clips' : `${e.kind}s`;
    const fmt = e.kind === 'sfx' ? 'mp3' : e.kind === 'clip' ? 'mp4' : 'original';
    const dest = join(dir, 'media', sub);
    mkdirSync(dest, { recursive: true });
    const done = readdirSync(dest).some((f) => f.startsWith(`${e.id}.`));
    if (!done) {
      try {
        await pexec('node', [join(HYBRID, 'src', 'cli.ts'), 'fetch', e.id, '--format', fmt, '--dest', dest, '--name', e.id, '--json'], { cwd: HYBRID, timeout: 300_000, maxBuffer: 16 << 20 });
      } catch (err) {
        failed.push(e.id);
        log(`  fail ${e.id}: ${String((err as { stderr?: string }).stderr ?? (err as Error).message).trim().split('\n').pop()?.slice(0, 160)}`);
        return;
      }
    }
    if (!readdirSync(dest).some((f) => f.startsWith(`${e.id}.`))) {
      failed.push(e.id);
      return;
    }
    const origin = e.origin?.type && ORIGIN_TYPES.has(e.origin.type) ? Object.fromEntries(Object.entries(e.origin).filter(([k]) => ['type', 'name', 'year', 'creator', 'url'].includes(k))) : { type: 'other' };
    items[e.id] = {
      title: e.title,
      kind: e.kind,
      ...(e.quote ? { quote: e.quote } : {}),
      description: e.description,
      ...(e.tags?.length ? { tags: e.tags } : {}),
      ...(e.emotions?.length ? { emotions: e.emotions } : {}),
      ...(e.aliases?.length ? { aliases: e.aliases } : {}),
      ...(e.language ? { language: e.language } : {}),
      ...(e.region ? { region: e.region } : {}),
      ...(e.nsfw ? { nsfw: true } : {}),
      rights: 'unverified',
      origin,
    };
    ok++;
    if (ok % 10 === 0) log(`  ${ok}/${entries.length}`);
  });
  writePackSources(dir, {
    name: 'desi-meme-classics-local',
    version: '1.0.0',
    title: 'Desi + global meme classics (local cache)',
    description: 'Local, offline copies of the grep-meme curated index: famous Bollywood/TV/viral Indian reaction clips and meme sounds plus global classics, fetched on this machine with yt-dlp. Third-party copyrighted moments — personal/fair-use editing only. NOT for redistribution: never publish this pack.',
    license: 'LicenseRef-third-party-unverified',
    rights: 'unverified',
    attribution: 'Clips belong to their respective rights holders (films, TV channels, creators). Downloaded locally from public sources via grep-meme; credit the origin when you use one.',
  }, items);
  log(`desi-meme-classics-local: ${ok} items, ${failed.length} failed${failed.length ? ` (${failed.join(', ')})` : ''}`);
  if (!o['no-install'] && ok) await finish(dir);
}

await main();
