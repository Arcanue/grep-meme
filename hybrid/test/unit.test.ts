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
