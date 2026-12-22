import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ensureDir } from '../config.ts';
import { writeJsonAtomic } from '../memory.ts';
import type { MemePlan } from './types.ts';

export const PLAN_FILE = 'meme-plan.json';

export const planPath = (dir: string): string => join(resolve(dir), PLAN_FILE);

export function loadPlan(dir: string): MemePlan {
  const file = planPath(dir);
  if (!existsSync(file)) throw new Error(`No meme plan in ${resolve(dir)}. Start with read_video {dir, video}.`);
  let plan: MemePlan;
  try {
    plan = JSON.parse(readFileSync(file, 'utf8')) as MemePlan;
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${(e as Error).message}). Fix it, or delete it and run read_video again.`);
  }
  if (plan.version !== 1 || !plan.video?.canvas || !Array.isArray(plan.beats)) throw new Error(`${file} is not a grep-meme plan this version can read. Delete it and run read_video again.`);
  return plan;
}

export function savePlan(dir: string, plan: MemePlan): string {
  ensureDir(resolve(dir));
  plan.updated = new Date().toISOString();
  const file = planPath(dir);
  writeJsonAtomic(file, plan, 1);
  return file;
}

const queues = new Map<string, Promise<unknown>>();

/** Run plan changes for one folder one after another, so parallel tool calls don't overwrite each other. */
export function withPlanLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(dir);
  const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  queues.set(key, next.catch(() => undefined));
  return next;
}
