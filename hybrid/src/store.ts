import { readFileSync } from 'node:fs';
import { ensureDir, paths } from './config.ts';
import { writeJsonAtomic } from './memory.ts';
import type { MemeResult } from './types.ts';

/**
 * Remembers results returned by searches so that later get/fetch/preview calls can look them up by id,
 * even across MCP server restarts or between the CLI and the server. Bounded LRU persisted to disk.
 */
const MAX = 3000;
let mem: Map<string, MemeResult> | undefined;
let dirty = false;
let timer: NodeJS.Timeout | undefined;

function load(): Map<string, MemeResult> {
  if (mem) return mem;
  mem = new Map();
  try {
    const arr = JSON.parse(readFileSync(paths.resultStore, 'utf8')) as MemeResult[];
    for (const r of arr) mem.set(r.id, r);
  } catch {}
  return mem;
}

function flushSoon(): void {
  dirty = true;
  if (timer) return;
  timer = setTimeout(flush, 500);
  timer.unref?.();
}

export function flush(): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  if (!dirty || !mem) return;
  dirty = false;
  try {
    ensureDir(paths.cache);
    // Another process (CLI vs MCP server, or a second session) may have remembered ids since we loaded:
    // keep theirs too, with ours taking precedence and counting as most recent.
    let disk: MemeResult[] = [];
    try {
      disk = JSON.parse(readFileSync(paths.resultStore, 'utf8')) as MemeResult[];
    } catch {}
    const merged = new Map<string, MemeResult>();
    for (const r of disk) if (!mem.has(r.id)) merged.set(r.id, r);
    for (const [id, r] of mem) merged.set(id, r);
    const all = [...merged.values()].slice(-MAX);
    writeJsonAtomic(paths.resultStore, all);
  } catch {}
}

export function remember(results: MemeResult[]): void {
  const m = load();
  for (const r of results) {
    if (r.source === 'index' || r.source === 'packs') continue; // always resolvable from their own library
    const { score: _score, ...rest } = r;
    m.delete(r.id);
    m.set(r.id, rest);
  }
  while (m.size > MAX) m.delete(m.keys().next().value!);
  flushSoon();
}

export function recall(id: string): MemeResult | undefined {
  return load().get(id);
}

process.once('exit', flush);
