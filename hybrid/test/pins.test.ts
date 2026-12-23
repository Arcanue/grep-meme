import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A pinned video and its start/end belong together. No network: yt-dlp is replaced by a script that
// serves one generated clip, records what was asked for, and refuses the videos listed in `gone`.
const root = mkdtempSync(join(tmpdir(), 'gm-pins-'));
const home = join(root, 'home');
process.env.GREP_MEME_HOME = home;
process.env.GREP_MEME_QUIET = '1';
process.env.GREP_MEME_SEMANTIC = '0';
process.env.GREP_MEME_ASR = '0';
process.env.GREP_MEME_SOURCES = 'youtube';
process.env.GREP_MEME_YTDLP = join(root, 'yt-dlp');

const { findFfmpeg, run } = await import('../src/media/bin.ts');
const { fetchMeme } = await import('../src/media/fetch.ts');
const { knownResolution } = await import('../src/providers/youtube.ts');
const { confirmPick, rejectPick } = await import('../src/memory.ts');
const { verifySource } = await import('../src/contrib/index.ts');
const { getIndex } = await import('../src/index/load.ts');
const { loadPlan } = await import('../src/edit/plan.ts');
const { readVideo } = await import('../src/edit/read.ts');
const { castBeats } = await import('../src/edit/cast.ts');
const { pickMemes } = await import('../src/edit/pick.ts');

const { ffmpeg } = findFfmpeg();
const skip = (!ffmpeg && 'ffmpeg not installed') || (process.platform === 'win32' && 'needs a shell script');
const PIN = 'https://www.youtube.com/watch?v=pinnedpinne';
const OTHER = 'https://www.youtube.com/watch?v=otherother1';
const THIRD = 'https://www.youtube.com/watch?v=thirdthird1';
const calls = () => (existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { url: string; section?: string }) : []);
const gone = (...urls: string[]) => writeFileSync(join(root, 'gone'), urls.join('\n'));
const near = (a: number | undefined, b: number, what: string) => assert.ok(a !== undefined && Math.abs(a - b) < 0.15, `${what}: ${a}, expected about ${b}`);

before(async () => {
  if (skip) return;
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=25:d=12', '-f', 'lavfi', '-i', 'sine=f=440:d=12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(root, 'source.mp4')]);
  assert.equal(r.code, 0, r.stderr);
  writeFileSync(join(root, 'yt-dlp'), `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const a = process.argv.slice(2), url = a.at(-1), at = (f) => a[a.indexOf(f) + 1];
if (url.startsWith('ytsearch')) {
  const entry = (id, title) => ({ id, title, duration: 12 });
  console.log(JSON.stringify({ entries: [entry('pinnedpinne', 'Test wave meme template'), entry('otherother1', 'Test wave meme'), entry('thirdthird1', 'Something else')] }));
  process.exit(0);
}
if (readFileSync(${JSON.stringify(join(root, 'gone'))}, 'utf8').split('\\n').includes(url)) { console.error('ERROR: [youtube] Video unavailable'); process.exit(1); }
if (existsSync(${JSON.stringify(join(root, 'blocked'))})) { console.error("ERROR: [youtube] Sign in to confirm you're not a bot."); process.exit(1); }
if (a.includes('--simulate')) { console.log('12|Test wave'); process.exit(0); }
const section = a.includes('--download-sections') ? at('--download-sections').slice(1) : undefined;
appendFileSync(${JSON.stringify(join(root, 'calls'))}, JSON.stringify({ url, section }) + '\\n');
const [s, e] = (section ?? '0-inf').split('-');
const audio = a.includes('-x'), out = at('-o').replace('%(ext)s', audio ? 'mp3' : 'mp4');
execFileSync(${JSON.stringify(ffmpeg)}, ['-v', 'error', '-y', '-ss', s, ...(e === 'inf' ? [] : ['-to', e]), '-i', ${JSON.stringify(join(root, 'source.mp4'))}, ...(audio ? ['-vn'] : []), out]);
console.log(out);
`);
  chmodSync(join(root, 'yt-dlp'), 0o755);
  mkdirSync(join(home, 'index', 'clips'), { recursive: true });
  const entry = (id: string, source: object) => writeFileSync(join(home, 'index', 'clips', `${id}.yaml`), JSON.stringify({ id, title: 'Test wave', kind: 'clip', description: 'A generated test pattern for tests.', tags: ['test'], source }));
  entry('test-wave', { url: PIN, search: 'test wave', start: 5, end: 7 });
  entry('test-search', { search: 'test wave' });
  getIndex(true);
});

beforeEach(() => {
  for (const f of [join(home, 'memory.json'), join(home, 'cache'), join(root, 'calls'), join(root, 'blocked')]) rmSync(f, { recursive: true, force: true });
  gone();
});

