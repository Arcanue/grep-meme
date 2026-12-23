import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { VERSION, paths, settings } from './config.ts';
import { addEntry } from './contrib/index.ts';
import { getMeme, searchMemes, sourceStatus, trendingMemes } from './engine.ts';
import { findFfmpeg, findYtdlp } from './media/bin.ts';
import { fetchMeme } from './media/fetch.ts';
import { findMoment } from './media/moment.ts';
import { ALL_FORMATS, prepareMeme } from './media/prep.ts';
import { previewLocal, previewMeme } from './media/preview.ts';
import { getIndex } from './index/load.ts';
import { getLocalSearch } from './search/local.ts';
import { castBeats, describeCast } from './edit/cast.ts';
import { describePlacement, placeMemes } from './edit/deliver.ts';
import { EXPORTS } from './edit/export.ts';
import { describePicks, pickMemes } from './edit/pick.ts';
import { withPlanLock } from './edit/plan.ts';
import { describeVideo, readVideo } from './edit/read.ts';
import { PLACES, POSITIONS, ROLES, STYLES } from './edit/types.ts';
import { KINDS, SOURCES, type MemeResult } from './types.ts';
import { log } from './util.ts';

const INSTRUCTIONS = `grep-meme puts memes into videos: reaction clips with sound, stickers, GIFs, meme sounds and punch-ins, from any country or language.

Adding memes to a video, whether it is finished or you are still making it: work from the video, not from a search box. One folder (dir) holds the plan and the clips; every tool below reads and updates it.
1. read_video {dir, ...what exists so far}: a script, a voice-over, the scene times of a film made in code, or a render. Returns numbered lines with times. Call it again as the film takes shape; beats stay with their lines.
2. You write the jokes: choose the few lines that deserve a reaction, and why it's funny.
3. cast_memes {dir, beats}: all beats in one call. Returns candidates for each, with a picture.
4. pick_memes {dir, picks}: downloads, trims, sizes and level-matches them, and shows the real frames. Confirm the right ones and reject the wrong ones.
5. place_memes {dir, export, render}: exact timing, volume and position, a check for mistakes, code for the editor in use, and before/during/after frames.
6. Before the final render, show the user the draft with a line per meme and ask once: keep all, change some, or remove some? Skip this if they asked for no questions.
A quick voice-over covered in pictures (news, explainers) wants style narrated in step 1: memes are silent and never stop the voice.
Timing, loudness, spacing and safe areas are computed. Spend your effort on which moments are funny.

Finding a single meme with no video plan: search_memes, then fetch_meme {id, dest_dir}, then preview_meme {path} to check it, then prepare_meme if it needs keying, cropping, trimming or a watermark removed. find_moment {path} gives the usable start and end of a long template.

Match memes to the audience of the video, not to a default culture. Index entries describe a meme, but unless a video is pinned or confirmed it comes from a YouTube search and can be the wrong one, so always look. Pass on the credits. Fewer, better-timed memes are funnier.`;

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
    ...(r.rights ? { rights: r.rights } : {}),
    ...(verbose ? { media: r.media, recipe: r.recipe } : {}),
  };
}

const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: `Error: ${(e as Error)?.message ?? String(e)}` }] });

/** Text plus an optional picture. */
const show = (text: string, image?: Buffer) => ({
  content: [...(image ? [{ type: 'image' as const, data: image.toString('base64'), mimeType: 'image/jpeg' }] : []), { type: 'text' as const, text }],
});

