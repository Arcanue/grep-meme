import { z } from 'zod';
import { RIGHTS } from '../config.ts';
import { KINDS } from '../types.ts';

/** Current pack.json / registry.json format version. Bump on breaking changes. */
export const FORMAT = 1;

const ID = z.string().regex(/^[a-z0-9][a-z0-9-]{1,79}$/, 'must be lowercase kebab-case (a-z, 0-9, -), 2-80 chars');
const SHA = z.string().regex(/^[a-f0-9]{64}$/, 'sha256 hex digest');
const REL = z
  .string()
  .min(1)
  .refine((p) => !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((s) => s === '..' || s === '' || s === '.'), {
    message: 'must be a relative POSIX path inside the pack (no "..", no leading "/")',
  });
const LANG = z.string().regex(/^[a-z]{2,3}$/, 'ISO 639 code like hi, en, ta');
const REGION = z.string().regex(/^[A-Z]{2}$|^GLOBAL$/, 'ISO 3166 alpha-2 like IN, US or GLOBAL');
const VERSION = z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, 'semver like 1.0.0');
/** SPDX id (CC0-1.0, CC-BY-4.0 …) or LicenseRef-<x> / "unknown". */
const LICENSE = z.string().min(2).max(80);

export const FileSchema = z
  .object({
    path: REL,
    format: z.string().regex(/^[a-z0-9]{2,5}$/),
    bytes: z.number().int().nonnegative(),
    sha256: SHA,
    /** main = the item itself; alt = another rendition (e.g. webm alpha + mov ProRes); audio = separate track. */
    role: z.enum(['main', 'alt', 'audio']).default('main'),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    has_alpha: z.boolean().optional(),
  })
  .strict();
export type PackFile = z.infer<typeof FileSchema>;

export const OriginSchema = z
  .object({
    type: z.enum(['original', 'creator', 'film', 'tv', 'web-series', 'viral', 'news', 'game', 'anime', 'music', 'ad', 'stream', 'stock', 'other']),
    name: z.string().max(160).optional(),
    year: z.number().int().min(1800).max(2100).optional(),
    creator: z.string().max(160).optional(),
    url: z.url().optional(),
  })
  .strict();

export const ItemSchema = z
  .object({
    id: ID,
    title: z.string().min(2).max(140),
    kind: z.enum(KINDS),
    quote: z.string().max(300).optional(),
    description: z.string().min(10).max(800).describe('What happens + when an editor would use it. Powers semantic search.'),
    tags: z.array(z.string().min(1).max(40)).min(1).max(30),
    emotions: z.array(z.string().min(1).max(30)).max(12).default([]),
    aliases: z.array(z.string().max(140)).max(12).default([]),
    language: LANG.optional(),
    region: REGION.default('GLOBAL'),
    duration: z.number().nonnegative().optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    fps: z.number().positive().optional(),
    has_audio: z.boolean().default(false),
    has_alpha: z.boolean().default(false),
    green_screen: z.boolean().default(false),
    files: z.array(FileSchema).min(1),
    thumb: z.object({ path: REL, sha256: SHA, bytes: z.number().int().nonnegative() }).strict().optional(),
    /** Overrides the pack license / rights / attribution for this item. */
    license: LICENSE.optional(),
    rights: z.enum(RIGHTS).optional(),
    attribution: z.string().max(400).optional(),
    origin: OriginSchema.optional(),
    /** Curated "trending" rank inside the pack (1 = top). Absent = not featured. */
    featured: z.number().int().positive().optional(),
    nsfw: z.boolean().default(false),
    added: z.string().optional(),
  })
  .strict();
export type PackItem = z.infer<typeof ItemSchema>;

