import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { USER_AGENT, settings } from './config.ts';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function authHeaders(url: string): Record<string, string> {
  // Only send the HF token to the HF endpoint (private/gated datasets).
  if (settings.hfToken && url.startsWith(settings.hfEndpoint + '/')) return { authorization: `Bearer ${settings.hfToken}` };
  return {};
}

export async function http(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  if (settings.offline) throw new Error(`offline mode (GREP_MEME_PACKS_OFFLINE): refusing to fetch ${redact(url)}`);
  const { timeoutMs = settings.timeoutMs, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    redirect: 'follow',
    headers: { 'user-agent': USER_AGENT, ...authHeaders(url), ...(rest.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new HttpError(res.status, `HTTP ${res.status} for ${redact(url)}: ${body.slice(0, 200)}`);
  }
  return res;
}

export async function getJson<T = unknown>(url: string, timeoutMs?: number): Promise<T> {
  const res = await http(url, { timeoutMs, headers: { accept: 'application/json' } });
  return (await res.json()) as T;
}

/**
 * Stream a URL to disk atomically, hashing on the fly. If `sha256` is given the file is only
 * moved into place when the hash matches. Returns the hex digest.
 */
export async function download(url: string, dest: string, opts: { sha256?: string; timeoutMs?: number } = {}): Promise<string> {
  const res = await http(url, { timeoutMs: opts.timeoutMs ?? 10 * 60_000 });
  if (!res.body) throw new Error(`Empty body for ${redact(url)}`);
  await mkdir(dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  const h = createHash('sha256');
  const tap = new Transform({
    transform(chunk, _enc, cb) {
      h.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as never), tap, createWriteStream(tmp));
    const digest = h.digest('hex');
    if (opts.sha256 && digest !== opts.sha256.toLowerCase()) {
      throw new Error(`sha256 mismatch for ${redact(url)}: expected ${opts.sha256.slice(0, 12)}…, got ${digest.slice(0, 12)}…`);
    }
    await rename(tmp, dest);
    return digest;
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

export function sha256(s: string | Buffer): string {
  return createHash('sha256').update(s).digest('hex');
}

/** Strip tokens from URLs before they appear in errors/logs. */
export function redact(url: string): string {
  return url.replace(/([?&](?:api_key|key|token|access_token)=)[^&]+/gi, '$1***');
}

export function hash(s: string, len = 10): string {
  return sha256(s).slice(0, len);
}

export function slugify(s: string, max = 60): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max)
      .replace(/-+$/g, '') || 'item'
  );
}

export function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function humanBytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

/** Run async jobs with bounded concurrency, preserving order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Compare dotted versions (1.10.0 > 1.9.3). Non-numeric parts compare as strings. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/);
  const pb = b.split(/[.+-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0';
    const y = pb[i] ?? '0';
    const nx = Number(x);
    const ny = Number(y);
    const c = Number.isFinite(nx) && Number.isFinite(ny) ? nx - ny : x.localeCompare(y);
    if (c) return Math.sign(c);
  }
  return 0;
}

export function isUrl(s: string): boolean {
  return /^https?:\/\//i.test(s);
}

export function log(...args: unknown[]): void {
  // stdout is the MCP transport; all diagnostics go to stderr.
  if (process.env.GREP_MEME_QUIET) return;
  console.error('[grep-meme-packs]', ...args);
}
