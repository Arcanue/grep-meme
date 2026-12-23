/** Shared helpers for pack importers (bulk builders from openly licensed, no-signup sources). */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

export const UA = 'grep-meme-packs-importer/0.1 (+https://github.com/arcanue/grep-meme)';
export const SRC_ROOT = process.env.GREP_MEME_PACK_SRC ?? join(homedir(), '.grep-meme', 'pack-src');
const pexec = promisify(execFile);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch with retries + backoff on 429/5xx. */
export async function get(url: string, opts: { tries?: number; timeoutMs?: number; accept?: string } = {}): Promise<Response> {
  const tries = opts.tries ?? 6;
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, ...(opts.accept ? { accept: opts.accept } : {}) }, signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000), redirect: 'follow' });
      if (res.ok) return res;
      if (res.status === 404 || res.status === 403 || res.status === 410) throw Object.assign(new Error(`HTTP ${res.status} ${url}`), { fatal: true });
      last = new Error(`HTTP ${res.status} ${url}`);
      const ra = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000 * 2 ** i);
    } catch (e) {
      if ((e as { fatal?: boolean }).fatal) throw e;
      last = e;
      await sleep(1000 * 2 ** i);
    }
  }
  throw last;
}

export async function getJson<T>(url: string): Promise<T> {
  return (await (await get(url, { accept: 'application/json' })).json()) as T;
}

export async function download(url: string, dest: string): Promise<void> {
  const res = await get(url, { timeoutMs: 180_000 });
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

export async function ff(args: string[], timeoutMs = 120_000): Promise<void> {
  await pexec('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { timeout: timeoutMs, maxBuffer: 16 << 20 });
}

export async function probeDuration(path: string): Promise<number | undefined> {
  try {
    const { stdout } = await pexec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], { timeout: 30_000 });
    const d = Number(stdout.trim());
    return Number.isFinite(d) ? d : undefined;
  } catch {
    return undefined;
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

export function slug(s: string, max = 48): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/\.(wav|mp3|aif+|flac|ogg|gif|png|jpe?g|webm|mp4)$/i, '')
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max)
      .replace(/-+$/g, '') || 'item'
  );
}

export function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim();
}

export function firstSentence(s: string, max = 200): string {
  const t = stripHtml(s);
  const m = /^(.{20,}?[.!?])\s/.exec(t);
  const out = (m?.[1] ?? t).slice(0, max);
  return out.length < t.length && !m ? out.replace(/\s+\S*$/, '') + '…' : out;
}

/** Creative Commons URL → SPDX id. */
export function ccToSpdx(url: string): string | undefined {
  const u = url.toLowerCase();
  if (u.includes('publicdomain/zero')) return 'CC0-1.0';
  if (u.includes('publicdomain/mark')) return 'LicenseRef-PDM';
  const m = /licenses\/(by(?:-sa)?(?:-nc)?(?:-nd)?)\/(\d\.\d)/.exec(u);
  return m ? `CC-${m[1]!.toUpperCase()}-${m[2]}` : undefined;
}

export interface PackMeta {
  name: string;
  version: string;
  title: string;
  description: string;
  license: string;
  rights: string;
  attribution?: string;
  languages?: string[];
  regions?: string[];
  homepage?: string;
}

export function writePackSources(dir: string, meta: PackMeta, items: Record<string, Record<string, unknown>>): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'pack.yaml'), stringify(meta));
  writeFileSync(join(dir, 'items.yaml'), stringify(items, { lineWidth: 0, aliasDuplicateObjects: false }));
}

export function packDir(name: string): string {
  const d = join(SRC_ROOT, name);
  mkdirSync(d, { recursive: true });
  return d;
}

export function exists(p: string): boolean {
  return existsSync(p);
}

export function log(...a: unknown[]): void {
  console.error(new Date().toISOString().slice(11, 19), ...a);
}