export const PackSchema = z
  .object({
    $schema: z.string().optional(),
    format: z.literal(FORMAT),
    name: ID,
    version: VERSION,
    title: z.string().min(2).max(120),
    description: z.string().min(10).max(1000),
    license: LICENSE,
    /** Default: unverified (community upload whose rights nobody has checked). */
    rights: z.enum(RIGHTS).default('unverified'),
    attribution: z.string().max(600).optional(),
    authors: z.array(z.object({ name: z.string().max(120), url: z.url().optional() }).strict()).default([]),
    homepage: z.url().optional(),
    languages: z.array(LANG).default([]),
    regions: z.array(REGION).default([]),
    nsfw: z.boolean().default(false),
    created: z.string().optional(),
    items: z.array(ItemSchema).min(1),
  })
  .strict()
  .superRefine((p, ctx) => {
    const seen = new Set<string>();
    const files = new Set<string>();
    p.items.forEach((it, i) => {
      if (seen.has(it.id)) ctx.addIssue({ code: 'custom', path: ['items', i, 'id'], message: `duplicate item id "${it.id}"` });
      seen.add(it.id);
      for (const f of [...it.files.map((x) => x.path), ...(it.thumb ? [it.thumb.path] : [])]) {
        if (f === 'pack.json') ctx.addIssue({ code: 'custom', path: ['items', i], message: 'pack.json is reserved' });
        if (files.has(f)) ctx.addIssue({ code: 'custom', path: ['items', i], message: `file "${f}" is used twice` });
        files.add(f);
      }
      if (!it.files.some((f) => f.role === 'main')) ctx.addIssue({ code: 'custom', path: ['items', i, 'files'], message: 'needs a file with role "main"' });
    });
  });
export type Pack = z.infer<typeof PackSchema>;
export type PackInput = z.input<typeof PackSchema>;

/** Where a pack's files can be fetched from. Tried in order; any one may disappear (takedown, outage). */
export const SourceSchema = z.discriminatedUnion('type', [
  /** Hugging Face dataset repo: {endpoint}/datasets/{repo}/resolve/{revision}/{path}/{file} */
  z.object({ type: z.literal('hf'), repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/), revision: z.string().default('main'), path: z.string().default('') }).strict(),
  /** GitHub release; asset names are file paths with "/" replaced by "__". */
  z.object({ type: z.literal('github-release'), repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/), tag: z.string() }).strict(),
  /** Any static host / mirror serving the pack folder as-is. */
  z.object({ type: z.literal('http'), base: z.url() }).strict(),
  /** A single .tar.gz / .tgz / .tar of the pack folder (full install only, no lazy fetch). */
  z.object({ type: z.literal('archive'), url: z.url(), sha256: SHA.optional(), bytes: z.number().int().optional() }).strict(),
  /** Local folder (offline mirrors, USB sticks, tests). */
  z.object({ type: z.literal('dir'), path: z.string() }).strict(),
]);
export type PackSource = z.infer<typeof SourceSchema>;

export const RegistryPackSchema = z
  .object({
    name: ID,
    version: VERSION,
    title: z.string(),
    description: z.string(),
    license: LICENSE,
    rights: z.enum(RIGHTS).default('unverified'),
    kinds: z.array(z.enum(KINDS)).default([]),
    languages: z.array(LANG).default([]),
    regions: z.array(REGION).default([]),
    items: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    /** sha256 of the exact pack.json bytes: anchors the whole chain of per-file hashes. */
    pack_sha256: SHA,
    sources: z.array(SourceSchema).min(1),
    homepage: z.url().optional(),
    nsfw: z.boolean().default(false),
    /** Starter / recommended packs are suggested when the library is empty. */
    recommended: z.boolean().default(false),
  })
  .strict();
export type RegistryPack = z.infer<typeof RegistryPackSchema>;

export const RegistrySchema = z
  .object({
    $schema: z.string().optional(),
    format: z.literal(FORMAT),
    updated: z.string().optional(),
    packs: z.array(RegistryPackSchema),
  })
  .strict();
export type Registry = z.infer<typeof RegistrySchema>;

export const BlockEntrySchema = z
  .object({
    /** Block a whole pack (all versions), one item of a pack, or any file with this hash anywhere. */
    pack: ID.optional(),
    item: ID.optional(),
    sha256: SHA.optional(),
    reason: z.string().max(200),
    /** Link to the takedown issue / notice. */
    ref: z.string().max(300).optional(),
    date: z.string().optional(),
  })
  .strict()
  .refine((b) => b.pack || b.sha256, { message: 'block entry needs pack (optionally + item) or sha256' });
export type BlockEntry = z.infer<typeof BlockEntrySchema>;

export const BlocklistSchema = z
  .object({
    $schema: z.string().optional(),
    format: z.literal(FORMAT),
    updated: z.string().optional(),
    entries: z.array(BlockEntrySchema),
  })
  .strict();
export type Blocklist = z.infer<typeof BlocklistSchema>;

export function formatIssues(err: z.ZodError): string[] {
  return err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
}
