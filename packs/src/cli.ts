import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { VERSION, paths, settings } from './config.ts';
import type { Kind, SearchFilters } from './types.ts';
import { humanBytes } from './util.ts';

const HELP = `grep-meme-packs v${VERSION} — offline meme media packs (clips, GIFs, stickers, SFX, templates) for video agents

Usage: grep-meme-packs <command> [options]

Library
  mcp                          Start the MCP server on stdio (default when stdin is not a TTY)
  list                         Installed + available packs                     [--json] [--refresh]
  install <spec>               Install/update a pack: registry name, hf:org/repo[@rev], gh:owner/repo#tag,
                               URL (folder or .tar.gz) or local folder/archive [--lazy] [--items a,b] [--force]
  update [pack…]               Update to the registry's latest versions        [--dry-run]
  verify [pack…]               Re-hash every file, purge blocklisted items     [--repair]
  remove <pack>                Delete an installed pack

Clips
  search [query]               Search installed packs   [--kind clip,gif,sticker,sfx,image] [--length short|medium|long]
                                                        [--lang hi] [--region IN] [--tags a,b] [--pack p] [--limit 12]
                                                        [--mode hybrid|keyword|semantic] [--json]
  trending                     Curated picks            (same filters)
  similar <id>                 Similar items
  get <id>                     Full details (JSON)
  fetch <id>                   Copy into a project      [--dest public/memes] [--name f] [--format mp4|webm|mov|gif|mp3|…]
                                                        [--start s] [--end s] [--aspect 9:16] [--loudnorm] [--mute]
  prep <id|file>               ffmpeg prep              [--key auto|green|blue|#hex] [--aspect 9:16] [--fit cover|contain]
                                                        [--format webm|mov|mp4|gif|mp3] [--start s] [--end s] [--crop]
                                                        [--loudnorm] [--volume dB] [--mute] [--speed x] [--fade-in s]
                                                        [--fade-out s] [--height px] [--out path]
  preview <id|file> --out f    Write the preview image (contact sheet / waveform)

Pack authoring
  build <dir>                  Generate/refresh <dir>/pack.json from <dir>/media (ffprobe, thumbnails, sha256)
                               [--name --version --title --description --license --rights --attribution] [--full] [--no-green]
  validate <dir>               Schema + files + hashes + licensing checks       [--json]
  archive <dir> [--out f]      Write <name>-<version>.tar.gz
  publish <dir>                Upload to Hugging Face and/or GitHub Releases and write the registry entry
                               [--hf org/repo] [--github owner/repo] [--tag t] [--registry registry/registry.json]
                               [--recommended] [--private] [--no-archive] [--dry-run]
  registry-entry <dir>         Write a registry entry for files you host yourself (mirrors)
                               [--hf org/repo@rev] [--github owner/repo#tag] [--http base-url] [--registry file]
  block <pack>[/<item>]        Maintainers: add a takedown to a blocklist file  --reason "…" [--ref url] [--sha hex]
                               [--blocklist registry/blocklist.json]
  doctor                       Paths, registries, ffmpeg, semantic model

Env: GREP_MEME_HOME, GREP_MEME_PACKS_DIR, GREP_MEME_PACKS_REGISTRY, GREP_MEME_PACKS_BLOCKLIST, GREP_MEME_PACKS_MIRRORS,
     GREP_MEME_PACKS_OFFLINE=1, GREP_MEME_PACKS_MIN_RIGHTS, GREP_MEME_SEMANTIC=0, GREP_MEME_FFMPEG, HF_TOKEN, HF_ENDPOINT
Docs: https://github.com/arcanue/grep-meme/tree/main/packs`;

const list = (v?: string | boolean) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
const numOpt = (v?: string | boolean): number | undefined => {
  if (typeof v !== 'string' || v === '') return undefined;
  const n = Number(v);
  // "--start abc" used to pass NaN straight to ffmpeg ("Error parsing options"), "--limit abc" gave no results.
  if (!Number.isFinite(n)) throw new Error(`Expected a number, got "${v}"`);
  return n;
};
const print = (v: unknown) => console.log(JSON.stringify(v, null, 2));
const progress = (m: string) => console.error(m);

