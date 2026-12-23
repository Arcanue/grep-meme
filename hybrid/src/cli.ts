import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { VERSION, paths, settings } from './config.ts';
import type { Kind, SourceName } from './types.ts';

const HELP = `grep-meme v${VERSION} — memes, reaction clips, GIFs, stickers & meme sounds for your video edits

Usage: grep-meme <command> [options]

Add memes to a video (one folder holds the plan and the clips):
  read <dir> [video|voice]    Read what exists so far [--transcript f.srt|script.txt] [--scenes s.json] [--size 1080x1920@30]
                                                      [--duration 20] [--lang es] [--region BR]
                                                      [--style dry|balanced|chaotic|narrated] [--commercial]
  cast <dir> --from b.json    Find candidates for a list of beats (same fields as the cast_memes tool)
  pick <dir> --from p.json    {"picks": [...], "confirm": [...], "reject": [...]}
  place <dir>                 Check and place         [--export remotion,hyperframes] [--render draft|final] [--out f.mp4]
  pins [--repo <clone>]       List confirmed videos, or pin them in a clone of the index for a pull request

Find and prepare single memes:

  mcp                         Start the MCP server on stdio (default when run with no command)
  search <query>              Search all sources   [--kind clip,gif,sticker,sfx,image] [--lang hi] [--region IN]
                                                   [--source index,youtube,...] [--limit 12] [--json] [--unsafe]
  trending                    Trending memes        [--kind ..] [--region IN] [--limit 12] [--json]
  fetch <id|url>              Download a meme       [--format mp4|webm|mov|gif|mp3|wav|png|original]
                                                   [--start s] [--end s] [--dest dir] [--name file]
  prep <file>                 Prepare for editing   [--key auto|green|blue|#hex] [--aspect 9:16] [--fit cover|contain|blur]
                                                   [--format webm|mov|mp4|gif|mp3|png] [--start s] [--end s] [--crop]
                                                   [--cutout] [--label "TEXT"] [--label-at top|bottom]
                                                   [--loudnorm] [--volume dB] [--mute] [--speed x] [--fade-in s]
                                                   [--fade-out s] [--height px] [--out path]
                                                   [--delogo auto|x,y,w,h] [--crop-subject]
  find-moment <file>          Best short moments in a long template  [--cue word] [--lang en] [--max 3] [--max-length 6] [--json]
  sources | doctor            Show enabled sources, API keys and yt-dlp/ffmpeg status
  add                         Add an entry to the index (interactive flags or --from file.yaml)
                                --title --kind --description --tags a,b --quote --lang --region --search --url
                                --start --end --green-screen --origin-type --origin-name --repo <clone> --verify
  validate [dir]              Validate index YAML (schema, ids, duplicates). Default: bundled index
  check-links [dir]           Verify every entry's source still resolves (uses yt-dlp)  [--only id1,id2]

Env: KLIPY_API_KEY, FREESOUND_API_KEY, GIPHY_API_KEY, TENOR_API_KEY, GREP_MEME_HOME, GREP_MEME_SOURCES,
     GREP_MEME_SEMANTIC=0, GREP_MEME_ASR=0, GREP_MEME_CUTOUT=0, GREP_MEME_REGION, GREP_MEME_INDEX_DIRS, GREP_MEME_YTDLP, GREP_MEME_FFMPEG
Docs: https://github.com/cyvenus/grep-meme`;

function parseDelogo(v?: string): 'auto' | { x: number; y: number; w: number; h: number } | undefined {
  if (!v) return undefined;
  if (v === 'auto') return 'auto';
  const n = v.split(/[,x: ]+/).map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) throw new Error(`--delogo must be "auto" or x,y,w,h (source pixels), got "${v}"`);
  return { x: n[0]!, y: n[1]!, w: n[2]!, h: n[3]! };
}

