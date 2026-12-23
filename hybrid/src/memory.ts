import { readFileSync } from 'node:fs';
import { ensureDir, paths } from './config.ts';
import { writeFileAtomic } from './util.ts';
import type { Place } from './edit/types.ts';

/**
 * What grep-meme learned from past edits: which video really is a given meme, which ones were wrong,
 * and what was used recently. One small JSON file in the user's grep-meme home.
 */
export interface ConfirmedPick {
  url: string;
  start?: number;
  end?: number;
  /** What start and end were cut for: the opening or the ending of a video. Without it, a line. */
  place?: Place;
  title?: string;
  at: string;
}

interface Memory {
  confirmed: Record<string, ConfirmedPick>;
  rejected: Record<string, { id: string; reason?: string; at: string }>;
  used: { id: string; project: string; at: string }[];
}

const MAX_USED = 500;

/** Replace a JSON file in one step, so a crash or a parallel read never sees half of it. */
export function writeJsonAtomic(file: string, value: unknown, indent?: number): void {
  writeFileAtomic(file, JSON.stringify(value, null, indent));
}

function read(): Memory {
  try {
    const m = JSON.parse(readFileSync(paths.memory, 'utf8')) as Partial<Memory>;
    return { confirmed: m.confirmed ?? {}, rejected: m.rejected ?? {}, used: m.used ?? [] };
  } catch {
    return { confirmed: {}, rejected: {}, used: [] };
  }
}

/** Read, change and write in one synchronous step: parallel fetches can't drop each other's updates. */
function update(fn: (m: Memory) => void): void {
  const m = read();
  fn(m);
  ensureDir(paths.home);
  writeJsonAtomic(paths.memory, m, 2);
}

/** One key per video, whatever URL form it came in. */
export function videoKey(url: string): string {
  const id = /(?:[?&]v=|youtu\.be\/|\/shorts\/|\/embed\/)([\w-]{11})/.exec(url)?.[1];
  return id ? `youtube:${id}` : url;
}

export const confirmedPick = (id: string): ConfirmedPick | undefined => read().confirmed[id];
export const allConfirmed = (): Record<string, ConfirmedPick> => read().confirmed;
export const isRejected = (id: string, url: string): boolean => !!read().rejected[`${id}|${videoKey(url)}`];
export const rejectionCount = (id: string): number => Object.keys(read().rejected).filter((k) => k.startsWith(`${id}|`)).length;

export function confirmPick(id: string, pick: Omit<ConfirmedPick, 'at'>): void {
  update((m) => {
    m.confirmed[id] = { ...pick, at: new Date().toISOString() };
    delete m.rejected[`${id}|${videoKey(pick.url)}`];
  });
}

export function rejectPick(id: string, url: string, reason?: string): void {
  update((m) => {
    m.rejected[`${id}|${videoKey(url)}`] = { id, ...(reason ? { reason } : {}), at: new Date().toISOString() };
    if (m.confirmed[id] && videoKey(m.confirmed[id].url) === videoKey(url)) delete m.confirmed[id];
  });
}

/** Record that a finished edit used these memes. Re-running the same project doesn't count twice. */
export function recordUse(ids: string[], project: string): void {
  update((m) => {
    m.used = m.used.filter((u) => u.project !== project);
    for (const id of new Set(ids)) m.used.push({ id, project, at: new Date().toISOString() });
    m.used = m.used.slice(-MAX_USED);
  });
}

/** How many other projects used this meme lately. */
export function recentUses(id: string, exceptProject: string, days = 60): number {
  const since = Date.now() - days * 86_400_000;
  return new Set(read().used.filter((u) => u.id === id && u.project !== exceptProject && Date.parse(u.at) > since).map((u) => u.project)).size;
}
