/**
 * End-to-end tests against the bundled starter pack, served from a local HTTP "mirror".
 * Uses a throwaway GREP_MEME_HOME; semantic search is disabled (no model download).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STARTER = join(ROOT, 'starter', 'pack');
const TMP = mkdtempSync(join(tmpdir(), 'gmp-test-'));
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

process.env.GREP_MEME_HOME = join(TMP, 'home');
process.env.GREP_MEME_SEMANTIC = '0';
process.env.GREP_MEME_QUIET = '1';
process.env.GREP_MEME_PACKS_REGISTRY = join(TMP, 'registry.json');
process.env.GREP_MEME_PACKS_BLOCKLIST = join(TMP, 'blocklist.json');

let server: Server;
let base = '';
const requests: string[] = [];
/** Serves /good/<path> from STARTER, /v2/<path> from a modified copy, /dead/* → 404, /evil/* → corrupted media. */
function serve(): Promise<void> {
  server = createServer((req, res) => {
    const url = decodeURIComponent(req.url ?? '/');
    requests.push(url);
    const m = /^\/(good|v2|evil|dead)\/(.+)$/.exec(url);
    if (!m || m[1] === 'dead') return void res.writeHead(404).end('nope');
    const root = m[1] === 'v2' ? join(TMP, 'v2') : STARTER;
    const file = join(root, ...m[2]!.split('/'));
    if (!file.startsWith(root) || !existsSync(file)) return void res.writeHead(404).end('nope');
    let body = readFileSync(file);
    if (m[1] === 'evil' && m[2]!.startsWith('media/')) body = Buffer.concat([body, Buffer.from('tampered')]);
    res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    r();
  }));
}

function writeRegistry(entries: unknown[]): void {
  writeFileSync(process.env.GREP_MEME_PACKS_REGISTRY!, JSON.stringify({ format: 1, packs: entries }));
}

type Lib = typeof import('../src/pack/library.ts');
type Cat = typeof import('../src/search/catalog.ts');
type Clips = typeof import('../src/clips.ts');
type Builder = typeof import('../src/pack/builder.ts');
type Publish = typeof import('../src/pack/publish.ts');
type Remote = typeof import('../src/pack/remote.ts');
let lib: Lib, cat: Cat, clips: Clips, builder: Builder, publish: Publish, remote: Remote;
let starterEntry: Record<string, unknown>;

const filters = (o: Record<string, unknown> = {}) => ({ limit: 50, safe: true, ...o });

before(async () => {
  await serve();
  writeFileSync(process.env.GREP_MEME_PACKS_BLOCKLIST!, JSON.stringify({ format: 1, entries: [] }));
  lib = await import('../src/pack/library.ts');
  cat = await import('../src/search/catalog.ts');
  clips = await import('../src/clips.ts');
  builder = await import('../src/pack/builder.ts');
  publish = await import('../src/pack/publish.ts');
  remote = await import('../src/pack/remote.ts');
  const v = await builder.validatePack(STARTER);
  assert.ok(v.ok, v.errors.join('\n'));
  // A dead mirror first: installs must fall through to the next source.
  starterEntry = publish.registryEntry(v.pack!, v.pack_sha256!, v.bytes, [
    { type: 'http', base: `${base}/dead/` },
    { type: 'http', base: `${base}/good/` },
  ], true) as unknown as Record<string, unknown>;
  writeRegistry([starterEntry]);
});