const list = (v?: string | boolean) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
const numOpt = (v?: string | boolean): number | undefined => {
  if (typeof v !== 'string' || v === '') return undefined;
  const n = Number(v);
  // "--start abc" used to pass NaN straight to ffmpeg ("Error parsing options"), "--limit abc" gave no results.
  if (!Number.isFinite(n)) throw new Error(`Expected a number, got "${v}"`);
  return n;
};

async function main(): Promise<void> {
  const [cmd = process.stdin.isTTY ? 'help' : 'mcp', ...rest] = process.argv.slice(2);
  const { values: o, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: false,
    options: {
      kind: { type: 'string' }, lang: { type: 'string' }, region: { type: 'string' }, source: { type: 'string' },
      limit: { type: 'string' }, json: { type: 'boolean' }, unsafe: { type: 'boolean' }, mode: { type: 'string' },
      format: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, dest: { type: 'string' }, name: { type: 'string' },
      key: { type: 'string' }, aspect: { type: 'string' }, fit: { type: 'string' }, crop: { type: 'boolean' }, cutout: { type: 'boolean' }, label: { type: 'string' }, 'label-at': { type: 'string' }, loudnorm: { type: 'boolean' },
      volume: { type: 'string' }, mute: { type: 'boolean' }, speed: { type: 'string' }, 'fade-in': { type: 'string' }, 'fade-out': { type: 'string' },
      height: { type: 'string' }, width: { type: 'string' }, out: { type: 'string' },
      title: { type: 'string' }, description: { type: 'string' }, tags: { type: 'string' }, emotions: { type: 'string' }, quote: { type: 'string' },
      search: { type: 'string' }, url: { type: 'string' }, 'green-screen': { type: 'boolean' }, 'origin-type': { type: 'string' },
      'origin-name': { type: 'string' }, 'origin-year': { type: 'string' }, repo: { type: 'string' }, verify: { type: 'boolean' },
      from: { type: 'string' }, id: { type: 'string' }, 'max-duration': { type: 'string' }, by: { type: 'string' }, only: { type: 'string' },
      overwrite: { type: 'boolean' }, transcript: { type: 'string' }, scenes: { type: 'string' }, size: { type: 'string' }, duration: { type: 'string' }, style: { type: 'string' }, commercial: { type: 'boolean' },
      export: { type: 'string' }, render: { type: 'string' }, image: { type: 'string' }, delogo: { type: 'string' }, 'crop-subject': { type: 'boolean' }, cue: { type: 'string' }, max: { type: 'string' }, 'max-length': { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);

  if (o.version || cmd === '--version' || cmd === '-v') return void console.log(VERSION);
  if (o.help || cmd === 'help' || cmd === '--help' || cmd === '-h') return void console.log(HELP);

  switch (cmd) {
    case 'mcp':
    case 'serve': {
      const { startServer } = await import('./server.ts');
      return startServer();
    }

    case 'read':
    case 'cast':
    case 'pick':
    case 'place': {
      const dir = positionals[0];
      if (!dir) throw new Error(`Usage: grep-meme ${cmd} <dir> …  See grep-meme help.`);
      const from = () => {
        if (!s('from')) throw new Error(`${cmd} needs --from <file.json>`);
        return JSON.parse(readFileSync(resolve(s('from')!), 'utf8'));
      };
      let text: string;
      let image: Buffer | undefined;
      if (cmd === 'read') {
        const { readVideo, describeVideo } = await import('./edit/read.ts');
        const size = s('size') ? /^(\d+)x(\d+)(?:@([\d.]+))?$/.exec(s('size')!) : undefined;
        if (size === null) throw new Error('--size must look like 1080x1920 or 1080x1920@30');
        const canvas = { ...(size ? { width: Number(size[1]), height: Number(size[2]), ...(size[3] ? { fps: Number(size[3]) } : {}) } : {}), ...(s('duration') ? { duration: Number(s('duration')) } : {}) };
        const r = await readVideo({ dir, video: positionals[1], transcript: s('transcript'), scenes: s('scenes') ? JSON.parse(readFileSync(resolve(s('scenes')!), 'utf8')) : undefined, canvas, language: s('lang'), region: s('region'), style: s('style') as never, purpose: o.commercial ? 'commercial' : undefined });
        [text, image] = [describeVideo(r.plan, r), r.image];
      } else if (cmd === 'cast') {
        const { castBeats, describeCast } = await import('./edit/cast.ts');
        const input = from();
        const r = await castBeats({ dir, ...(Array.isArray(input) ? { beats: input } : input) });
        [text, image] = [describeCast({ ...r, hasImage: !!r.image && !!s('image') }), r.image];
      } else if (cmd === 'pick') {
        const { pickMemes, describePicks } = await import('./edit/pick.ts');
        const input = from();
        const r = await pickMemes({ dir, ...(Array.isArray(input) ? { picks: input } : input) });
        [text, image] = [describePicks({ ...r, hasImage: !!r.image && !!s('image') }), r.image];
      } else {
        const { placeMemes, describePlacement } = await import('./edit/deliver.ts');
        const r = await placeMemes({ dir, exports: list(o.export) as never, render: s('render') as never, output: s('out') });
        [text, image] = [describePlacement(r), r.image];
        if (r.timeline.issues.some((i) => i.level === 'error')) process.exitCode = 1;
      }
      if (image && s('image')) writeFileSync(resolve(s('image')!), image);
      return void console.log(text);
    }

    case 'pins': {
      const { exportPins } = await import('./contrib/index.ts');
      const r = exportPins(s('repo'));
      for (const p of r) console.log(`${p.written ? '✔' : '·'} ${p.id}  ${p.url}${p.start !== undefined ? `  ${p.start}-${p.end}s` : ''}${p.note ? `  (${p.note})` : ''}`);
      console.log(r.length ? (s('repo') ? 'Check the changes with git diff, then open a pull request.' : 'Add --repo <clone> to pin these in the shared index.') : 'Nothing confirmed yet. Videos you confirm with pick_memes show up here.');
      return;
    }

    case 'search':
    case 'trending': {
      const { searchMemes, trendingMemes } = await import('./engine.ts');
      const q = positionals.join(' ').trim();
      if (cmd === 'search' && !q) throw new Error('Usage: grep-meme search <query>');
      const base = {
        kinds: list(o.kind) as Kind[] | undefined,
        language: s('lang'),
        region: s('region') ?? (cmd === 'trending' ? settings.region : undefined),
        sources: list(o.source) as SourceName[] | undefined,
        limit: numOpt(o.limit) ?? 12,
        safe: !o.unsafe && settings.safe,
      };
      const out = cmd === 'search' ? await searchMemes({ ...base, query: q, mode: s('mode') as never }) : await trendingMemes(base);
      if (o.json) return void console.log(JSON.stringify(out, null, 2));
      for (const r of out.results) {
        const meta = [r.kind, r.source, r.duration ? `${Math.round(r.duration * 10) / 10}s` : '', r.language ?? '', r.transparent ? 'alpha' : '', r.greenScreen ? 'greenscreen' : '']
          .filter(Boolean)
          .join(' · ');
        console.log(`\x1b[1m${r.title}\x1b[0m  \x1b[2m${meta}\x1b[0m\n  ${r.id}${r.quote ? `\n  “${r.quote}”` : ''}`);
      }
      if (!out.results.length) console.log('No results.');
      for (const e of out.errors) console.error(`  ! ${e.source}: ${e.error}`);
      return;
    }

    case 'fetch': {
      const target = positionals[0];
      if (!target) throw new Error('Usage: grep-meme fetch <id|url> [--format mp4] [--dest dir]');
      const { fetchMeme } = await import('./media/fetch.ts');
      const isUrl = /^https?:\/\//.test(target);
      const r = await fetchMeme({
        id: isUrl ? undefined : target,
        url: isUrl ? target : undefined,
        format: s('format') as never,
        start: numOpt(o.start),
        end: numOpt(o.end),
        destDir: s('dest'),
        filename: s('name'),
      });
      return void console.log(o.json ? JSON.stringify(r, null, 2) : `${r.path}\n  ${r.format} · ${r.duration ?? '?'}s · ${r.width ?? '-'}x${r.height ?? '-'} · audio:${r.hasAudio} · alpha:${r.hasAlpha}${r.attribution ? `\n  ${r.attribution}` : ''}${r.notes.map((n) => `\n  note: ${n}`).join('')}`);
    }

    case 'prep':
    case 'prepare': {
      const input = positionals[0];
      if (!input) throw new Error('Usage: grep-meme prep <file> [--key auto] [--aspect 9:16] ...');
      const { prepareMeme } = await import('./media/prep.ts');
      const r = await prepareMeme({
        input,
        output: s('out'),
        format: s('format') as never,
        start: numOpt(o.start),
        end: numOpt(o.end),
        chromaKey: s('key'),
        autoCrop: !!o.crop,
        cutout: !!o.cutout,
        label: s('label'),
        labelAt: s('label-at') as never,
        delogo: parseDelogo(s('delogo')),
        tight: !!o['crop-subject'],
        aspect: s('aspect'),
        fit: s('fit') as never,
        width: numOpt(o.width),
        height: numOpt(o.height),
        speed: numOpt(o.speed),
        loudnorm: !!o.loudnorm,
        volume: numOpt(o.volume),
        mute: !!o.mute,
        fadeIn: numOpt(o['fade-in']),
        fadeOut: numOpt(o['fade-out']),
      });
      return void console.log(o.json ? JSON.stringify(r, null, 2) : `${r.path}\n  ${r.format} · ${r.info.duration ?? '?'}s · ${r.info.width}x${r.info.height} · alpha:${r.info.hasAlpha} · audio:${r.info.hasAudio}${r.notes.map((n) => `\n  note: ${n}`).join('')}`);
    }

    case 'find-moment':
    case 'moment': {
      const input = positionals[0];
      if (!input) throw new Error('Usage: grep-meme find-moment <file> [--cue word]');
      const { findMoment } = await import('./media/moment.ts');
      const r = await findMoment({ path: input, cue: s('cue'), language: s('lang'), max: numOpt(o.max), maxLength: numOpt(o['max-length']) });
      if (o.json) return void console.log(JSON.stringify(r, null, 2));
      console.log(`${r.path}  (${r.duration}s)`);
      for (const c of r.candidates) console.log(`  ${c.start.toFixed(2)}–${c.end.toFixed(2)}s  score ${c.score.toFixed(2)}  ${c.reason}`);
      if (r.cuts.length) console.log(`  cuts: ${r.cuts.join(', ')}`);
      if (r.still.length) console.log(`  static: ${r.still.map(([a, b]) => `${a}–${b}`).join(', ')}`);
      for (const n of r.notes) console.log(`  note: ${n}`);
      const top = r.candidates[0];
      if (top) console.log(`\n  next: grep-meme prep ${JSON.stringify(r.path)} --start ${top.start} --end ${top.end}`);
      return;
    }

    case 'sources':
    case 'doctor': {
      const { sourceStatus } = await import('./engine.ts');
      const { findFfmpeg, findYtdlp } = await import('./media/bin.ts');
      const ff = findFfmpeg();
      let yt = 'not installed (auto-downloads on first clip fetch)';
      try {
        yt = await findYtdlp(false);
      } catch {}
      console.log(`grep-meme v${VERSION}   home: ${paths.home}\n`);
      for (const st of sourceStatus()) {
        console.log(`${st.enabled ? '\x1b[32m✔\x1b[0m' : '\x1b[2m✘\x1b[0m'} ${st.name.padEnd(11)} ${st.kinds.join(',').padEnd(26)} ${st.enabled ? '' : `\x1b[33m${st.reason ?? ''}\x1b[0m`}\n    \x1b[2m${st.about}\x1b[0m`);
      }
      const { getIndex } = await import('./index/load.ts');
      const issues = getIndex().issues;
      if (issues.length) {
        console.log(`\n\x1b[33m${issues.length} index file(s) could not be loaded:\x1b[0m`);
        for (const i of issues.slice(0, 20)) console.log(`  ${i.file}: ${i.message}`);
      }
      console.log(`\nffmpeg:  ${ff.ffmpeg ?? '\x1b[31mmissing\x1b[0m'}\nffprobe: ${ff.ffprobe ?? '\x1b[31mmissing\x1b[0m'}\nyt-dlp:  ${yt}\nsemantic search: ${settings.semantic ? `on (${settings.embeddingModel})` : 'off'}`);
      return;
    }

    case 'add': {
      const { addEntry } = await import('./contrib/index.ts');
      let input: Record<string, unknown>;
      if (s('from')) {
        input = parseYaml(readFileSync(resolve(s('from')!), 'utf8')) as Record<string, unknown>;
      } else {
        if (!s('title') || !s('kind') || !s('description')) throw new Error('add needs --title, --kind and --description (or --from file.yaml). See grep-meme help.');
        input = {
          id: s('id'),
          title: s('title'),
          kind: s('kind'),
          description: s('description'),
          quote: s('quote'),
          tags: list(o.tags) ?? [],
          emotions: list(o.emotions),
          language: s('lang'),
          region: s('region'),
          origin: s('origin-type') ? { type: s('origin-type'), name: s('origin-name'), year: numOpt(o['origin-year']) } : undefined,
          source: { search: s('search'), url: s('url'), start: numOpt(o.start), end: numOpt(o.end), max_duration: numOpt(o['max-duration']), green_screen: !!o['green-screen'] },
          added_by: s('by'),
        };
      }
      const r = await addEntry(input as never, { repoDir: s('repo'), verify: !!o.verify, overwrite: !!o.overwrite });
      console.log(`✔ wrote ${r.file}`);
      for (const d of r.duplicates) console.log(`  ! possible duplicate: ${d.id} (${d.why})`);
      if (r.verification) console.log(`  ${r.verification.unchecked ? '?' : r.verification.ok ? '✔' : '✘'} ${r.verification.detail}`);
      console.log(`  ${r.next}`);
      return;
    }

    case 'validate': {
      const { validateDir } = await import('./contrib/index.ts');
      const dir = resolve(positionals[0] ?? paths.bundledIndex);
      const r = validateDir(dir);
      for (const e of r.errors) console.log(`\x1b[31m✘\x1b[0m ${e.file}: ${e.message}`);
      for (const w of r.warnings) console.log(`\x1b[33m!\x1b[0m ${w.file}: ${w.message}`);
      console.log(`${r.valid}/${r.files} valid, ${r.errors.length} errors, ${r.warnings.length} warnings`);
      if (r.errors.length) process.exitCode = 1;
      return;
    }

    case 'check-links': {
      const { checkLinks } = await import('./contrib/index.ts');
      const dir = resolve(positionals[0] ?? paths.bundledIndex);
      const res = await checkLinks(dir, { only: list(o.only) });
      const unchecked = res.filter((r) => r.unchecked).length;
      const bad = res.filter((r) => !r.ok && !r.unchecked).length;
      for (const r of res) {
        const weak = r.detail.includes('WEAK');
        if (!r.ok || weak || !o.json) console.log(`${r.unchecked ? '\x1b[33m?\x1b[0m' : r.ok ? (weak ? '\x1b[33m~\x1b[0m' : '\x1b[32m✔\x1b[0m') : '\x1b[31m✘\x1b[0m'} ${r.id}: ${r.detail}`);
      }
      if (o.json) console.log(JSON.stringify(res, null, 2));
      console.log(`${res.length - bad - unchecked}/${res.length} sources resolve${unchecked ? `, ${unchecked} could not be checked from here` : ''}`);
      if (bad) process.exitCode = 1;
      return;
    }

    default:
      console.error(`Unknown command "${cmd}".\n`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().catch((e: Error) => {
  console.error(`grep-meme: ${e.message}`);
  process.exit(1);
});
