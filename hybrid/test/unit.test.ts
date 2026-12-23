import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.GREP_MEME_HOME = mkdtempSync(join(tmpdir(), 'grep-meme-test-'));
process.env.GREP_MEME_QUIET = '1';
const here = dirname(fileURLToPath(import.meta.url));

const { IndexEntrySchema } = await import('../src/index/schema.ts');
const { parseMyinstants } = await import('../src/providers/myinstants.ts');
const { normalizeEntry, findDuplicates, validateDir, toYaml } = await import('../src/contrib/index.ts');
const { env } = await import('../src/config.ts');
const { redact, slugify, overlap } = await import('../src/util.ts');
const { pickVariant } = await import('../src/media/fetch.ts');
const { scoreCandidate } = await import('../src/providers/youtube.ts');

test('bundled index is valid', () => {
  const r = validateDir(join(here, '..', 'index'));
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors, null, 2));
  assert.ok(r.valid >= 100, `expected 100+ entries, got ${r.valid}`);
});

test('schema rejects entries without a source', () => {
  const r = IndexEntrySchema.safeParse({ id: 'x-y', title: 'Hello', kind: 'clip', description: 'a description here', tags: ['a'], source: {} });
  assert.equal(r.success, false);
});

test('schema rejects end <= start', () => {
  const r = IndexEntrySchema.safeParse({ id: 'x-y', title: 'Hello', kind: 'clip', description: 'a description here', tags: ['a'], source: { url: 'https://youtu.be/abcdefghijk', start: 5, end: 2 } });
  assert.equal(r.success, false);
});

test('normalizeEntry derives id, lowercases tags, round-trips through YAML', async () => {
  const e = normalizeEntry({ title: 'Kya Baat Hai!', kind: 'sfx', description: 'Praise sound for great moments', tags: ['Praise', 'praise', ' Hindi '], region: 'in', source: { search: 'kya baat hai sound', green_screen: false } });
  assert.equal(e.id, 'kya-baat-hai');
  assert.deepEqual(e.tags, ['praise', 'hindi']);
  assert.equal(e.region, 'IN');
  const { parse } = await import('yaml');
  assert.deepEqual(IndexEntrySchema.parse(parse(toYaml(e))), e);
});

test('duplicate detection catches same id and near-identical quotes', () => {
  const a = normalizeEntry({ title: 'Kuch toh gadbad hai', quote: 'Daya kuch toh gadbad hai', kind: 'clip', description: 'suspicious detective moment', tags: ['cid'], source: { search: 'q one', green_screen: false } });
  const b = normalizeEntry({ id: 'other-id', title: 'Kuch toh gadbad hai Daya', quote: 'Daya, kuch toh gadbad hai', kind: 'clip', description: 'same meme again', tags: ['cid'], source: { search: 'q two', green_screen: false } });
  assert.equal(findDuplicates(b, [a])[0]?.why, 'near-identical title/quote');
  assert.equal(findDuplicates(a, [a])[0]?.why, 'same id');
});

test('validateDir flags filename/id mismatch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gm-idx-'));
  mkdirSync(join(dir, 'sfx'));
  const e = normalizeEntry({ title: 'Bonk test', kind: 'sfx', description: 'cartoon bonk sound', tags: ['bonk'], source: { search: 'bonk', green_screen: false } });
  writeFileSync(join(dir, 'sfx', 'wrong-name.yaml'), toYaml(e));
  const r = validateDir(dir);
  assert.match(r.errors[0]!.message, /filename must be bonk-test\.yaml/);
});

test('myinstants parser extracts title, mp3 and page url', () => {
  const html = readFileSync(join(here, 'fixtures', 'myinstants-search.html'), 'utf8');
  const r = parseMyinstants(html);
  assert.equal(r.length, 3);
  assert.equal(r[0]!.id, 'myinstants:bruh');
  assert.equal(r[0]!.title, 'BRUH');
  assert.equal(r[0]!.media[0]!.url, 'https://www.myinstants.com/media/sounds/movie_1.mp3');
  assert.equal(r[0]!.pageUrl, 'https://www.myinstants.com/en/instant/bruh/');
  assert.equal(r[1]!.kind, 'sfx');
});