async function main(): Promise<void> {
  const [cmd = process.stdin.isTTY ? 'help' : 'mcp', ...rest] = process.argv.slice(2);
  const { values: o, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: false,
    options: {
      kind: { type: 'string' }, lang: { type: 'string' }, region: { type: 'string' }, length: { type: 'string' }, tags: { type: 'string' },
      pack: { type: 'string' }, limit: { type: 'string' }, json: { type: 'boolean' }, unsafe: { type: 'boolean' }, mode: { type: 'string' },
      format: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, dest: { type: 'string' }, name: { type: 'string' },
      key: { type: 'string' }, aspect: { type: 'string' }, fit: { type: 'string' }, crop: { type: 'boolean' }, loudnorm: { type: 'boolean' },
      volume: { type: 'string' }, mute: { type: 'boolean' }, speed: { type: 'string' }, 'fade-in': { type: 'string' }, 'fade-out': { type: 'string' },
      height: { type: 'string' }, width: { type: 'string' }, out: { type: 'string' }, lazy: { type: 'boolean' }, items: { type: 'string' },
      force: { type: 'boolean' }, refresh: { type: 'boolean' }, repair: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
      version: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, license: { type: 'string' }, rights: { type: 'string' },
      attribution: { type: 'string' }, full: { type: 'boolean' }, 'no-green': { type: 'boolean' }, hf: { type: 'string' }, github: { type: 'string' },
      http: { type: 'string' }, tag: { type: 'string' }, registry: { type: 'string' }, recommended: { type: 'boolean' }, private: { type: 'boolean' },
      'no-archive': { type: 'boolean' }, reason: { type: 'string' }, ref: { type: 'string' }, sha: { type: 'string' }, blocklist: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);

  if (cmd === '--version' || cmd === '-v' || cmd === 'version') return void console.log(VERSION);
  if (o.help || cmd === 'help' || cmd === '--help' || cmd === '-h') return void console.log(HELP);

  const filters = (): SearchFilters => ({
    kinds: list(o.kind) as Kind[] | undefined,
    length: s('length') as SearchFilters['length'],
    language: s('lang'),
    region: s('region'),
    tags: list(o.tags),
    packs: list(o.pack),
    limit: numOpt(o.limit) ?? 12,
    safe: !o.unsafe && settings.safe,
  });

  // Takedowns (remote + configured blocklists) must apply before anything reads the catalog.
  if (['search', 'trending', 'similar', 'get', 'fetch', 'prep', 'prepare', 'preview'].includes(cmd)) {
    const { refreshBlocklist } = await import('./pack/remote.ts');
    await refreshBlocklist();
  }
  switch (cmd) {
    case 'mcp':
    case 'serve': {
      const { startServer } = await import('./server.ts');
      return startServer();
    }

    case 'list':
    case 'packs': {
      const { loadRegistry } = await import('./pack/remote.ts');
      const { listInstalled, librarySize } = await import('./pack/library.ts');
      const reg = await loadRegistry(!!o.refresh);
      const inst = listInstalled();
      if (o.json) return print({ installed: inst.map((p) => ({ name: p.name, version: p.pack.version, items: p.pack.items.length, mode: p.meta.mode, dir: p.dir })), available: [...reg.packs.values()] });
      console.log(`Library: ${paths.library}`);
      if (!inst.length) console.log('  (no packs installed)');
      for (const p of inst) {
        const sz = librarySize(p);
        const r = reg.packs.get(p.name);
        console.log(`  ${p.name}@${p.pack.version}  ${p.pack.items.length} items  ${p.meta.mode}  ${humanBytes(sz.bytes)}  ${p.pack.license}/${p.pack.rights}${r && r.version !== p.pack.version ? `  → update ${r.version}` : ''}`);
      }
      const avail = [...reg.packs.values()].filter((p) => !inst.some((i) => i.name === p.name));
      if (avail.length) {
        console.log('\nAvailable:');
        for (const p of avail) console.log(`  ${p.name}@${p.version}${p.recommended ? ' ★' : ''}  ${p.items} items  ${humanBytes(p.bytes)}  ${p.license}/${p.rights} — ${p.title}`);
      }
      if (reg.errors.length) console.error(`\nRegistry errors:\n  ${reg.errors.join('\n  ')}`);
      return;
    }

    case 'install':
    case 'add': {
      const { installPack } = await import('./pack/library.ts');
      if (!positionals.length) throw new Error('Usage: grep-meme-packs install <name|hf:org/repo|url|path>');
      for (const spec of positionals) print(await installPack(spec, { lazy: !!o.lazy, items: list(o.items), force: !!o.force, onProgress: progress }));
      return;
    }

    case 'update':
    case 'upgrade': {
      const { updatePacks, purgeAllBlocked } = await import('./pack/library.ts');
      const purged = await purgeAllBlocked();
      print({ updates: await updatePacks(positionals, !!o['dry-run']), purged_blocked_items: purged });
      return;
    }

    case 'verify': {
      const { verifyPack, listInstalled } = await import('./pack/library.ts');
      const names = positionals.length ? positionals : listInstalled().map((p) => p.name);
      let bad = 0;
      for (const n of names) {
        const r = await verifyPack(n, { repair: !!o.repair });
        if (!r.healthy) bad++;
        print(r);
      }
      if (bad) process.exitCode = 1;
      return;
    }

    case 'remove':
    case 'rm':
    case 'uninstall': {
      const { removePack } = await import('./pack/library.ts');
      for (const n of positionals) print(await removePack(n));
      return;
    }

    case 'search':
    case 'trending':
    case 'similar': {
      const { getCatalog } = await import('./search/catalog.ts');
      const c = getCatalog();
      const q = positionals.join(' ').trim();
      const f = filters();
      const results =
        cmd === 'trending'
          ? c.trending(f)
          : cmd === 'similar'
            ? (await c.similar(q, f)).results
            : q
              ? (await c.search(q, f, (s('mode') as 'hybrid') ?? 'hybrid')).results
              : c.browse(f);
      if (o.json) return print(results);
      if (!c.size) console.log('No packs installed. Try: grep-meme-packs list, then grep-meme-packs install starter');
      for (const r of results) {
        const meta = [r.kind, r.duration ? `${Math.round(r.duration * 10) / 10}s` : '', r.language ?? '', r.transparent ? 'alpha' : '', r.hasAudio ? 'audio' : '', r.downloaded ? '' : 'lazy'].filter(Boolean).join(' · ');
        console.log(`${r.id}\n  ${r.title}${r.quote ? ` — "${r.quote}"` : ''}\n  ${meta}  [${r.license}/${r.rights}]${r.score !== undefined ? `  score ${r.score}` : ''}`);
      }
      if (c.size && !results.length) console.log('No results.');
      return;
    }

    case 'get': {
      const { getClip } = await import('./clips.ts');
      return print(getClip(positionals[0] ?? ''));
    }

    case 'fetch': {
      const { fetchClip } = await import('./clips.ts');
      if (!positionals[0]) throw new Error('Usage: grep-meme-packs fetch <id> [--dest dir]');
      print(
        await fetchClip({
          id: positionals[0],
          destDir: s('dest'),
          filename: s('name'),
          format: s('format') as never,
          prep: { start: numOpt(o.start), end: numOpt(o.end), aspect: s('aspect'), loudnorm: !!o.loudnorm || undefined, mute: !!o.mute || undefined },
        }),
      );
      return;
    }

    case 'prep':
    case 'prepare': {
      const { prepareClip } = await import('./clips.ts');
      const target = positionals[0];
      if (!target) throw new Error('Usage: grep-meme-packs prep <id|file> [options]');
      const isFile = existsSync(target);
      const r = await prepareClip({
        ...(isFile ? { input: target } : { id: target }),
        output: s('out'), format: s('format') as never, start: numOpt(o.start), end: numOpt(o.end), chromaKey: s('key'), autoCrop: !!o.crop,
        aspect: s('aspect'), fit: s('fit') as 'cover' | 'contain' | undefined, width: numOpt(o.width), height: numOpt(o.height), speed: numOpt(o.speed),
        loudnorm: !!o.loudnorm, volume: numOpt(o.volume), mute: !!o.mute, fadeIn: numOpt(o['fade-in']), fadeOut: numOpt(o['fade-out']),
      });
      print({ path: r.path, format: r.format, keyColor: r.keyColor, duration: r.info.duration, size: `${r.info.width}x${r.info.height}`, alpha: r.info.hasAlpha, audio: r.info.hasAudio, notes: r.notes });
      return;
    }

    case 'preview': {
      const { previewClip } = await import('./clips.ts');
      const target = positionals[0];
      if (!target) throw new Error('Usage: grep-meme-packs preview <id|file> --out preview.jpg');
      const p = existsSync(target) ? await previewClip(undefined, target) : await previewClip(target);
      const out = s('out') ?? `preview.${p.mimeType === 'image/png' ? 'png' : 'jpg'}`;
      writeFileSync(out, Buffer.from(p.data, 'base64'));
      console.log(`${out}  (${p.caption})`);
      return;
    }

    case 'build': {
      const { buildPack } = await import('./pack/builder.ts');
      const dir = resolve(positionals[0] ?? '.');
      const meta: Record<string, string> = {};
      for (const k of ['name', 'version', 'title', 'description', 'license', 'rights', 'attribution']) if (s(k)) meta[k] = s(k)!;
      const r = await buildPack({ dir, meta, full: !!o.full, detectGreen: !o['no-green'], onProgress: progress });
      console.log(`\n${r.path}: ${r.pack.name}@${r.pack.version}, ${r.pack.items.length} items (+${r.added.length} ~${r.updated.length} -${r.removed.length})`);
      if (r.warnings.length) console.log(`\nWarnings:\n  ${r.warnings.join('\n  ')}`);
      return;
    }

    case 'validate': {
      const { validatePack } = await import('./pack/builder.ts');
      const dir = resolve(positionals[0] ?? '.');
      const r = await validatePack(dir);
      if (o.json) print({ ...r, pack: undefined, name: r.pack?.name, version: r.pack?.version });
      else {
        console.log(r.ok ? `OK ${r.pack!.name}@${r.pack!.version}: ${r.pack!.items.length} items, ${humanBytes(r.bytes)}, pack.json sha256 ${r.pack_sha256}` : 'INVALID');
        if (r.errors.length) console.log(`\nErrors:\n  ${r.errors.join('\n  ')}`);
        if (r.warnings.length) console.log(`\nWarnings:\n  ${r.warnings.join('\n  ')}`);
      }
      if (!r.ok) process.exitCode = 1;
      return;
    }

    case 'archive': {
      const { archivePack, validatePack } = await import('./pack/builder.ts');
      const dir = resolve(positionals[0] ?? '.');
      const v = await validatePack(dir, { hashes: false });
      if (!v.pack) throw new Error(v.errors.join('\n'));
      print(await archivePack(dir, resolve(s('out') ?? `${v.pack.name}-${v.pack.version}.tar.gz`)));
      return;
    }

    case 'publish': {
      const { publishPack } = await import('./pack/publish.ts');
      const dir = resolve(positionals[0] ?? '.');
      const r = await publishPack({
        dir, hf: s('hf'), github: s('github'), tag: s('tag'), registry: s('registry') ? resolve(s('registry')!) : undefined, recommended: !!o.recommended,
        private: !!o.private, archive: !o['no-archive'], dryRun: !!o['dry-run'], onProgress: progress,
      });
      print(r);
      return;
    }

    case 'registry-entry': {
      const { validatePack } = await import('./pack/builder.ts');
      const { registryEntry, upsertRegistry } = await import('./pack/publish.ts');
      const dir = resolve(positionals[0] ?? '.');
      const v = await validatePack(dir);
      if (!v.ok || !v.pack) throw new Error(`Pack is invalid:\n  ${v.errors.join('\n  ')}`);
      const sources: import('./pack/schema.ts').PackSource[] = [];
      const hf = s('hf');
      if (hf) {
        const [repo, rev] = hf.split('@');
        sources.push({ type: 'hf', repo: repo!, revision: rev ?? `v${v.pack.version}`, path: '' });
      }
      const gh = s('github');
      if (gh) {
        const [repo, tag] = gh.split('#');
        sources.push({ type: 'github-release', repo: repo!, tag: tag ?? `pack-${v.pack.name}-v${v.pack.version}` });
      }
      if (s('http')) sources.push({ type: 'http', base: s('http')! });
      if (!sources.length) throw new Error('Give at least one of --hf org/repo[@rev], --github owner/repo[#tag], --http base-url');
      const entry = registryEntry(v.pack, v.pack_sha256!, v.bytes, sources, !!o.recommended);
      if (s('registry')) await upsertRegistry(resolve(s('registry')!), entry);
      print(entry);
      return;
    }

    case 'block': {
      const { BlocklistSchema } = await import('./pack/schema.ts');
      const file = resolve(s('blocklist') ?? join('registry', 'blocklist.json'));
      const reason = s('reason');
      if (!reason) throw new Error('--reason is required (e.g. "DMCA notice", "creator request")');
      const [pack, item] = (positionals[0] ?? '').replace(/^pack:/, '').split('/');
      const bl = existsSync(file) ? BlocklistSchema.parse(JSON.parse(readFileSync(file, 'utf8'))) : { format: 1 as const, entries: [] };
      const entry = BlocklistSchema.shape.entries.element.parse({ ...(pack ? { pack } : {}), ...(item ? { item } : {}), ...(s('sha') ? { sha256: s('sha') } : {}), reason, ...(s('ref') ? { ref: s('ref') } : {}), date: new Date().toISOString().slice(0, 10) });
      bl.entries.push(entry);
      writeFileSync(file, JSON.stringify({ $schema: './blocklist.schema.json', format: 1, updated: entry.date, entries: bl.entries }, null, 2) + '\n');
      console.log(`Added to ${file}:`);
      print(entry);
      return;
    }

    case 'doctor': {
      const { findFfmpeg } = await import('./media/bin.ts');
      const { loadRegistry, refreshBlocklist } = await import('./pack/remote.ts');
      const { listInstalled } = await import('./pack/library.ts');
      const reg = await loadRegistry(true);
      const bl = await refreshBlocklist(true);
      print({
        version: VERSION, node: process.version, home: paths.home, library: paths.library, installed: listInstalled().map((p) => `${p.name}@${p.pack.version}`),
        registries: reg.loaded, registry_errors: reg.errors, blocklist_entries: bl.size, mirrors: settings.mirrors, offline: settings.offline,
        min_rights: settings.minRights, ffmpeg: findFfmpeg(), semantic: settings.semantic ? settings.embeddingModel : 'disabled', hf_token: settings.hfToken ? 'set' : 'not set',
      });
      return;
    }

    default:
      console.error(`Unknown command "${cmd}".\n`);
      console.log(HELP);
      process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
});
