import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { VERSION, paths, settings } from './config.ts';
import { fetchClip, getClip, prepareClip, previewClip } from './clips.ts';
import { findFfmpeg } from './media/bin.ts';
import { ALL_FORMATS } from './media/prep.ts';
import { installPack, librarySize, listInstalled, purgeAllBlocked, removePack, updatePacks, verifyPack } from './pack/library.ts';
import { blocklist, loadRegistry, refreshBlocklist } from './pack/remote.ts';
import { getCatalog } from './search/catalog.ts';
import { KINDS, type MemeResult, type SearchFilters } from './types.ts';
import { humanBytes, log } from './util.ts';

const INSTRUCTIONS = `grep-meme-packs serves *offline, self-hosted meme media packs*: reaction clips with audio, GIFs, transparent stickers (alpha), meme sound effects and meme image templates — including Indian/Hinglish packs. Everything is local files with a license + rights status per item.
Workflow: search_clips (2-6 words: a quote, moment or vibe — "awkward silence", "arre bhai", "dramatic zoom") → preview_clip to look → fetch_clip with dest_dir = the project's asset folder (Remotion: "public/memes") → prepare_clip to key green screens, crop 9:16, trim, loudnorm.
If the library is empty, list_packs shows installable packs; install_pack {name} (lazy:true for big packs).
Results carry license/rights: "unverified" means nobody has cleared the rights — fine for personal/parody edits; tell the user before commercial use. Credit CC-BY items. Use memes sparingly: one well-timed meme beats five.`;

function summarize(r: MemeResult, verbose = false) {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    ...(r.quote ? { quote: r.quote } : {}),
    ...(r.description ? { description: verbose ? r.description : r.description.slice(0, 180) } : {}),
    ...(r.emotions?.length ? { mood: r.emotions } : {}),
    ...(r.tags.length ? { tags: verbose ? r.tags : r.tags.slice(0, 6) } : {}),
    ...(r.language ? { language: r.language } : {}),
    ...(r.region && r.region !== 'GLOBAL' ? { region: r.region } : {}),
    ...(r.duration ? { duration_s: Math.round(r.duration * 10) / 10 } : {}),
    ...(r.width && r.height ? { size: `${r.width}x${r.height}` } : {}),
    audio: !!r.hasAudio,
    ...(r.transparent ? { transparent: true } : {}),
    ...(r.greenScreen ? { green_screen: true } : {}),
    formats: [...new Set(r.media.map((m) => m.format))],
    pack: `${r.pack}@${r.packVersion}`,
    license: r.license,
    rights: r.rights,
    ...(r.attribution ? { attribution: r.attribution } : {}),
    downloaded: r.downloaded,
    ...(r.score !== undefined ? { score: r.score } : {}),
  };
}

const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: `Error: ${(e as Error)?.message ?? String(e)}` }] });

async function emptyLibraryHint() {
  const reg = await loadRegistry().catch(() => undefined);
  const avail = reg ? [...reg.packs.values()].map((p) => ({ name: p.name, title: p.title, items: p.items, size: humanBytes(p.bytes), license: p.license, rights: p.rights, recommended: p.recommended })) : [];
  return { library_empty: true, hint: 'No packs installed. Install one with install_pack {name} (try the recommended starter pack).', available_packs: avail };
}