test('env() ignores unexpanded ${VAR} placeholders', () => {
  process.env.GM_TEST_KEY = '${KLIPY_API_KEY}';
  assert.equal(env('GM_TEST_KEY'), undefined);
  process.env.GM_TEST_KEY = 'abc';
  assert.equal(env('GM_TEST_KEY'), 'abc');
});

test('redact hides api keys in urls', () => {
  assert.equal(redact('https://api.giphy.com/v1/gifs/search?api_key=SECRET&q=x'), 'https://api.giphy.com/v1/gifs/search?api_key=***&q=x');
  assert.equal(redact('https://api.klipy.com/api/v1/SECRETKEY/gifs/search?q=x'), 'https://api.klipy.com/api/v1/***/gifs/search?q=x');
  assert.equal(redact('https://freesound.org/apiv2/search/?query=a&token=T0K'), 'https://freesound.org/apiv2/search/?query=a&token=***');
});

test('slugify and overlap', () => {
  assert.equal(slugify("Ight, imma head out!"), 'ight-imma-head-out');
  assert.ok(overlap('kuch toh gadbad hai', 'CID - Nahi nahi yaha kuch toh gadbad hai meme template') >= 0.75);
});

test('pickVariant prefers alpha-capable sources for stickers and mp3 for sfx', () => {
  const media = [
    { url: 'a.mp4', format: 'mp4', quality: 'hd' },
    { url: 'a.gif', format: 'gif', quality: 'hd' },
    { url: 'a.webp', format: 'webp', quality: 'hd' },
  ];
  assert.equal(pickVariant(media, 'webm', 'sticker')?.format, 'webp');
  assert.equal(pickVariant(media, 'mp4', 'gif')?.format, 'mp4');
  assert.equal(pickVariant([{ url: 'x.ogg', format: 'ogg' }, { url: 'x.mp3', format: 'mp3' }], 'mp3', 'sfx')?.format, 'mp3');
});

test('YouTube candidate scoring prefers short templates over compilations', () => {
  const intent = { title: 'Kuch toh gadbad hai, Daya', quote: 'Daya, kuch toh gadbad hai', tags: ['cid'], kind: 'clip' as const };
  const good = scoreCandidate({ id: 'a', url: '', thumbnail: '', title: 'Kuch To Gadbad Hai Meme Template', duration: 5 }, intent);
  const bad = scoreCandidate({ id: 'b', url: '', thumbnail: '', title: 'CID full episode 1234 kuch toh gadbad hai', duration: 2400 }, intent);
  const unrelated = scoreCandidate({ id: 'c', url: '', thumbnail: '', title: 'Mahatma Gandhi meme template', duration: 11 }, intent);
  assert.ok(good > bad && good > unrelated, `${good} ${bad} ${unrelated}`);
});

test('klipy mapping handles gif, clip and meme shapes (from docs.klipy.com examples)', async () => {
  const { toResult } = await import('../src/providers/klipy.ts');
  const gif = toResult({ id: 1, slug: 'hello-hi-662', title: 'Hello', file: {
    hd: { gif: { url: 'https://static.klipy.com/a.gif', width: 498, height: 498, size: 4001918 }, mp4: { url: 'https://static.klipy.com/a.mp4', width: 498, height: 498, size: 119294 }, webp: { url: 'https://static.klipy.com/a.webp', width: 498, height: 498 } },
    sm: { webp: { url: 'https://static.klipy.com/s.webp', width: 220, height: 220 } },
  } }, 'gifs')!;
  assert.equal(gif.id, 'klipy:gifs:hello-hi-662');
  assert.equal(gif.kind, 'gif');
  assert.equal(gif.media[0]!.quality, 'hd');
  assert.equal(gif.previewUrl, 'https://static.klipy.com/s.webp');
  assert.equal(gif.width, 498);
  const clip = toResult({ slug: 'they-love-me-spider-man', title: 'They love me - Spider-man', url: 'https://klipy.com/clips/they-love-me-spider-man', type: 'clip',
    file: { mp4: 'https://static.klipy.com/c.mp4', gif: 'https://static.klipy.com/c.gif' }, file_meta: { mp4: { width: 1280, height: 592 } } }, 'clips')!;
  assert.equal(clip.kind, 'clip');
  assert.equal(clip.width, 1280);
  assert.equal(clip.hasAudio, true);
  const meme = toResult({ slug: '3-am', title: '3 Am Video Game Meme', type: 'static-meme', file: { hd: { png: { url: 'https://static.klipy.com/m.png', width: 498, height: 467 } } } }, 'memes')!;
  assert.equal(meme.kind, 'image');
  assert.equal(toResult({ slug: 'ad-1', type: 'ad', file: {} }, 'gifs'), undefined);
});