test('a pinned meme downloads exactly its window', { skip }, async () => {
  const r = await fetchMeme({ id: 'index:test-wave', audio: false });
  assert.deepEqual(calls(), [{ url: PIN, section: '5-7' }]);
  assert.deepEqual(r.trim, { start: 5, end: 7 });
  near(r.duration, 2, 'duration');
});

test('when the pin is gone, its start and end are not used on the replacement', { skip }, async () => {
  gone(PIN);
  const r = await fetchMeme({ id: 'index:test-wave', audio: false });
  assert.deepEqual(calls(), [{ url: OTHER }], 'the dead video must be skipped and the other one taken whole');
  assert.equal(r.sourceUrl, OTHER);
  assert.equal(r.trim, undefined);
  assert.match(r.notes.join(' '), /unavailable.*check that it is the right clip/);
  // The cached copy still says where it came from, and the dead video is not tried again at once.
  const again = await fetchMeme({ id: 'index:test-wave', audio: false });
  assert.deepEqual([again.cached, again.sourceUrl, calls().length], [true, OTHER, 1]);
});

test('a pin that was only blocked for a while comes back', { skip }, async () => {
  gone(PIN);
  await fetchMeme({ id: 'index:test-wave', audio: false });
  gone();
  const file = join(home, 'cache', 'resolved.json');
  const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { at: string }>;
  all['index:test-wave']!.at = new Date(Date.now() - 8 * 86_400_000).toISOString();
  writeFileSync(file, JSON.stringify(all));
  assert.equal((await fetchMeme({ id: 'index:test-wave', audio: false })).sourceUrl, PIN);
});

test('while YouTube limits this computer, no other video takes the place of the pin', { skip }, async () => {
  writeFileSync(join(root, 'blocked'), '');
  await assert.rejects(fetchMeme({ id: 'index:test-wave', audio: false }), /limiting downloads/);
  rmSync(join(root, 'blocked'));
  assert.equal((await fetchMeme({ id: 'index:test-wave', audio: false })).sourceUrl, PIN);
});

test('rejecting the pinned video drops its window too', { skip }, async () => {
  rejectPick('index:test-wave', PIN);
  const r = await fetchMeme({ id: 'index:test-wave', audio: false });
  assert.deepEqual(calls(), [{ url: OTHER }]);
  assert.equal(r.sourceUrl, OTHER);
});

test('the clip a user confirmed beats the pinned one, with its own window', { skip }, async () => {
  confirmPick('index:test-wave', { url: THIRD, start: 1, end: 2.5 });
  const r = await fetchMeme({ id: 'index:test-wave', audio: false });
  assert.deepEqual(calls(), [{ url: THIRD, section: '1-2.5' }]);
  assert.deepEqual(r.trim, { start: 1, end: 2.5 });
  const recipe = { url: PIN, search: 'test wave', start: 5, end: 7 };
  assert.deepEqual(knownResolution('index:test-wave', recipe), { url: THIRD, title: undefined, start: 1, end: 2.5, via: 'confirmed' });
  assert.deepEqual(knownResolution('index:unknown', recipe), { url: PIN, start: 5, end: 7, via: 'pinned' });
});

test('picking: own times may lie outside the pinned window, and a new length keeps the start', { skip, timeout: 60_000 }, async () => {
  const dir = join(root, 'proj');
  const srt = join(root, 'talk.srt');
  writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\nTest wave.\n');
  await readVideo({ video: join(root, 'source.mp4'), dir, transcript: srt });
  await castBeats({ dir, beats: [{ id: 'wave', role: 'cutaway', after_line: 1, moment: 'a test wave', queries: ['test wave'] }] });
  const pick = async (p: object) => {
    const { outcomes } = await pickMemes({ dir, picks: [{ beat: 'wave', ...p }] });
    assert.ok(outcomes[0]!.ok, outcomes[0]!.detail);
    return loadPlan(dir).beats[0]!.asset!.trim;
  };
  const pinned = await pick({ choice: 'index:test-wave' });
  assert.deepEqual(pinned, { start: 5, end: 7 });
  assert.deepEqual(await pick({ choice: 'index:test-wave', start: 9, end: 10 }), { start: 9, end: 10 });
  assert.equal(calls().at(-1)!.section, '9-10');
  const longer = await pick({ hold: 1.5 });
  assert.equal(longer.start, 9, 'a new length must not jump to another moment');
  near(longer.end, 10.5, 'end');
});

test('the link check reports a dead pin even though the search still finds something', { skip }, async () => {
  const entry = getIndex().entries.find((e) => e.entry.id === 'test-wave')!.entry;
  assert.equal((await verifySource(entry)).ok, true);
  gone(PIN);
  const dead = await verifySource(entry);
  assert.equal(dead.ok, false);
  assert.match(dead.detail, /pinned video is gone/);
  const short = await verifySource({ ...entry, source: { ...entry.source, url: OTHER, start: 20, end: 22 } });
  assert.match(short.detail, /video is 12s long/);
});
