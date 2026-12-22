import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { VERSION, paths, settings } from './config.ts';
import { addEntry } from './contrib/index.ts';
import { getMeme, searchMemes, sourceStatus, trendingMemes } from './engine.ts';
import { findFfmpeg, findYtdlp } from './media/bin.ts';
import { fetchMeme } from './media/fetch.ts';
import { ALL_FORMATS, prepareMeme } from './media/prep.ts';
import { previewLocal, previewMeme } from './media/preview.ts';
import { getLocalSearch } from './search/local.ts';
import { KINDS, SOURCES, type MemeResult } from './types.ts';
import { log } from './util.ts';

const INSTRUCTIONS = `grep-meme finds memes for video edits: reaction clips with audio, GIFs, transparent stickers, meme sound effects and image templates — including a curated Indian meme index (Hindi films/TV, Hinglish), plus global and anime memes.
Workflow: search_memes (short 2-6 word query: a quote, a moment or a vibe like "awkward silence", "kuch toh gadbad hai", "bruh") → fetch_meme with dest_dir set to the project's asset folder (e.g. Remotion "public/memes") → preview_meme {path} on the downloaded file to check it is the right clip → prepare_meme to key out green screens, crop to 9:16, normalise loudness, trim.
Prefer index results (they include the quote, mood and usage notes). They describe the intended meme; unless the entry pins a URL, the video is picked by a YouTube search at fetch time and can be the wrong one. Respect attribution fields. Use memes sparingly — one well-timed meme beats five random ones.`;

function summarize(r: MemeResult, verbose = false) {
  const formats = [...new Set(r.media.map((m) => m.format))];
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    source: r.source,
    ...(r.confidence === 'low' ? { match: 'loose' } : {}),
    ...(r.quote ? { quote: r.quote } : {}),
    ...(r.description ? { description: verbose ? r.description : r.description.slice(0, 180) } : {}),
    ...(r.emotions?.length ? { mood: r.emotions } : {}),
    ...(r.tags.length ? { tags: verbose ? r.tags : r.tags.slice(0, 6) } : {}),
    ...(r.language ? { language: r.language } : {}),
    ...(r.region && r.region !== 'GLOBAL' ? { region: r.region } : {}),
    ...(r.duration ? { duration_s: Math.round(r.duration * 10) / 10 } : {}),
    ...(r.width && r.height ? { size: `${r.width}x${r.height}` } : {}),
    ...(r.hasAudio !== undefined ? { audio: r.hasAudio } : {}),
    ...(r.transparent ? { transparent: true } : {}),
    ...(r.greenScreen ? { green_screen: true } : {}),
    ...(formats.length ? { formats } : r.recipe ? { formats: ['via yt-dlp'] } : {}),
    ...(r.previewUrl ? { preview_url: r.previewUrl } : {}),
    ...(r.pageUrl ? { page_url: r.pageUrl } : {}),
    ...(r.attribution ? { attribution: r.attribution } : {}),
    ...(r.license ? { license: r.license } : {}),
    ...(verbose ? { media: r.media, recipe: r.recipe } : {}),
  };
}

const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: `Error: ${(e as Error)?.message ?? String(e)}` }] });