test('mergeResults: best guesses from the index take turns with live results', async () => {
  const { mergeResults } = await import('../src/engine.ts');
  const mk = (id: string, confidence?: 'high' | 'low') => ({ id, kind: 'clip', title: id, source: id.split(':')[0], confidence }) as never;
  const index = [mk('index:strong', 'high'), mk('index:loose1', 'low'), mk('index:loose2', 'low')];
  const live = [[mk('youtube:a'), mk('youtube:b')], [mk('myinstants:c')]];
  const ids = (limit: number, l = live) => mergeResults(index, l, limit).map((r: { id: string }) => r.id);
  assert.deepEqual(ids(10), ['index:strong', 'index:loose1', 'youtube:a', 'myinstants:c', 'index:loose2', 'youtube:b']);
  assert.deepEqual(ids(3), ['index:strong', 'index:loose1', 'youtube:a']);
  assert.deepEqual(ids(5, []), ['index:strong', 'index:loose1', 'index:loose2']);
  // The index can't read Korean: its best guesses are random, so they wait.
  assert.deepEqual(mergeResults(index, live, 10, '고양이 밈').map((r: { id: string }) => r.id), ['index:strong', 'youtube:a', 'myinstants:c', 'youtube:b', 'index:loose1', 'index:loose2']);
});

test('overlap: short tokens do not prefix-match longer words ("chi" is not "child")', () => {
  assert.equal(overlap('chi chi wow wow', 'Soldier protecting sleeping child'), 0);
  assert.equal(overlap('chi chi wow wow', 'Chi Chi Wow Nice | Meme Template'), 1);
  assert.ok(overlap('gadbad', 'gadbadi ho gayi') > 0, 'long-token prefix matches still count');
  assert.deepEqual([overlap('cat', 'Cats vibing'), overlap('dogs', 'dog dancing'), overlap('chi', 'child')], [1, 1, 0]);
});

test('mergeResults with a query: off-topic live results drop below loose index hits', async () => {
  const { mergeResults, liveMatches } = await import('../src/engine.ts');
  const mk = (id: string, title: string, confidence?: 'high' | 'low') => ({ id, kind: 'clip', title, tags: [], source: id.split(':')[0], confidence }) as never;
  const index = [mk('index:loose', 'Rajinikanth mind it', 'low')];
  const live = [
    [mk('imgflip:1', 'Soldier protecting sleeping child'), mk('imgflip:2', 'Chi wow template')],
    [mk('myinstants:3', 'Groan Tube 1'), mk('myinstants:4', 'chi chi')],
    [mk('klipy:5', 'Happy dance')], // tag-matched GIF APIs are never judged by title
  ];
  assert.equal(liveMatches(mk('klipy:x', 'unrelated'), 'chi wow'), true);
  const ids = mergeResults(index, live, 10, 'chi chi wow wow').map((r: { id: string }) => r.id);
  assert.deepEqual(ids, ['index:loose', 'imgflip:2', 'myinstants:4', 'klipy:5', 'imgflip:1', 'myinstants:3']);
  // A title in another script or in other words can still be the right one.
  for (const [query, title] of [['고양이', '고양이 밈'], ['кот', 'кот танцует'], ['muyaho', '무야호 원본'], ['表情包', 'cat dancing']]) assert.equal(liveMatches(mk('myinstants:x', title!), query!), true, query);
  assert.equal(liveMatches(mk('youtube:x', 'CID gadbad'), 'something is fishy'), true);
});

