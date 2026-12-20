import { z } from 'zod';
import { KINDS } from '../types.ts';

/**
 * One community-index entry = one YAML file in `index/<kind-dir>/<id>.yaml`.
 * The index stores *recipes* (search query / pinned URL + timestamps), never media files.
 */
export const IndexEntrySchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{1,79}$/, 'id must be lowercase kebab-case (a-z, 0-9, -), 2-80 chars'),
    title: z.string().min(2).max(120),
    kind: z.enum(KINDS),
    quote: z.string().max(300).optional(),
    description: z.string().min(10).max(600).describe('What happens + when to use it. Powers semantic search.'),
    tags: z.array(z.string().min(1).max(40)).min(1).max(25),
    emotions: z.array(z.string().min(1).max(30)).max(10).default([]),
    aliases: z.array(z.string().max(120)).max(10).default([]),
    language: z.string().regex(/^[a-z]{2,3}$/, 'ISO 639 code like hi, en, ta').optional(),
    region: z.string().regex(/^[A-Z]{2}$|^GLOBAL$/, 'ISO 3166 alpha-2 like IN, US or GLOBAL').default('GLOBAL'),
    origin: z
      .object({
        type: z.enum(['film', 'tv', 'web-series', 'viral', 'news', 'game', 'anime', 'music', 'ad', 'stream', 'other']),
        name: z.string().max(120).optional(),
        year: z.number().int().min(1900).max(2100).optional(),
      })
      .optional(),
    source: z
      .object({
        url: z.url().optional(),
        search: z.string().min(3).max(200).optional(),
        max_duration: z.number().positive().max(600).optional(),
        start: z.number().min(0).optional(),
        end: z.number().positive().optional(),
        green_screen: z.boolean().default(false),
      })
      .refine((s) => s.url || s.search, { message: 'source needs a url or a search query' })
      .refine((s) => s.start === undefined || s.end === undefined || s.end > s.start, {
        message: 'source.end must be greater than source.start',
      }),
    nsfw: z.boolean().default(false),
    added_by: z.string().max(80).optional(),
    added_at: z.string().optional(),
  })
  .strict();

export type IndexEntry = z.infer<typeof IndexEntrySchema>;
export type IndexEntryInput = z.input<typeof IndexEntrySchema>;

export const KIND_DIRS: Record<IndexEntry['kind'], string> = {
  clip: 'clips',
  gif: 'gifs',
  sticker: 'stickers',
  sfx: 'sfx',
  image: 'images',
};