export function createServer(): McpServer {
  const server = new McpServer({ name: 'grep-meme-packs', version: VERSION }, { instructions: INSTRUCTIONS });
  // Every tool sees the full blocklist (remote + configured, cached), not just the bundled one: it used
  // to load only in a background timer after start, so the first calls could serve taken-down items.
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as { registerTool: unknown }).registerTool = (name: string, config: unknown, handler: (...a: unknown[]) => unknown) =>
    register(name, config, async (...a: unknown[]) => {
      await refreshBlocklist().catch((e: Error) => log(`blocklist refresh failed: ${e.message}`));
      return handler(...a);
    });

  const filters = {
    kinds: z.array(z.enum(KINDS)).optional().describe('clip (video+audio), gif, sticker (transparent), sfx (sound), image (template).'),
    length: z.enum(['short', 'medium', 'long']).optional().describe('short <5s, medium 5-15s, long 15s+.'),
    language: z.string().optional().describe('ISO 639-1, e.g. "hi" (Hindi/Hinglish), "en", "ta", "te", "ja".'),
    region: z.string().optional().describe('ISO country code, e.g. "IN". Items tagged GLOBAL always match.'),
    tags: z.array(z.string()).optional().describe('Require all of these tags.'),
    packs: z.array(z.string()).optional().describe('Only these installed packs.'),
    has_audio: z.boolean().optional(),
    transparent: z.boolean().optional().describe('Only items with an alpha channel.'),
    limit: z.number().int().min(1).max(50).default(12),
    safe: z.boolean().optional().describe('Hide NSFW (default true).'),
  };
  type F = { kinds?: SearchFilters['kinds']; length?: SearchFilters['length']; language?: string; region?: string; tags?: string[]; packs?: string[]; has_audio?: boolean; transparent?: boolean; limit: number; safe?: boolean };
  const toFilters = (a: F): SearchFilters => ({ kinds: a.kinds, length: a.length, language: a.language, region: a.region, tags: a.tags, packs: a.packs, hasAudio: a.has_audio, transparent: a.transparent, limit: a.limit, safe: a.safe ?? settings.safe });

  const searchHandler = (mode: 'hybrid' | 'semantic') => async (a: F & { query?: string; mode?: 'hybrid' | 'keyword' | 'semantic' }) => {
    try {
      const c = getCatalog();
      if (!c.size) return json(await emptyLibraryHint());
      const f = toFilters(a);
      const q = a.query?.trim();
      const { results, semantic } = q ? await c.search(q, f, a.mode ?? mode) : { results: c.browse(f), semantic: false };
      return json({
        count: results.length,
        ...(q ? { semantic_used: semantic } : { browsing: 'no query: filtered list, featured first' }),
        results: results.map((r) => summarize(r)),
        tip: results.length ? 'preview_clip {id} to look; fetch_clip {id, dest_dir} to use it.' : 'Nothing matched — try other words for the same moment, drop filters, or install more packs (list_packs).',
      });
    } catch (e) {
      return fail(e);
    }
  };

  server.registerTool(
    'search_clips',
    {
      title: 'Search meme clips',
      description:
        'Search installed meme packs for reaction clips, GIFs, transparent stickers, meme SFX and templates. Matches both keywords and meaning, so start here for quotes, names and situations. Query with a quote, moment or vibe in 2-6 words ("shocked reaction", "arre bhai", "sad violin", "dramatic zoom"). Omit query to browse by filters (kind, length, language, region, tags). Returns ids for preview_clip / fetch_clip.',
      inputSchema: { query: z.string().optional(), ...filters, mode: z.enum(['hybrid', 'keyword', 'semantic']).optional() },
      annotations: { readOnlyHint: true },
    },
    searchHandler('hybrid'),
  );

  server.registerTool(
    'semantic_search',
    {
      title: 'Semantic meme search',
      description: 'Search installed packs by meaning only (local embedding model, offline). search_clips already combines meaning with keywords; use this when it latches onto a literal word in a situation you described. Falls back to keyword search if the model is unavailable (semantic_used: false).',
      inputSchema: { query: z.string().min(1), ...filters },
      annotations: { readOnlyHint: true },
    },
    searchHandler('semantic'),
  );

  server.registerTool(
    'similar_clips',
    {
      title: 'Similar clips',
      description: 'Find items similar to a given clip id (embedding neighbours; falls back to shared tags/mood).',
      inputSchema: { id: z.string(), ...filters },
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      try {
        const { results, method } = await getCatalog().similar(a.id, toFilters(a));
        return json({ count: results.length, method, results: results.map((r) => summarize(r)) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'trending_clips',
    {
      title: 'Trending (curated) clips',
      description: 'Curated picks from installed packs (pack maintainers rank "featured" items), topped up with a random sample. Filter by kind/language/region, e.g. region "IN" for Indian memes.',
      inputSchema: filters,
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      try {
        const c = getCatalog();
        if (!c.size) return json(await emptyLibraryHint());
        const results = c.trending(toFilters(a));
        return json({ count: results.length, results: results.map((r) => summarize(r)) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'get_clip',
    {
      title: 'Get clip details',
      description: 'Full details for a clip id: every rendition (format, size, sha256), local paths, license, rights, attribution, origin.',
      inputSchema: { id: z.string().describe('pack:<pack>/<item>') },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      try {
        const c = getClip(id);
        return json({ ...summarize(c, true), media: c.media, files: c.files, origin: c.origin, aliases: c.aliases, featured: c.featured, pack_license: c.pack_license });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'preview_clip',
    {
      title: 'Preview clip',
      description: 'Look before you use: returns an image — a 4-frame contact sheet for video (transparent media over a checkerboard), the image itself, or a waveform for sounds. Pass an id, or a local path (e.g. after prepare_clip) to check framing/keying.',
      inputSchema: {
        id: z.string().optional().describe('Clip id. Pass this or path.'),
        path: z.string().optional().describe('Local file path. Used if both are given.'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ id, path }) => {
      try {
        const p = await previewClip(id, path);
        return { content: [{ type: 'image' as const, data: p.data, mimeType: p.mimeType }, { type: 'text' as const, text: p.caption }] };
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'fetch_clip',
    {
      title: 'Fetch clip into project',
      description:
        'Get a clip as a file: downloads it if the pack was installed lazily (sha256-verified), then copies it into dest_dir (e.g. Remotion "public/memes", a HyperFrames project folder). Ask for another format (mp4, webm, mov, gif, mp3, wav, png…) to convert on the way; quick edits (start/end, aspect, loudnorm) are applied too. mp4 results are H.264/AAC, so they play in default players; other formats (e.g. webm stickers with alpha) are kept unless you ask to convert. Videos with sound also come with an audio-only mp3 (audio_path; pass audio:false to skip). Returns the path plus a ready Remotion/HyperFrames snippet and license/attribution to credit.',
      inputSchema: {
        id: z.string(),
        dest_dir: z.string().optional().describe('Folder to copy into (absolute or relative to the server cwd). Omit to get the library path.'),
        filename: z.string().optional(),
        format: z.enum([...ALL_FORMATS, 'original']).optional(),
        start: z.number().min(0).optional(),
        end: z.number().positive().optional(),
        aspect: z.string().optional().describe('"9:16", "1:1", "16:9" …'),
        loudnorm: z.boolean().optional(),
        mute: z.boolean().optional(),
        audio: z.boolean().optional().describe('Also write an mp3 of the audio next to a video result (default true).'),
      },
    },
    async (a) => {
      try {
        const r = await fetchClip({ id: a.id, destDir: a.dest_dir, filename: a.filename, format: a.format, audio: a.audio, prep: { start: a.start, end: a.end, aspect: a.aspect, loudnorm: a.loudnorm, mute: a.mute } });
        return json(r);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'prepare_clip',
    {
      title: 'Prepare clip for editing',
      description:
        'ffmpeg pipeline for an edit-ready asset (never modifies the pack library): chroma-key green/blue screens to transparency (chroma_key:"auto"), remove black bars, crop/fit to 9:16 / 1:1 / 16:9, trim, speed, fades, loudness-normalise to -16 LUFS, volume, mute, convert. Transparent output → webm (VP9 alpha, browsers/Remotion) or mov (ProRes 4444, Premiere/Final Cut/DaVinci). Input: a clip id or a local file path.',
      inputSchema: {
        id: z.string().optional().describe('Clip id. Pass this or input; id is used if both are given.'),
        input: z.string().optional().describe('Local file path (e.g. from fetch_clip).'),
        output: z.string().optional().describe('Output path (e.g. public/memes/x.webm). Default: a cache/sibling path.'),
        format: z.enum(ALL_FORMATS).optional(),
        start: z.number().min(0).optional(),
        end: z.number().positive().optional(),
        chroma_key: z.string().optional().describe('"auto", "green", "blue" or "#RRGGBB".'),
        similarity: z.number().min(0.01).max(1).optional().describe('Key tolerance (default 0.13). Raise if green fringes remain.'),
        blend: z.number().min(0).max(1).optional().describe('Edge softness (default 0.06).'),
        auto_crop: z.boolean().optional().describe('Remove letterbox/black bars.'),
        aspect: z.string().optional().describe('"9:16", "16:9", "1:1", "4:5" or "W:H".'),
        fit: z.enum(['cover', 'contain']).optional().describe('cover = fill & crop (default), contain = letterbox (transparent padding when keyed).'),
        width: z.number().int().positive().max(8192).optional(),
        height: z.number().int().positive().max(8192).optional(),
        fps: z.number().positive().max(240).optional(),
        speed: z.number().min(0.25).max(4).optional(),
        loudnorm: z.boolean().optional().describe('Normalise to -16 LUFS so the meme sits well in a mix.'),
        volume_db: z.number().min(-40).max(20).optional().describe('Gain in dB, e.g. -6. Applied before loudnorm, which mostly cancels it, so use one or the other.'),
        mute: z.boolean().optional(),
        fade_in: z.number().min(0).max(5).optional().describe('Seconds, video and audio.'),
        fade_out: z.number().min(0).max(5).optional().describe('Seconds, video and audio.'),
      },
    },
    async (a) => {
      try {
        const r = await prepareClip({
          id: a.id, input: a.input, output: a.output, format: a.format, start: a.start, end: a.end, chromaKey: a.chroma_key, similarity: a.similarity, blend: a.blend,
          autoCrop: a.auto_crop, aspect: a.aspect, fit: a.fit, width: a.width, height: a.height, fps: a.fps, speed: a.speed, loudnorm: a.loudnorm, volume: a.volume_db,
          mute: a.mute, fadeIn: a.fade_in, fadeOut: a.fade_out,
        });
        return json({ path: r.path, format: r.format, ...(r.keyColor ? { key_color: r.keyColor } : {}), duration: r.info.duration, size: `${r.info.width}x${r.info.height}`, has_alpha: r.info.hasAlpha, has_audio: r.info.hasAudio, bytes: r.info.sizeBytes, notes: r.notes });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'list_packs',
    {
      title: 'List packs',
      description: 'Installed packs (version, items, size, license, rights, lazy/full) and packs available from the registry (with update availability). Also reports ffmpeg status and the library location.',
      inputSchema: { refresh: z.boolean().optional().describe('Re-fetch the registry now.') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ refresh }) => {
      try {
        const reg = await loadRegistry(!!refresh);
        const installed = listInstalled().map((p) => {
          const s = librarySize(p);
          const r = reg.packs.get(p.name);
          return {
            name: p.name, version: p.pack.version, title: p.pack.title, items: p.pack.items.length, mode: p.meta.mode,
            on_disk: `${s.files} files, ${humanBytes(s.bytes)}`, license: p.pack.license, rights: p.pack.rights,
            ...(r && r.version !== p.pack.version ? { update_available: r.version } : {}),
          };
        });
        const have = new Set(installed.map((i) => i.name));
        const available = [...reg.packs.values()].filter((p) => !have.has(p.name)).map((p) => ({
          name: p.name, version: p.version, title: p.title, description: p.description, items: p.items, size: humanBytes(p.bytes), kinds: p.kinds,
          languages: p.languages, license: p.license, rights: p.rights, recommended: p.recommended, hosts: p.sources.map((s) => s.type),
        }));
        const ff = findFfmpeg();
        return json({
          installed, available, library: paths.library, registries: reg.loaded, ...(reg.errors.length ? { registry_errors: reg.errors } : {}),
          blocklist_entries: blocklist().size, min_rights: settings.minRights, ffmpeg: ff.ffmpeg ?? 'MISSING — needed for preview/prepare (brew install ffmpeg)',
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'install_pack',
    {
      title: 'Install pack',
      description:
        'Install or update a pack into the local library (~/.grep-meme/packs). Accepts a registry name ("starter"), "hf:org/repo[@rev]", "gh:owner/repo#tag", a URL to a pack folder or .tar.gz, or a local folder/archive path. Every file is sha256-verified; blocklisted items are skipped. lazy:true fetches only metadata + thumbnails now and each clip on first use.',
      inputSchema: {
        name: z.string().describe('Registry name, hf:org/repo, gh:owner/repo#tag, URL or local path.'),
        lazy: z.boolean().optional(),
        items: z.array(z.string()).optional().describe('Only download these item ids now (rest lazy).'),
        force: z.boolean().optional(),
      },
      annotations: { openWorldHint: true },
    },
    async (a) => {
      try {
        return json(await installPack(a.name, { lazy: a.lazy, items: a.items, force: a.force }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'update_packs',
    {
      title: 'Update / verify packs',
      description: 'Update installed packs to the registry\'s latest versions (only changed files are downloaded), refresh the takedown blocklist (purging removed items), and optionally re-verify every file hash (verify:true, repair:true to re-fetch bad files).',
      inputSchema: { names: z.array(z.string()).optional(), verify: z.boolean().optional(), repair: z.boolean().optional(), dry_run: z.boolean().optional() },
      annotations: { openWorldHint: true },
    },
    async (a) => {
      try {
        await refreshBlocklist(true);
        const purged = await purgeAllBlocked();
        const updates = await updatePacks(a.names, a.dry_run);
        const verified = a.verify || a.repair ? await Promise.all(listInstalled().filter((p) => !a.names?.length || a.names.includes(p.name)).map((p) => verifyPack(p.name, { repair: a.repair }))) : undefined;
        return json({ updates, purged_blocked_items: purged, ...(verified ? { verified } : {}) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'remove_pack',
    {
      title: 'Remove pack',
      description: 'Delete an installed pack and its files from the local library. Files already copied into projects are not touched.',
      inputSchema: { name: z.string() },
      annotations: { destructiveHint: true },
    },
    async ({ name }) => {
      try {
        return json(await removePack(name));
      } catch (e) {
        return fail(e);
      }
    },
  );

  return server;
}

export async function startServer(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
  log(`MCP server v${VERSION} ready (${listInstalled().length} packs, ${getCatalog().size} items, library ${paths.library})`);
  // Background: honour takedowns, then warm the embedding model.
  setTimeout(() => {
    void purgeAllBlocked().catch((e) => log(`blocklist refresh failed: ${(e as Error).message}`));
    if (settings.semantic && settings.warm && getCatalog().size) void getCatalog().semantic.build();
  }, 100).unref();
}
