import { createHash } from 'node:crypto';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { USER_AGENT, settings } from './config.ts';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function http(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = settings.timeoutMs, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    headers: { 'user-agent': USER_AGENT, ...(rest.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new HttpError(res.status, `HTTP ${res.status} for ${redact(url)}: ${body.slice(0, 200)}`);
  }
  return res;
}

export async function getJson<T = unknown>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const res = await http(url, { ...init, headers: { accept: 'application/json', ...(init.headers ?? {}) } });
  return (await res.json()) as T;
}

/** Stream a URL to disk atomically. */
export async function download(url: string, dest: string, timeoutMs = 120_000): Promise<string> {
  const res = await http(url, { timeoutMs });
  if (!res.body) throw new Error(`Empty body for ${redact(url)}`);
  // Unique temp name: two fetches of the same meme at once must not write into the same .part.
  const tmp = `${dest}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(tmp));
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  return dest;
}

/** Path of a file:// URL; anything else is returned unchanged. */
export function localPath(url: string): string {
  return url.startsWith('file:') ? fileURLToPath(url) : url;
}

/** Strip API keys from URLs before they appear in errors/logs. */
export function redact(url: string): string {
  return url
    .replace(/([?&](?:api_key|key|token)=)[^&]+/gi, '$1***')
    .replace(/(api\.klipy\.com\/api\/v1\/)[^/]+/i, '$1***');
}

export function hash(s: string, len = 10): string {
  return createHash('sha256').update(s).digest('hex').slice(0, len);
}

export function slugify(s: string, max = 60): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9ऀ-ॿ]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '') || 'meme';
}

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'is', 'in', 'on', 'for', 'with', 'meme', 'memes', 'video', 'clip', 'template', 'sound', 'effect', 'hd', 'download']);

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9ऀ-ॿ]+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/** Has letters that tokens() does not split into words and the English search model can't read. */
export const otherScript = (s: string): boolean => /[^\p{Script=Latin}\p{Script=Devanagari}\P{L}]/u.test(s);

/** "gadbad" ~ "gadbadi". A word of three letters only takes one more ("cat" ~ "cats"): "chi" is not "child". */
const extendsWord = (short: string, long: string): boolean => long.startsWith(short) && (short.length > 3 || (short.length === 3 && long.length === 4));

/** Fraction of `needle` tokens present in `hay` (0..1). */
export function overlap(needle: string, hay: string): number {
  const n = new Set(tokens(needle));
  if (!n.size) return 0;
  const h = new Set(tokens(hay));
  let hit = 0;
  for (const t of n) if (h.has(t) || [...h].some((x) => (x.length > t.length ? extendsWord(t, x) : extendsWord(x, t)))) hit++;
  return hit / n.size;
}

export function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function extOf(url: string): string | undefined {
  try {
    const p = new URL(url).pathname;
    const m = /\.([a-z0-9]{2,5})$/i.exec(p);
    return m?.[1]?.toLowerCase();
  } catch {
    return /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(url)?.[1]?.toLowerCase();
  }
}

export async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => {
        t = setTimeout(() => rej(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (t) clearTimeout(t);
  }
}

/**
 * Run async jobs with bounded concurrency, preserving order. On the first failure no new jobs start, the
 * running ones are awaited, and that first error is thrown: callers that clean up afterwards (rm of a
 * staging dir) no longer race workers that are still writing into it.
 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  let firstError: unknown;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]!, i);
      } catch (e) {
        if (!failed) {
          failed = true;
          firstError = e;
        }
      }
    }
  });
  await Promise.all(workers);
  if (failed) throw firstError;
  return out;
}

export function log(...args: unknown[]): void {
  // stdout is the MCP transport; all diagnostics go to stderr.
  if (process.env.GREP_MEME_QUIET) return;
  console.error('[grep-meme]', ...args);
}

/**
 * Write a file so readers never see it half-written: write a unique temp file beside it, then rename
 * (atomic on the same filesystem). Two processes (the MCP server and the CLI, or two Claude sessions)
 * share these caches, and a torn JSON file used to reset the cache silently.
 */
export function writeFileAtomic(file: string, data: string | Buffer): void {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw e;
  }
}