export function createServer(): McpServer {
  const server = new McpServer({ name: 'grep-meme', version: VERSION }, { instructions: INSTRUCTIONS });
  registerEditTools(server);

  const kindsSchema = z.array(z.enum(KINDS)).optional().describe('Filter by kind: clip (video+audio), gif, sticker (transparent), sfx (sound), image (template).');
  const filters = {
    kinds: kindsSchema,
    language: z.string().optional().describe('ISO 639-1 language of the meme, e.g. "hi" for Hindi/Hinglish, "en", "ta", "te".'),
    region: z.string().optional().describe('ISO country code, e.g. "IN", "US". Drops index entries tagged with another country (GLOBAL ones always match) and sets the locale for live sources. Omit it unless the video targets one country.'),
    sources: z.array(z.enum(SOURCES)).optional().describe('Restrict to specific sources (see list_sources).'),
    limit: z.number().int().min(1).max(50).default(12),
    safe: z.boolean().optional().describe('Filter NSFW content (default true).'),
  };

  server.registerTool(
    'search_memes',
    {
      title: 'Search memes',
      description:
        'Search reaction clips, GIFs, stickers, meme sounds and meme templates across the curated community index (semantic + keyword), installed media packs and live sources (KLIPY, YouTube, Myinstants, Freesound, Imgflip, GIPHY/Tenor if configured). Query with a quote, a moment or a vibe in 2-6 words ("shocked reaction", "sad violin", "here we go again", "kuch toh gadbad hai"). Returns ids for fetch_meme / preview_meme. To add memes to a video, start with read_video instead. Index results marked match:"loose" are weak guesses.',
      inputSchema: {
        query: z.string().min(1).describe('A quote, moment, character or vibe, in any language.'),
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
      description: 'Currently trending GIFs/stickers/clips/sounds/templates from live sources (pass region for the list of one country), plus a random sample from the curated index.',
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
      const m = await getMeme(id);
      return m ? json(summarize(m, true)) : fail(new Error(`Unknown id "${id}". Ids are remembered after search_memes/trending_memes.`));
    },
  );

  server.registerTool(
    'preview_meme',
    {
      title: 'Preview meme',
      description: 'Look at a meme. Pass path (a local file from fetch_meme or prepare_meme) for a contact sheet that shows the content and framing; the caption gives the time of each frame and says whether it is transparent. Pass id to look before downloading: items with a direct mp4 also get a contact sheet, but index and YouTube items only show the video thumbnail, which cannot confirm the moment, watermarks or aspect ratio. Sounds have no preview; go by title and duration.',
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
        max_height: z.number().int().positive().optional().describe('Max video height for yt-dlp downloads (default 1080).'),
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
        'Process a local meme file with ffmpeg into an edit-ready asset: chroma-key green/blue screens to transparency (chroma_key:"auto") and crop to the subject (crop:"subject"), remove a watermark (delogo), cut the subject out of a still picture, draw a label on it, remove black bars, crop/fit to 9:16 / 1:1 / 16:9, trim, change speed, fade, normalise loudness (-16 LUFS), adjust volume, mute, convert format. Transparent output → webm (VP9 alpha, for browsers/Remotion) or mov (ProRes 4444, for Premiere/Final Cut/DaVinci). Never modifies the input.',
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
        cutout: z.boolean().optional().describe('Still pictures: take the background away (use png or webp output).'),
        label: z.string().max(80).optional().describe('Words drawn on the picture, white with a black outline, in any script.'),
        label_at: z.enum(['top', 'bottom']).optional().describe('Default bottom.'),
        delogo: z
          .union([z.literal('auto'), z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() })])
          .optional()
          .describe('Remove a burned-in watermark: "auto" finds a static overlay on moving footage; or give the box in source pixels (find it with preview_meme on the local file).'),
        crop: z.enum(['subject']).optional().describe('"subject": after keying, crop to the subject instead of keeping the whole, mostly empty, green-screen frame.'),
        aspect: z.string().optional().describe('"9:16", "16:9", "1:1", "4:5" or "W:H".'),
        fit: z.enum(['cover', 'contain', 'blur']).optional().describe('cover = fill & crop (default), contain = letterbox (transparent padding when keyed), blur = whole frame over a blurred copy of itself.'),
        width: z.number().int().positive().max(8192).optional(),
        height: z.number().int().positive().max(8192).optional(),
        fps: z.number().positive().max(240).optional(),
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
          cutout: a.cutout,
          label: a.label,
          labelAt: a.label_at,
          delogo: a.delogo,
          tight: a.crop === 'subject',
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
    'find_moment',
    {
      title: 'Find the usable moment in a meme clip',
      description:
        'Meme templates are often 10-60 s with title cards, long speech and promo end cards. Analyse a local clip (e.g. the path from fetch_meme) and return the best short moments as {start, end, score, reason}, from loudness/onsets, on-screen motion, scene cuts and static title/end cards. Give cue (a word heard in the moment, e.g. "wow") to locate it by speech when a whisper CLI is installed. Pass the chosen start/end to prepare_meme.',
      inputSchema: {
        path: z.string().describe('Local video or audio file.'),
        cue: z.string().optional().describe('A word or short phrase spoken in the wanted moment.'),
        language: z.string().optional().describe('Speech language for cue (ISO 639-1). Default: "en" for Latin-script cues.'),
        max: z.number().int().min(1).max(10).optional().describe('How many candidates (default 3).'),
        max_length: z.number().min(0.5).max(30).optional().describe('Longest moment to propose in seconds (default 6).'),
      },
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      try {
        const r = await findMoment({ path: a.path, cue: a.cue, language: a.language, max: a.max, maxLength: a.max_length });
        return json({
          path: r.path,
          duration: r.duration,
          candidates: r.candidates,
          scene_cuts: r.cuts,
          static_stretches: r.still,
          ...(r.notes.length ? { notes: r.notes } : {}),
          next: r.candidates[0] ? `prepare_meme {input: "${r.path}", start: ${r.candidates[0].start}, end: ${r.candidates[0].end}}` : undefined,
        });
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
        // Entries that failed to load (YAML/schema errors) used to vanish silently.
        ...(getIndex().issues.length ? { index_problems: getIndex().issues.slice(0, 20) } : {}),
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
        url: z.string().optional().describe('Pinned video page, or for kind image the direct link of a picture (.png, .jpg, .webp).'),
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

const dirSchema = z.string().describe('Absolute path of the folder that holds this video\'s meme plan and clips. Remotion: "<project>/public/memes". HyperFrames: "<project>/assets/memes". Otherwise any folder next to the video.');

/** The video-first workflow: read, cast, pick, place. All four share the plan file in `dir`. */
function registerEditTools(server: McpServer): void {
  server.registerTool(
    'read_video',
    {
      title: 'Read a video',
      description:
        'Step 1 of adding memes to a video. Returns the video as numbered lines (time, words, quiet after each line), plus cuts, loud moments, loudness, a filmstrip and how many memes it can carry. Starts the plan in dir. Uses your transcript if given; otherwise transcribes on this machine in any language (the first run downloads a model of about 80 MB). The film does not have to exist: pass what there is, a script (estimated times, enough to cast and pick), a voice-over as video, or scenes. Run it again whenever there is more; beats already written find their lines again.',
      inputSchema: {
        dir: dirSchema,
        video: z.string().optional().describe('Path of the video, or of the voice-over audio while there is no picture. For a Remotion or HyperFrames project with something to show, a draft render without memes in it.'),
        transcript: z.string().optional().describe('Path of an SRT, VTT, timed JSON (Whisper, ElevenLabs, Remotion captions) or plain text file. More reliable than transcribing, above all for names and mixed languages.'),
        script: z.string().optional().describe('The script itself, when nothing is recorded yet.'),
        scenes: z.array(z.object({ text: z.string().min(1).describe('What is on screen, e.g. "DEPLOY button gets pressed".'), start: z.number().min(0), end: z.number().positive() })).optional().describe('For a film made in code with nobody talking: its scenes, in seconds. They become the lines that beats attach to. Together with a voice-over they only mark the cuts.'),
        transcribe: z.boolean().optional().describe('false skips speech recognition. true also transcribes videos over 20 minutes.'),
        language: z.string().optional().describe('ISO 639-1 language of the video, e.g. "en", "es", "hi". Detected if omitted.'),
        region: z.string().optional().describe('ISO country of the audience, e.g. "BR", only if the video targets one. Hides memes tagged with other countries.'),
        style: z.enum(STYLES).optional().describe('How often memes appear. dry: rare. balanced (default): one or two in a short, one every 30-90 s in a long video. chaotic: every few seconds. narrated: for a quick voice-over covered in pictures, as in news and explainers: one every 6-12 s, silent, and the voice never stops for them.'),
        purpose: z.enum(['personal', 'commercial']).optional().describe('commercial (ads, sponsored or brand videos) offers only memes that are cleared for it. Default personal.'),
        canvas: z.object({ width: z.number().int().positive(), height: z.number().int().positive(), fps: z.number().positive(), duration: z.number().positive() }).partial().optional().describe('Size, fps and length of the film, while there is no picture to read them from. Remembered for the next call.'),
      },
      annotations: { openWorldHint: false },
    },
    (a) =>
      withPlanLock(a.dir, async () => {
        try {
          const r = await readVideo(a);
          return show(describeVideo(r.plan, r), r.image);
        } catch (e) {
          return fail(e);
        }
      }),
  );

  server.registerTool(
    'cast_memes',
    {
      title: 'Cast memes for beats',
      description:
        'Step 3 of adding memes to a video, after you have chosen the moments. Pass every beat in one call. Searches all sources for each, ranks everything together (fit to the moment, language, length, transparency, what worked or was rejected before, what you used recently) and returns lettered candidates with reasons and one picture. Send a beat id again to replace it. If only its timing changed (same role, moment and queries), it moves and keeps its clip.',
      inputSchema: {
        dir: dirSchema,
        beats: z
          .array(
            z.object({
              id: z.string().optional().describe('Short name such as "friday-boom". Reuse it to replace that beat.'),
              role: z.enum(ROLES).describe('cutaway: a clip fills the screen. overlay: a sticker, GIF or cut-out picture on top. sound: a sound effect only. zoom: punch in on the video itself; needs no clip and no rights.'),
              place: z.enum(PLACES).optional().describe('Cutaways only: the clip that starts the video ("opening") or closes it ("ending"). It plays in full with its sound, while the film waits, in every style. One of each, on top of the usual number of memes. Needs no line.'),
              after_line: z.number().int().positive().optional().describe('React after this line. The usual choice for cutaways and overlays.'),
              on_line: z.number().int().positive().optional().describe('Land on the start of this line.'),
              on_word: z.string().optional().describe('With on_line: land on this word. Best for zooms and hits.'),
              at: z.number().min(0).optional().describe('Exact second in the original video, when no line fits. Give exactly one of place, after_line, on_line or at.'),
              offset: z.number().min(-10).max(10).optional().describe('Seconds to add to the anchor.'),
              moment: z.string().min(3).describe('What happens here and what the reaction should say, e.g. "she insists it is a feature; nobody believes her". Used to judge how well a meme fits.'),
              queries: z.array(z.string()).max(4).optional().describe('1-3 searches of 2-6 words from different angles: a quote, a named meme, a feeling. Default: the moment itself.'),
              kinds: z.array(z.enum(KINDS)).optional().describe('Only to override what the role implies.'),
              hold: z.number().min(0.1).max(30).optional().describe('Seconds on screen. Default by role: cutaway 2.5, overlay 1.8, sound 1.5, zoom 0.5 (narrated: 2 for pictures).'),
              position: z.enum(POSITIONS).optional().describe('Overlays only. Default top-right, or standing on the bottom edge for people cut off below. Pick a corner away from faces and captions.'),
              size: z.number().min(0.05).max(3).optional().describe('Overlay width as a fraction of the frame (default 0.35), or zoom scale (default 1.2).'),
              mode: z.enum(['over', 'insert']).optional().describe('Cutaways only. over: covers the picture while the video runs on. insert: the video pauses for the clip. Chosen automatically so two voices never overlap.'),
              mute: z.boolean().optional().describe('Drop the sound of the clip. In style narrated that is the default; false keeps the sound.'),
              label: z.string().max(80).optional().describe('Words drawn on the meme, e.g. "MY WEEKEND PROJECT" on a smug face. A label ties a known picture to this story; two to four words read best.'),
            }),
          )
          .default([]),
        remove: z.array(z.string()).optional().describe('Ids of beats to delete from the plan.'),
        per_beat: z.number().int().min(1).max(5).optional().describe('Candidates per beat. Default 3.'),
        sources: z.array(z.enum(SOURCES)).optional().describe('Restrict to specific sources.'),
      },
      annotations: { openWorldHint: true },
    },
    (a) =>
      withPlanLock(a.dir, async () => {
        try {
          const r = await castBeats({ dir: a.dir, beats: a.beats, remove: a.remove, perBeat: a.per_beat, sources: a.sources });
          return show(describeCast({ ...r, hasImage: !!r.image }), r.image);
        } catch (e) {
          return fail(e);
        }
      }),
  );

  server.registerTool(
    'pick_memes',
    {
      title: 'Pick, confirm or reject memes',
      description:
        'Step 4 of adding memes to a video. picks: downloads each choice, finds the strongest moment, trims it, fits it to the video, keys green screens, cuts people and drawings out of still pictures, draws labels, measures loudness, and returns frames of the finished file, plus what is said in it. Look at the frames, then call again with confirm for the right ones and reject for the wrong ones. Rejecting fetches another and that video is never used for that meme again; confirming an index meme keeps its exact video and trim for future projects. A pick with only offset, hold, position, size, mode or mute adjusts a clip you already have.',
      inputSchema: {
        dir: dirSchema,
        picks: z
          .array(
            z.object({
              beat: z.string(),
              choice: z.string().optional().describe('Candidate letter (A, B, C) or any meme id from search_memes.'),
              url: z.string().optional().describe('Instead of choice: a media file or any page yt-dlp supports.'),
              file: z.string().optional().describe('Instead of choice: a file on this machine.'),
              start: z.number().min(0).optional().describe('Seconds in the source. Default: found automatically.'),
              end: z.number().positive().optional(),
              offset: z.number().min(-10).max(10).optional().describe('Move it by this many seconds from its anchor.'),
              hold: z.number().min(0.1).max(30).optional(),
              position: z.enum(POSITIONS).optional(),
              size: z.number().min(0.05).max(3).optional(),
              mode: z.enum(['over', 'insert']).optional(),
              mute: z.boolean().optional(),
              label: z.string().max(80).optional().describe('Words drawn on the meme, white with a black outline, in any script. "" removes them.'),
              label_at: z.enum(['top', 'bottom']).optional().describe('Default bottom.'),
              cutout: z.boolean().optional().describe('Overlays made from a still picture lose their background; false keeps it. The first photo downloads a model of about 45 MB.'),
              fit: z.enum(['cover', 'contain', 'blur']).optional().describe('Cutaways. Default: crop to fill if little is lost, else the whole frame over a blurred copy.'),
              crop: z.boolean().optional().describe('Remove black bars (default true for cutaways).'),
            }),
          )
          .optional(),
        confirm: z.array(z.string()).optional().describe('Beats whose frames you have looked at and that are right.'),
        reject: z.array(z.object({ beat: z.string(), reason: z.string().optional() })).optional(),
      },
      annotations: { openWorldHint: true },
    },
    (a) =>
      withPlanLock(a.dir, async () => {
        try {
          if (!a.picks?.length && !a.confirm?.length && !a.reject?.length) throw new Error('Pass picks, confirm or reject.');
          const r = await pickMemes({ ...a, picks: a.picks?.map(({ label_at, ...p }) => ({ ...p, labelAt: label_at })) });
          return show(describePicks({ ...r, hasImage: !!r.image }), r.image);
        } catch (e) {
          return fail(e);
        }
      }),
  );

  server.registerTool(
    'place_memes',
    {
      title: 'Place memes in the video',
      description:
        'Step 5 of adding memes to a video. Turns confirmed beats into exact frames, volumes and positions, and checks for clips that overlap, talk over the speaker, repeat, or are too many. Mistakes stop it; judgement calls come back as warnings. Always writes cues.md with credits. export writes code for the editor in use; render produces an mp4 next to the original (never over it) and shows each beat just before, its first and last frame, and just after.',
      inputSchema: {
        dir: dirSchema,
        export: z.array(z.enum(EXPORTS)).optional().describe('remotion: MemeTrack.tsx, a component to wrap the finished composition in. hyperframes: memes.html, clips to paste into the root composition. cues.md is always written, for editing by hand.'),
        render: z.enum(['draft', 'final']).optional().describe('Render the plan onto the video itself. draft: small and fast, for checking. final: full quality.'),
        output: z.string().optional().describe('Path of the rendered mp4. Default: <video>.memes.mp4 next to the original.'),
        code_dir: z.string().optional().describe('Folder for MemeTrack.tsx. Default: the src folder of the project.'),
        review_file: z.string().optional().describe('A video already rendered by Remotion, HyperFrames or an editor from this plan. Shows its frames at every beat instead of rendering here.'),
      },
      annotations: { openWorldHint: false },
    },
    (a) =>
      withPlanLock(a.dir, async () => {
        try {
          const r = await placeMemes({ dir: a.dir, exports: a.export, render: a.render, output: a.output, codeDir: a.code_dir, reviewFile: a.review_file });
          return show(describePlacement(r), r.image);
        } catch (e) {
          return fail(e);
        }
      }),
  );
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