after(() => {
  server?.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe('pack format + builder', () => {
  test('starter pack validates with no warnings', async () => {
    const v = await builder.validatePack(STARTER);
    assert.equal(v.ok, true);
    assert.deepEqual(v.warnings, []);
    assert.equal(v.pack!.license, 'CC0-1.0');
    assert.equal(v.pack!.rights, 'original');
    const kinds = new Set(v.pack!.items.map((i) => i.kind));
    for (const k of ['clip', 'gif', 'sticker', 'sfx', 'image']) assert.ok(kinds.has(k as never), `has ${k}`);
    assert.ok(v.pack!.items.some((i) => i.language === 'hi' && i.region === 'IN'), 'has Indian items');
    assert.ok(v.pack!.items.filter((i) => i.kind === 'sticker').every((i) => i.has_alpha), 'stickers have alpha');
  });

  test('build from a plain folder: sidecars, renditions, idempotent', async () => {
    const dir = join(TMP, 'mypack');
    cpSync(join(STARTER, 'media', 'sfx', 'ding-correct.mp3'), join(dir, 'media', 'sounds', 'ding.mp3'));
    cpSync(join(STARTER, 'media', 'stickers', 'bruh-sticker.webm'), join(dir, 'media', 'bruh.webm'));
    cpSync(join(STARTER, 'media', 'stickers', 'bruh-sticker.webm'), join(dir, 'media', 'bruh.mov'));
    writeFileSync(join(dir, 'media', 'bruh.yaml'), 'title: Bruh\ndescription: A bruh sticker for testing the builder.\ntags: [bruh]\n');
    writeFileSync(join(dir, 'pack.yaml'), 'name: mypack\nversion: 0.2.0\nlicense: CC-BY-4.0\nattribution: Test Person\n');
    const r1 = await builder.buildPack({ dir, onProgress: () => {} });
    assert.equal(r1.pack.name, 'mypack');
    assert.equal(r1.pack.items.length, 2);
    const ding = r1.pack.items.find((i) => i.id === 'ding')!;
    assert.equal(ding.kind, 'sfx');
    assert.match(ding.description, /TODO/);
    const bruh = r1.pack.items.find((i) => i.id === 'bruh')!;
    assert.equal(bruh.kind, 'sticker');
    assert.equal(bruh.files.length, 2);
    assert.equal(bruh.files.find((f) => f.role === 'main')!.format, 'webm');
    assert.ok(r1.warnings.some((w) => w.includes('placeholder')));
    assert.ok(r1.warnings.some((w) => w.includes('unverified')));
    const before = readFileSync(join(dir, 'pack.json'), 'utf8');
    const r2 = await builder.buildPack({ dir, onProgress: () => {} });
    assert.deepEqual([r2.added, r2.updated, r2.removed], [[], [], []]);
    // `created`/`added` dates are stable, so pack.json is byte-identical.
    assert.equal(readFileSync(join(dir, 'pack.json'), 'utf8'), before);
  });

  test('schema rejects path traversal and duplicate ids', async () => {
    const { PackSchema } = await import('../src/pack/schema.ts');
    const p = JSON.parse(readFileSync(join(STARTER, 'pack.json'), 'utf8'));
    p.items[0].files[0].path = '../../etc/passwd';
    assert.equal(PackSchema.safeParse(p).success, false);
    const q = JSON.parse(readFileSync(join(STARTER, 'pack.json'), 'utf8'));
    q.items[1].id = q.items[0].id;
    assert.equal(PackSchema.safeParse(q).success, false);
  });
});

describe('install, search, fetch', () => {
  test('lazy install by registry name falls through a dead mirror', async () => {
    const r = await lib.installPack('starter', { lazy: true, onProgress: () => {} });
    assert.equal(r.status, 'installed');
    assert.equal(r.mode, 'lazy');
    assert.equal(r.items, 31);
    assert.ok(requests.some((u) => u.startsWith('/dead/')), 'tried the dead mirror');
    const p = lib.getInstalled('starter')!;
    assert.ok(existsSync(join(p.dir, 'pack.json')));
    assert.equal(existsSync(join(p.dir, 'media')), false, 'no media yet');
    assert.equal(readdirSync(join(p.dir, 'thumbs')).length, 31);
  });

  test('search: keyword, Hindi/Hinglish, filters', async () => {
    const c = cat.getCatalog();
    assert.equal(c.size, 31);
    const s1 = await c.search('jugaad', filters(), 'keyword');
    assert.equal(s1.results[0]!.id, 'pack:starter/jugaad-safal');
    const s2 = await c.search('arre bhai', filters({ kinds: ['sticker'] }), 'keyword');
    assert.equal(s2.results[0]!.id, 'pack:starter/arre-bhai-sticker');
    assert.equal(s2.results[0]!.transparent, true);
    assert.equal(s2.results[0]!.source, 'pack');
    assert.equal(s2.results[0]!.downloaded, false);
    const sfx = c.browse(filters({ kinds: ['sfx'], length: 'short' }));
    assert.ok(sfx.length >= 8 && sfx.every((r) => r.kind === 'sfx' && (r.duration ?? 99) < 5));
    const hi = c.browse(filters({ language: 'hi' }));
    assert.ok(hi.length > 0 && hi.every((r) => !r.language || r.language === 'hi'));
    const awk = await c.search('awkward silence', filters(), 'keyword');
    assert.ok(awk.results.slice(0, 3).some((r) => r.id === 'pack:starter/awkward-silence-crickets'));
  });

  test('trending is curated (featured first) and similar works without a model', async () => {
    const c = cat.getCatalog();
    const t = c.trending(filters({ limit: 5 }));
    assert.ok(t.every((r) => getFeatured(r.id) !== undefined));
    const sim = await c.similar('pack:starter/arre-bhai-sticker', filters({ limit: 5 }));
    assert.equal(sim.method, 'tags');
    assert.ok(sim.results.length > 0);
  });

  test('fetch_clip lazily downloads, verifies and copies into a Remotion public dir', async () => {
    const dest = join(TMP, 'proj', 'public', 'memes');
    const r = await clips.fetchClip({ id: 'pack:starter/jugaad-safal', destDir: dest });
    assert.equal(r.path, join(dest, 'jugaad-safal.mp4'));
    assert.ok(existsSync(r.path));
    assert.match(r.remotion!, /staticFile\('memes\/jugaad-safal\.mp4'\)/);
    assert.match(r.remotion!, /OffthreadVideo/);
    assert.equal(r.license, 'CC0-1.0');
    const p = lib.getInstalled('starter')!;
    assert.ok(existsSync(join(p.dir, 'media', 'clips', 'jugaad-safal.mp4')), 'cached in library');
    const s = await clips.fetchClip({ id: 'starter/ding-correct', destDir: dest, filename: 'ding' });
    assert.match(s.remotion!, /<Audio src=\{staticFile\('memes\/ding\.mp3'\)\}/);
  });

  test('fetch_clip converts formats and applies quick edits', async () => {
    const dest = join(TMP, 'proj2');
    const r = await clips.fetchClip({ id: 'pack:starter/dhol-beat-drop', destDir: dest, format: 'wav', prep: { end: 1 } });
    assert.equal(r.format, 'wav');
    assert.ok(Math.abs((r.duration ?? 0) - 1) < 0.1, `duration ${r.duration}`);
    assert.ok(r.notes.some((n) => n.includes('converted')));
  });

  test('prepare_clip keys the green-screen clip to VP9 alpha', async () => {
    const out = join(TMP, 'proj', 'public', 'memes', 'wow.webm');
    const r = await clips.prepareClip({ id: 'pack:starter/wow-pop-greenscreen', chromaKey: 'auto', output: out });
    assert.equal(r.format, 'webm');
    assert.equal(r.info.hasAlpha, true);
    assert.ok(r.keyColor);
  });

  test('preview: contact sheet, waveform, thumbnail for undownloaded items', async () => {
    const v = await clips.previewClip('pack:starter/arre-bhai-sticker');
    assert.equal(v.mimeType, 'image/png'); // lazy → thumbnail (png for alpha)
    assert.match(v.caption, /thumbnail/);
    const a = await clips.previewClip('pack:starter/crickets');
    assert.equal(a.mimeType, 'image/png');
    assert.match(a.caption, /waveform/);
    const c = await clips.previewClip('pack:starter/jugaad-safal');
    assert.equal(c.mimeType, 'image/jpeg');
    assert.ok(Buffer.from(c.data, 'base64').length > 1000);
  });
});

function getFeatured(id: string): number | undefined {
  return cat.getCatalog().get(id)?.item.featured;
}

describe('integrity, takedowns, updates', () => {
  test('a tampered mirror is rejected by sha256', async () => {
    const p = lib.getInstalled('starter')!;
    const item = p.pack.items.find((i) => i.id === 'bass-boom')!;
    const { fetchFile } = await import('../src/pack/hosts.ts');
    await assert.rejects(fetchFile([{ type: 'http', base: `${base}/evil/` }], item.files[0]!.path, join(TMP, 'x.mp3'), item.files[0]!.sha256), /sha256 mismatch/);
    assert.equal(existsSync(join(TMP, 'x.mp3')), false);
  });

  test('a pack.json that does not match the registry hash is refused', async () => {
    writeRegistry([{ ...starterEntry, name: 'starter', pack_sha256: 'f'.repeat(64) }]);
    await remote.loadRegistry(true);
    await assert.rejects(lib.installPack('starter', { force: true, onProgress: () => {} }), /sha256 mismatch/);
    writeRegistry([starterEntry]);
    await remote.loadRegistry(true);
  });

  test('verify detects corruption and repair re-fetches', async () => {
    const p = lib.getInstalled('starter')!;
    const f = join(p.dir, 'media', 'clips', 'jugaad-safal.mp4');
    writeFileSync(f, 'garbage');
    const r1 = await lib.verifyPack('starter');
    assert.deepEqual(r1.corrupt, ['media/clips/jugaad-safal.mp4']);
    assert.equal(r1.healthy, false);
    const r2 = await lib.verifyPack('starter', { repair: true });
    assert.deepEqual(r2.repaired, ['media/clips/jugaad-safal.mp4']);
    assert.equal(r2.healthy, true);
  });

  test('blocklisted items vanish from search, refuse fetch and are purged', async () => {
    writeFileSync(process.env.GREP_MEME_PACKS_BLOCKLIST!, JSON.stringify({ format: 1, entries: [{ pack: 'starter', item: 'jugaad-safal', reason: 'test takedown' }] }));
    await remote.refreshBlocklist(true);
    const c = cat.getCatalog();
    const s = await c.search('jugaad safal', filters(), 'keyword');
    assert.ok(!s.results.some((r) => r.id === 'pack:starter/jugaad-safal'));
    await assert.rejects(clips.fetchClip({ id: 'pack:starter/jugaad-safal' }), /blocklisted|unavailable/);
    const v = await lib.verifyPack('starter');
    assert.deepEqual(v.purged_blocked, ['jugaad-safal']);
    assert.equal(existsSync(join(lib.getInstalled('starter')!.dir, 'media', 'clips', 'jugaad-safal.mp4')), false);
    // Hash-based block also catches re-uploads under another name.
    const item = lib.getInstalled('starter')!.pack.items.find((i) => i.id === 'crickets')!;
    writeFileSync(process.env.GREP_MEME_PACKS_BLOCKLIST!, JSON.stringify({ format: 1, entries: [{ sha256: item.files[0]!.sha256, reason: 'hash block' }] }));
    await remote.refreshBlocklist(true);
    assert.ok(remote.blocklist().item('someone-elses-pack', 'renamed', [item.files[0]!.sha256]));
    writeFileSync(process.env.GREP_MEME_PACKS_BLOCKLIST!, JSON.stringify({ format: 1, entries: [] }));
    await remote.refreshBlocklist(true);
  });

  test('update installs a newer registry version and reuses unchanged files', async () => {
    // Make v1.0.1: same media, edited description.
    const v2 = join(TMP, 'v2');
    cpSync(STARTER, v2, { recursive: true });
    const pj = JSON.parse(readFileSync(join(v2, 'pack.json'), 'utf8'));
    pj.version = '1.0.1';
    pj.items[0].description += ' (updated)';
    const raw = JSON.stringify(pj, null, 2) + '\n';
    writeFileSync(join(v2, 'pack.json'), raw);
    writeRegistry([{ ...starterEntry, version: '1.0.1', pack_sha256: sha(raw), sources: [{ type: 'http', base: `${base}/v2/` }] }]);
    await remote.loadRegistry(true);
    const dry = await lib.updatePacks(undefined, true);
    assert.equal(dry[0]!.action, 'updated');
    assert.equal(lib.getInstalled('starter')!.pack.version, '1.0.0');
    const before = requests.length;
    const r = await lib.updatePacks();
    assert.equal(r[0]!.action, 'updated');
    const p = lib.getInstalled('starter')!;
    assert.equal(p.pack.version, '1.0.1');
    assert.equal(p.meta.mode, 'lazy');
    // Only the thumbnail purged by the earlier takedown test may be fetched again (it's unblocked now).
    const fetched = requests.slice(before).filter((u) => u.startsWith('/v2/') && u !== '/v2/pack.json' && u !== '/v2/thumbs/jugaad-safal.jpg');
    assert.equal(fetched.length, 0, `re-used every file, fetched: ${fetched.join(', ')}`);
    assert.ok(existsSync(join(p.dir, 'media', 'sfx', 'ding-correct.mp3')), 'previously fetched media kept');
  });

  test('archive round trip: build .tar.gz, install from it (full)', async () => {
    const a = await builder.archivePack(STARTER, join(TMP, 'starter.tar.gz'));
    assert.match(a.sha256, /^[a-f0-9]{64}$/);
    await lib.removePack('starter');
    assert.equal(lib.getInstalled('starter'), undefined);
    const r = await lib.installPack(a.path, { onProgress: () => {} });
    assert.equal(r.mode, 'full');
    assert.equal(r.version, '1.0.0');
    const v = await lib.verifyPack('starter');
    assert.equal(v.healthy, true);
    assert.equal(v.checked, 31 * 2 + 0, `checked ${v.checked}`); // 31 media + 31 thumbs
  });

  test('install from a local folder and remove', async () => {
    await lib.removePack('starter');
    const r = await lib.installPack(STARTER, { onProgress: () => {} });
    assert.equal(r.status, 'installed');
    assert.equal(r.downloaded_files, 62);
    await assert.rejects(lib.removePack('nope'), /not installed/);
  });
});

describe('MCP server', () => {
  test('lists tools and answers search_clips over an in-memory transport', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { createServer: create } = await import('../src/server.ts');
    const [a, b] = InMemoryTransport.createLinkedPair();
    const srv = create();
    await srv.connect(a);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(b);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    for (const t of ['search_clips', 'semantic_search', 'similar_clips', 'trending_clips', 'get_clip', 'fetch_clip', 'list_packs', 'install_pack', 'remove_pack', 'preview_clip', 'prepare_clip', 'update_packs']) {
      assert.ok(tools.includes(t), `tool ${t}`);
    }
    const res = (await client.callTool({ name: 'search_clips', arguments: { query: 'ba dum tss', mode: 'keyword', limit: 3 } })) as { content: { text: string }[] };
    const body = JSON.parse(res.content[0]!.text);
    assert.equal(body.results[0].id, 'pack:starter/ba-dum-tss');
    assert.equal(body.results[0].rights, 'original');
    const prev = (await client.callTool({ name: 'preview_clip', arguments: { id: 'pack:starter/wait-what-dramatic-zoom' } })) as { content: { type: string }[] };
    assert.equal(prev.content[0]!.type, 'image');
    const lp = (await client.callTool({ name: 'list_packs', arguments: {} })) as { content: { text: string }[] };
    assert.equal(JSON.parse(lp.content[0]!.text).installed[0].name, 'starter');
    await client.close();
  });
});

describe('repository consistency', () => {
  test('bundled registry entry for starter matches starter/pack/pack.json', async () => {
    const reg = JSON.parse(readFileSync(join(ROOT, 'registry', 'registry.json'), 'utf8'));
    const { RegistrySchema, BlocklistSchema } = await import('../src/pack/schema.ts');
    assert.ok(RegistrySchema.safeParse(reg).success);
    assert.ok(BlocklistSchema.safeParse(JSON.parse(readFileSync(join(ROOT, 'registry', 'blocklist.json'), 'utf8'))).success);
    const entry = reg.packs.find((p: { name: string }) => p.name === 'starter');
    const pj = JSON.parse(readFileSync(join(STARTER, 'pack.json'), 'utf8'));
    assert.equal(entry.pack_sha256, sha(readFileSync(join(STARTER, 'pack.json'))), 'run: grep-meme-packs registry-entry starter/pack --http … --registry registry/registry.json --recommended');
    assert.equal(entry.version, pj.version);
    assert.equal(entry.items, pj.items.length);
  });

  // They move to a new version only after it is on npm, so they may be behind the package but never ahead of it.
  test('the plugin and .mcp.json name an exact version that is not newer than the package', async () => {
    const { compareVersions } = await import('../src/util.ts');
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const plugin = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
    const mcp = JSON.parse(readFileSync(join(ROOT, '.mcp.json'), 'utf8'));
    assert.equal(plugin.name, 'grep-meme-packs');
    const pin = mcp.mcpServers['grep-meme-packs'].args.map((a: string) => /^grep-meme-packs@(\d+\.\d+\.\d+)$/.exec(a)?.[1]).find(Boolean);
    assert.ok(pin, '.mcp.json names an exact version');
    assert.ok(compareVersions(pin, plugin.version) <= 0, `.mcp.json starts ${pin}, but the plugin is ${plugin.version}`);
    assert.ok(compareVersions(plugin.version, pkg.version) <= 0, `the plugin is ${plugin.version}, but the package is ${pkg.version}`);
  });
});

describe('local-only packs', () => {
  test('third-party local packs cannot be published or registered', async () => {
    const { isLocalOnly, registryEntry } = await import('../src/pack/publish.ts');
    assert.equal(isLocalOnly({ name: 'meme-templates-local', license: 'LicenseRef-third-party-unverified' }), true);
    assert.equal(isLocalOnly({ name: 'x', license: 'LicenseRef-third-party-unverified' }), true);
    assert.equal(isLocalOnly({ name: 'starter', license: 'CC0-1.0' }), false);
    const pj = JSON.parse(readFileSync(join(STARTER, 'pack.json'), 'utf8'));
    assert.throws(() => registryEntry({ ...pj, name: 'clips-local' }, 'a'.repeat(64), 1, [{ type: 'http', base: 'https://x/' }]), /local-only/);
  });
});

describe('snippets', () => {
  test('hyperframes src is project-relative, never a ../../ path from the server cwd', async () => {
    const { hyperframesSrc } = await import('../src/clips.ts');
    assert.equal(hyperframesSrc('/home/u/proj/public/memes/a.mp4', '/somewhere/else'), 'public/memes/a.mp4');
    assert.equal(hyperframesSrc('/home/u/proj/assets/a.mp4', '/home/u/proj'), 'assets/a.mp4');
    assert.equal(hyperframesSrc('/tmp/out/a.mp4', '/home/u/proj'), '/tmp/out/a.mp4');
  });
});

describe('robustness (review fixes)', () => {
  test('mapLimit stops on the first error and waits for running jobs before throwing', async () => {
    const { mapLimit } = await import('../src/util.ts');
    let running = 0;
    let started = 0;
    await assert.rejects(
      mapLimit([1, 2, 3, 4, 5, 6, 7, 8], 2, async (n) => {
        started++;
        running++;
        await new Promise((r) => setTimeout(r, n === 1 ? 5 : 30));
        running--;
        if (n === 1) throw new Error('boom');
        return n;
      }),
      /boom/,
    );
    assert.equal(running, 0, 'no job still running when mapLimit rejects');
    assert.ok(started <= 3, `stopped handing out jobs (started ${started})`);
  });

  test('compareVersions: pre-releases sort before the release, build metadata ignored', async () => {
    const { compareVersions } = await import('../src/util.ts');
    assert.equal(compareVersions('1.0.0', '1.0.0-beta'), 1);
    assert.equal(compareVersions('1.0.0-beta', '1.0.0'), -1);
    assert.equal(compareVersions('1.0.0+build5', '1.0.0'), 0);
    assert.equal(compareVersions('1.10.0', '1.9.3'), 1);
    assert.equal(compareVersions('1.0.0-alpha', '1.0.0-beta'), -1);
    assert.equal(compareVersions('1.0.0-rc.2', '1.0.0-rc.10'), -1);
  });

  test('a failed install reports the real error and leaves no staging dir behind', async () => {
    const bad = join(TMP, 'bad-starter');
    cpSync(STARTER, bad, { recursive: true });
    // Its own name, so nothing can be reused from the installed starter: the bad file must be read.
    const pj = JSON.parse(readFileSync(join(bad, 'pack.json'), 'utf8'));
    writeFileSync(join(bad, 'pack.json'), JSON.stringify({ ...pj, name: 'badstarter' }));
    const f = join(bad, 'media', 'clips', 'arre-bhai-dhol.mp4');
    writeFileSync(f, Buffer.concat([readFileSync(f), Buffer.from('x')]));
    const libDir = join(process.env.GREP_MEME_HOME!, 'packs');
    for (let i = 0; i < 3; i++) await assert.rejects(lib.installPack(bad, { force: true, onProgress: () => {} }), /sha256 mismatch|Could not fetch/);
    assert.deepEqual(readdirSync(libDir).filter((n) => n.startsWith('.tmp-')), []);
  });

  test('installs and removals by another process are picked up (no stale catalog)', async () => {
    const { execFileSync } = await import('node:child_process');
    const dir = join(TMP, 'xproc');
    cpSync(join(TMP, 'mypack'), dir, { recursive: true });
    writeFileSync(join(dir, 'pack.yaml'), 'name: xproc\nversion: 0.1.0\nlicense: CC0-1.0\n');
    await builder.buildPack({ dir, onProgress: () => {} });
    cat.getCatalog(); // warm the in-process view first
    const cli = (...args: string[]) => execFileSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), ...args], { env: process.env, stdio: 'pipe' });
    cli('install', dir);
    await new Promise((r) => setTimeout(r, 1100));
    assert.ok(lib.listInstalled().some((p) => p.name === 'xproc'), 'sees the CLI install');
    assert.ok(cat.getCatalog().get('pack:xproc/ding'), 'catalog rebuilt');
    cli('remove', 'xproc');
    await new Promise((r) => setTimeout(r, 1100));
    assert.ok(!lib.listInstalled().some((p) => p.name === 'xproc'), 'sees the CLI remove');
    assert.equal(cat.getCatalog().get('pack:xproc/ding'), undefined);
  });

  test('install --items on an unchanged lazy install fetches just those items', async () => {
    const dir = join(TMP, 'lazyitems');
    cpSync(join(TMP, 'mypack'), dir, { recursive: true });
    writeFileSync(join(dir, 'pack.yaml'), 'name: lazyitems\nversion: 0.1.0\nlicense: CC0-1.0\n');
    await builder.buildPack({ dir, onProgress: () => {} });
    await lib.installPack(dir, { lazy: true, onProgress: () => {} });
    const p = lib.getInstalled('lazyitems')!;
    const ding = p.pack.items.find((i) => i.id === 'ding')!;
    assert.equal(existsSync(lib.filePath(p, ding.files[0]!.path)), false);
    const r = await lib.installPack(dir, { items: ['ding'], onProgress: () => {} });
    assert.equal(r.status, 'unchanged');
    assert.equal(r.downloaded_files, 1);
    assert.ok(existsSync(lib.filePath(p, ding.files[0]!.path)));
    await lib.removePack('lazyitems');
  });

  /** A process id that belonged to a program which has ended. */
  const deadPid = async () => (await import('node:child_process')).spawnSync(process.execPath, ['-e', '']).pid;

  test('cleaning up leaves the install of a running program alone, however long it takes', async () => {
    const { execFileSync } = await import('node:child_process');
    const libDir = join(process.env.GREP_MEME_HOME!, 'packs');
    const [running, dead] = [`.tmp-${process.pid}-aaaaaa`, `.tmp-${await deadPid()}-bbbbbb`];
    const old = new Date(Date.now() - 5 * 3600_000);
    for (const n of [running, dead]) {
      mkdirSync(join(libDir, n, 'stage'), { recursive: true });
      utimesSync(join(libDir, n), old, old);
    }
    execFileSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), 'list'], { env: process.env, stdio: 'pipe' });
    assert.deepEqual([existsSync(join(libDir, running)), existsSync(join(libDir, dead))], [true, false]);
    rmSync(join(libDir, running), { recursive: true });
  });

  test('an install whose folder was damaged keeps the pack that is there', async () => {
    const libDir = join(process.env.GREP_MEME_HOME!, 'packs');
    await lib.removePack('starter');
    await lib.installPack(STARTER, { lazy: true, onProgress: () => {} });
    const damage = (m: string) => {
      if (!/\d+\/\d+ files/.test(m)) return;
      for (const n of readdirSync(libDir).filter((x) => x.startsWith('.tmp-'))) rmSync(join(libDir, n, 'stage', 'pack.json'), { force: true });
    };
    await assert.rejects(lib.installPack(STARTER, { force: true, onProgress: damage }), /nothing was changed/);
    assert.ok(existsSync(join(libDir, 'starter', 'pack.json')));
    assert.ok(lib.getInstalled('starter'));
  });

  test('the lock of a crashed program does not hold up the next one', async () => {
    const lock = join(process.env.GREP_MEME_HOME!, 'packs', '.lock-starter');
    mkdirSync(lock);
    writeFileSync(join(lock, 'pid'), String(await deadPid()));
    const t = Date.now();
    await lib.installPack(STARTER, { force: true, onProgress: () => {} });
    assert.ok(Date.now() - t < 20_000);
    assert.equal(existsSync(lock), false);
  });
});