test('safeFileName keeps fetch output inside dest_dir', async () => {
  const { safeFileName } = await import('../src/media/fetch.ts');
  // Separators become "_" and leading dots go, so join(destDir, name) can never leave destDir.
  assert.deepEqual(safeFileName('../../etc/evil.mp4'), ['_.._etc_evil', '.mp4']);
  assert.deepEqual(safeFileName('sub\\dir/x.mp4'), ['sub_dir_x', '.mp4']);
  assert.deepEqual(safeFileName('chi.v2'), ['chi', '.v2']);
  assert.deepEqual(safeFileName('wow'), ['wow', '']);
  assert.deepEqual(safeFileName('..'), ['meme', '']);
});

test('alphaFromStream: pal8 / GIF need sampling, plain yuv420p is opaque', async () => {
  const { alphaFromStream } = await import('../src/media/probe.ts');
  assert.equal(alphaFromStream('h264', 'yuv420p'), 'no');
  assert.equal(alphaFromStream('h264', 'gray'), 'no');
  assert.equal(alphaFromStream('vp9', 'yuv420p', '1'), 'yes');
  assert.equal(alphaFromStream('prores', 'yuva444p10le'), 'yes');
  assert.equal(alphaFromStream('gif', 'bgra'), 'sample');
  assert.equal(alphaFromStream('png', 'pal8'), 'sample');
  assert.equal(alphaFromStream('png', 'rgb24'), 'no');
});

test('writeFileAtomic replaces the file and leaves no temp files', async () => {
  const { writeFileAtomic } = await import('../src/util.ts');
  const { readdirSync } = await import('node:fs');
  const d = mkdtempSync(join(tmpdir(), 'gm-atomic-'));
  const f = join(d, 'x.json');
  writeFileAtomic(f, '{"a":1}');
  writeFileAtomic(f, '{"a":2}');
  assert.equal(readFileSync(f, 'utf8'), '{"a":2}');
  assert.deepEqual(readdirSync(d), ['x.json']);
});

test('index search: kind filter applies before the weak-result cutoff ("cid daya" sfx)', async () => {
  const { getLocalSearch } = await import('../src/search/local.ts');
  const r = await getLocalSearch().search({ query: 'cid daya', kinds: ['sfx'], limit: 5, safe: true }, 'keyword');
  assert.ok(r.some((x) => x.id === 'index:cid-background-music'), JSON.stringify(r.map((x) => x.id)));
  assert.ok(r.every((x) => x.kind === 'sfx'));
});

test('normalizeEntry: non-Latin titles get a unique id instead of failing or colliding on "meme"', () => {
  const mk = (title: string) => normalizeEntry({ title, kind: 'clip', description: 'a reaction clip for testing', tags: ['test'], source: { search: 'test query', green_screen: false } });
  const a = mk('வடிவேலு ரியாக்ஷன்');
  const b = mk('மற்றொரு மீம்');
  assert.match(a.id, /^meme-[0-9a-f]{8}$/);
  assert.notEqual(a.id, b.id);
  assert.match(mk('कुछ तो गड़बड़ है').id, /^[a-z0-9-]+$/);
});

test('walkYaml skips a dangling symlink instead of breaking every search', async () => {
  const { walkYaml } = await import('../src/index/load.ts');
  const { symlinkSync } = await import('node:fs');
  const d = mkdtempSync(join(tmpdir(), 'gm-walk-'));
  writeFileSync(join(d, 'ok.yaml'), 'id: x\n');
  symlinkSync(join(d, 'missing.yaml'), join(d, 'dangling.yaml'));
  assert.deepEqual(walkYaml(d).map((p) => p.split('/').pop()), ['ok.yaml']);
});

test('CLI rejects non-numeric options and a bad GREP_MEME_TIMEOUT_MS falls back to the default', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = join(here, '..', 'src', 'cli.ts');
  const r = spawnSync(process.execPath, [cli, 'search', 'bruh', '--limit', 'abc', '--source', 'index'], { encoding: 'utf8', env: { ...process.env } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Expected a number, got "abc"/);
  const t = spawnSync(process.execPath, ['--input-type=module', '-e', `const { settings } = await import(${JSON.stringify(join(here, '..', 'src', 'config.ts'))}); console.log(String(settings.timeoutMs))`], { encoding: 'utf8', env: { ...process.env, GREP_MEME_TIMEOUT_MS: '8s' } });
  assert.equal(t.stdout.trim(), '8000', t.stderr);
});