export function createServer(): McpServer {
  const server = new McpServer({ name: 'grep-meme', version: VERSION }, { instructions: INSTRUCTIONS });

  const kindsSchema = z.array(z.enum(KINDS)).optional().describe('Filter by kind: clip (video+audio), gif, sticker (transparent), sfx (sound), image (template).');
  const filters = {
    kinds: kindsSchema,
    language: z.string().optional().describe('ISO 639-1 language of the meme, e.g. "hi" for Hindi/Hinglish, "en", "ta", "te".'),
    region: z.string().optional().describe('ISO country code, e.g. "IN", "US". Drops index entries tagged with another country (GLOBAL ones always match) and sets the locale for live sources. If omitted, KLIPY uses GREP_MEME_REGION (default India), so pass it for other audiences, or "GLOBAL" for no country.'),
    sources: z.array(z.enum(SOURCES)).optional().describe('Restrict to specific sources (see list_sources).'),
    limit: z.number().int().min(1).max(50).default(12),
    safe: z.boolean().optional().describe('Filter NSFW content (default true).'),
  };

  server.registerTool(
    'search_memes',
    {
      title: 'Search memes',
      description:
        'Search reaction clips, GIFs, stickers, meme sounds and meme templates across the curated community index (semantic + keyword) and live sources (KLIPY, YouTube, Myinstants, Freesound, Imgflip, GIPHY/Tenor if configured). Query with a quote, a moment or a vibe in 2-6 words ("shocked reaction", "ye kya ho raha hai", "sad violin", "suspicious detective"). Returns ids for fetch_meme / preview_meme. Index results marked match:"loose" are weak guesses.',
      inputSchema: {
        query: z.string().min(1).describe('A quote, moment, character or vibe. Hinglish is fine.'),
        ...filters,
        mode: z.enum(['hybrid', 'keyword', 'semantic']).optional().describe('Index search mode (default hybrid).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (a) => {
      try {
        const out = await searchMemes({ ...a, safe: a.safe ?? settings.safe, mode: a.mode });
        return json({
          count: out.results.length,
          searched: out.searched,
          ...(out.errors.length ? { source_errors: out.errors } : {}),
          results: out.results.map((r) => summarize(r)),
          tip: out.results.length ? 'fetch_meme {id, dest_dir} to download, then preview_meme {path} to check it is the right clip.' : 'Nothing found — try a shorter query, other words for the same moment, or drop filters.',
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'trending_memes',
    {
      title: 'Trending memes',
      description: 'Currently trending GIFs/stickers/clips/sounds/templates from live sources (region-aware: Myinstants India, KLIPY locale), plus a random sample from the curated index. Without region it uses GREP_MEME_REGION (default India).',
      inputSchema: filters,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (a) => {
      try {
        const out = await trendingMemes({ ...a, region: a.region ?? settings.region, safe: a.safe ?? settings.safe });
        return json({ count: out.results.length, searched: out.searched, ...(out.errors.length ? { source_errors: out.errors } : {}), results: out.results.map((r) => summarize(r)) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'get_meme',
    {
      title: 'Get meme details',
      description: 'Full details for a meme id: all renditions/URLs, recipe, tags, attribution.',
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const m = getMeme(id);
      return m ? json(summarize(m, true)) : fail(new Error(`Unknown id "${id}". Ids are remembered after search_memes/trending_memes.`));
    },
  );

  server.registerTool(
    'preview_meme',
    {
      title: 'Preview meme',
      description: 'Look at a meme. Pass path (a local file from fetch_meme or prepare_meme) for a 4-frame contact sheet that shows the content and framing; the caption says whether it is transparent. Pass id to look before downloading: items with a direct mp4 also get a contact sheet, but index and YouTube items only show the video thumbnail, which cannot confirm the moment, watermarks or aspect ratio. Sounds have no preview; go by title and duration.',
      inputSchema: {
        id: z.string().optional().describe('Meme id from search. Pass this or path.'),
        path: z.string().optional().describe('Local file path. Used if both are given.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ id, path }) => {
      try {
        if (!id && !path) throw new Error('Pass id or path.');
        const p = path ? await previewLocal(path) : await previewMeme(id!);
        return { content: [{ type: 'image' as const, data: p.data, mimeType: p.mimeType }, { type: 'text' as const, text: p.caption }] };
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'fetch_meme',
    {
      title: 'Download meme',
      description:
        'Download a meme to disk (cached in ~/.grep-meme). Index/YouTube items are fetched with yt-dlp and trimmed precisely; API items are downloaded directly. Defaults: clip/gif → H.264/AAC mp4 that plays in any player (other codecs are re-encoded), plus an audio-only mp3 next to it (audioPath); sticker → webm with alpha, sfx → mp3, image → original. Set dest_dir to the project asset folder (e.g. "public/memes" for Remotion) to copy it there. Returns path, duration, size, audio/alpha flags and attribution.',
      inputSchema: {
        id: z.string().optional().describe('Meme id from search_memes / trending_memes.'),
        url: z.string().optional().describe('Alternatively any URL: direct media file, or a page yt-dlp supports (YouTube/Shorts, Instagram reel, X, Reddit, TikTok…).'),
        format: z.enum([...ALL_FORMATS, 'original']).optional(),
        start: z.number().min(0).optional().describe('Trim start in seconds (source timeline).'),
        end: z.number().positive().optional().describe('Trim end in seconds.'),
        dest_dir: z.string().optional().describe('Absolute path or path relative to the server cwd to copy the file into.'),
        filename: z.string().optional().describe('Filename for the copy (extension added if missing).'),
        max_height: z.number().int().optional().describe('Max video height for yt-dlp downloads (default 1080).'),
        audio: z.boolean().optional().describe('Also save an mp3 of the audio next to a video result (default true).'),
      },
      annotations: { openWorldHint: true },
    },
    async (a) => {
      try {
        const r = await fetchMeme({ id: a.id, url: a.url, format: a.format, start: a.start, end: a.end, destDir: a.dest_dir, filename: a.filename, maxHeight: a.max_height, audio: a.audio });
        return json(r);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'prepare_meme',
    {
      title: 'Prepare meme for editing',
      description:
        'Process a local meme file with ffmpeg into an edit-ready asset: chroma-key green/blue screens to transparency (chroma_key:"auto"), remove black bars, crop/fit to 9:16 / 1:1 / 16:9, trim, change speed, fade, normalise loudness (-16 LUFS), adjust volume, mute, convert format. Transparent output → webm (VP9 alpha, for browsers/Remotion) or mov (ProRes 4444, for Premiere/Final Cut/DaVinci). Never modifies the input.',
      inputSchema: {
        input: z.string().describe('Path to a local file (e.g. the path returned by fetch_meme).'),
        output: z.string().optional().describe('Output path. Default: next to the input with a suffix, or in the grep-meme cache if the input is a cached file.'),
        format: z.enum(ALL_FORMATS).optional(),
        start: z.number().min(0).optional(),
        end: z.number().positive().optional(),
        chroma_key: z.string().optional().describe('"auto" (detect green/blue screen), "green", "blue" or "#RRGGBB".'),
        similarity: z.number().min(0.01).max(1).optional().describe('Key tolerance (default 0.13). Raise if green fringes remain.'),
        blend: z.number().min(0).max(1).optional().describe('Edge softness (default 0.06).'),
        auto_crop: z.boolean().optional().describe('Remove letterbox/black bars.'),
        aspect: z.string().optional().describe('"9:16", "16:9", "1:1", "4:5" or "W:H".'),
        fit: z.enum(['cover', 'contain']).optional().describe('cover = fill & crop (default), contain = letterbox (transparent padding when keyed).'),
        width: z.number().int().optional(),
        height: z.number().int().optional(),
        fps: z.number().optional(),
        speed: z.number().min(0.25).max(4).optional(),
        loudnorm: z.boolean().optional().describe('Normalise to -16 LUFS so the meme sits well in a mix.'),
        volume_db: z.number().min(-40).max(20).optional().describe('Gain in dB, e.g. -6. Applied before loudnorm, which mostly cancels it, so use one or the other.'),
        mute: z.boolean().optional(),
        fade_in: z.number().min(0).max(5).optional(),
        fade_out: z.number().min(0).max(5).optional(),
      },
    },
    async (a) => {
      try {
        const r = await prepareMeme({
          input: a.input,
          output: a.output,
          format: a.format,
          start: a.start,
          end: a.end,
          chromaKey: a.chroma_key,
          similarity: a.similarity,
          blend: a.blend,
          autoCrop: a.auto_crop,
          aspect: a.aspect,
          fit: a.fit,
          width: a.width,
          height: a.height,
          fps: a.fps,
          speed: a.speed,
          loudnorm: a.loudnorm,
          volume: a.volume_db,
          mute: a.mute,
          fadeIn: a.fade_in,
          fadeOut: a.fade_out,
        });
        return json({ path: r.path, format: r.format, ...(r.keyColor ? { key_color: r.keyColor } : {}), duration: r.info.duration, size: `${r.info.width}x${r.info.height}`, has_alpha: r.info.hasAlpha, has_audio: r.info.hasAudio, bytes: r.info.sizeBytes, notes: r.notes });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'list_sources',
    {
      title: 'List sources / doctor',
      description: 'Show which meme sources are enabled (and how to enable the rest with free API keys), index size, and whether yt-dlp/ffmpeg are available.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ff = findFfmpeg();
      let ytdlp: string;
      try {
        ytdlp = await findYtdlp(false);
      } catch {
        ytdlp = 'not installed (auto-downloads on first clip fetch)';
      }
      return json({
        sources: sourceStatus(),
        binaries: { ffmpeg: ff.ffmpeg ?? 'MISSING — needed for fetch/prepare', ffprobe: ff.ffprobe ?? 'MISSING', ytdlp },
        index_entries: getLocalSearch().size,
        semantic_search: settings.semantic,
        home: paths.home,
        personal_index: paths.userIndex,
      });
    },
  );

  server.registerTool(
    'add_meme_to_index',
    {
      title: 'Add meme to index',
      description:
        'Save a meme recipe to the community index format (YAML). Default: your personal index (instantly searchable). With repo_dir pointing at a grep-meme git clone it writes into index/ for a pull request. Provide a YouTube search query (preferred, self-healing) and/or a pinned URL with start/end seconds. verify:true reports which video the source resolves to; ok:true means something was found, not that it is the right meme, so check the title in detail. Existing ids are not overwritten.',
      inputSchema: {
        title: z.string(),
        kind: z.enum(KINDS),
        description: z.string().describe('What happens + when an editor would use it (powers semantic search).'),
        quote: z.string().optional(),
        tags: z.array(z.string()).min(1),
        emotions: z.array(z.string()).optional(),
        aliases: z.array(z.string()).optional(),
        language: z.string().optional(),
        region: z.string().optional().describe('ISO country code (IN, US…) or GLOBAL.'),
        origin: z.object({ type: z.enum(['film', 'tv', 'web-series', 'viral', 'news', 'game', 'anime', 'music', 'ad', 'stream', 'other']), name: z.string().optional(), year: z.number().int().optional() }).optional(),
        search: z.string().optional().describe('YouTube search query that finds a short upload of this meme.'),
        url: z.string().optional(),
        start: z.number().optional(),
        end: z.number().optional(),
        max_duration: z.number().optional(),
        green_screen: z.boolean().optional(),
        nsfw: z.boolean().optional().describe('Mark as NSFW, which hides it from search unless safe is false.'),
        id: z.string().optional(),
        repo_dir: z.string().optional(),
        verify: z.boolean().optional(),
        added_by: z.string().optional(),
      },
    },
    async (a) => {
      try {
        const r = await addEntry(
          {
            id: a.id,
            title: a.title,
            kind: a.kind,
            description: a.description,
            quote: a.quote,
            tags: a.tags,
            emotions: a.emotions,
            aliases: a.aliases,
            language: a.language,
            region: a.region,
            origin: a.origin,
            source: { search: a.search, url: a.url, start: a.start, end: a.end, max_duration: a.max_duration, green_screen: a.green_screen ?? false },
            added_by: a.added_by,
            nsfw: a.nsfw,
          },
          { repoDir: a.repo_dir, verify: a.verify },
        );
        getLocalSearch(true);
        return json(r);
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
  log(`MCP server v${VERSION} ready (${getLocalSearch().size} index entries)`);
  if (settings.semantic && settings.warm) {
    // Download/load the embedding model and embed the index in the background.
    setTimeout(() => void getLocalSearch().semantic.build(), 100).unref();
  }
}
