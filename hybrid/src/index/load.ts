import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import { paths, settings } from '../config.ts';
import type { MemeResult } from '../types.ts';
import { IndexEntrySchema, type IndexEntry } from './schema.ts';

export interface LoadedEntry {
  entry: IndexEntry;
  file: string;
  origin: 'bundled' | 'user' | 'extra';
}

export interface LoadIssue {
  file: string;
  message: string;
}

export function walkYaml(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue; // dangling symlink or a file removed meanwhile: one bad entry must not break all searches
    }
    if (st.isDirectory()) out.push(...walkYaml(p));
    else if (/\.ya?ml$/i.test(name)) out.push(p);
  }
  return out.sort();
}

export function parseEntryFile(file: string): { entry?: IndexEntry; issue?: string } {
  let raw: unknown;
  try {
    raw = parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return { issue: `YAML parse error: ${(e as Error).message}` };
  }
  const r = IndexEntrySchema.safeParse(raw);
  if (!r.success) {
    return { issue: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
  }
  return { entry: r.data };
}

/** Load bundled + user + extra index dirs. Later dirs override earlier ones by id. */
export function loadIndex(dirs?: { dir: string; origin: LoadedEntry['origin'] }[]): { entries: LoadedEntry[]; issues: LoadIssue[] } {
  const sources = dirs ?? [
    { dir: paths.bundledIndex, origin: 'bundled' as const },
    { dir: paths.userIndex, origin: 'user' as const },
    ...settings.extraIndexDirs.map((dir) => ({ dir, origin: 'extra' as const })),
  ];
  const byId = new Map<string, LoadedEntry>();
  const issues: LoadIssue[] = [];
  for (const { dir, origin } of sources) {
    for (const file of walkYaml(dir)) {
      const { entry, issue } = parseEntryFile(file);
      if (issue || !entry) {
        issues.push({ file: relative(process.cwd(), file), message: issue ?? 'unknown error' });
        continue;
      }
      byId.set(entry.id, { entry, file, origin });
    }
  }
  return { entries: [...byId.values()], issues };
}

let cached: { entries: LoadedEntry[]; issues: LoadIssue[] } | undefined;
export function getIndex(reload = false) {
  if (!cached || reload) cached = loadIndex();
  return cached;
}

/** A picture that can be downloaded as it is, unlike a video page. */
export const directPicture = (e: IndexEntry): string | undefined => (e.kind !== 'clip' && e.kind !== 'sfx' ? /\.(png|jpe?g|webp|gif)$/i.exec(e.source.url?.split('?')[0] ?? '')?.[1]?.toLowerCase().replace('jpeg', 'jpg') : undefined);

export function entryToResult(e: IndexEntry): MemeResult {
  const picture = directPicture(e);
  const isYoutube = !picture && (e.source.url ? /youtu\.?be/.test(e.source.url) : true);
  return {
    id: `index:${e.id}`,
    source: 'index',
    kind: e.kind,
    title: e.title,
    quote: e.quote,
    description: e.description,
    tags: e.tags,
    emotions: e.emotions,
    language: e.language,
    region: e.region,
    greenScreen: e.source.green_screen,
    hasAudio: e.kind === 'clip' || e.kind === 'sfx' ? true : undefined,
    duration: e.source.start !== undefined && e.source.end !== undefined ? e.source.end - e.source.start : undefined,
    pageUrl: e.source.url,
    ...(picture
      ? { previewUrl: e.source.url, media: [{ url: e.source.url!, format: picture, quality: 'hd' as const }] }
      : {
          media: [],
          recipe: {
            url: e.source.url,
            search: e.source.search,
            maxDuration: e.source.max_duration,
            start: e.source.start,
            end: e.source.end,
            greenScreen: e.source.green_screen,
          },
        }),
    attribution: e.origin?.name
      ? `${e.origin.name}${e.origin.year ? ` (${e.origin.year})` : ''}${isYoutube ? ' — fetched from YouTube' : ''}`
      : undefined,
    nsfw: e.nsfw,
  };
}
