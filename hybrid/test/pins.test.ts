import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A pinned video and its start/end belong together. No network: yt-dlp is replaced by a script that
// serves one generated clip, records what was asked for, and refuses the videos listed in `gone`
// (every video while `trouble` holds an error).
const root = mkdtempSync(join(tmpdir(), 'gm-pins-'));
const home = join(root, 'home');
process.env.GREP_MEME_HOME = home;
process.env.GREP_MEME_QUIET = '1';
process.env.GREP_MEME_SEMANTIC = '0';
process.env.GREP_MEME_ASR = '0';
process.env.GREP_MEME_SOURCES = 'index,youtube';
process.env.GREP_MEME_YTDLP = join(root, 'yt-dlp');

const { findFfmpeg, run } = await import('../src/media/bin.ts');
const { fetchMeme } = await import('../src/media/fetch.ts');
const { knownResolution } = await import('../src/providers/youtube.ts');
const { confirmPick, rejectPick } = await import('../src/memory.ts');
const { verifySource } = await import('../src/contrib/index.ts');
const { getIndex } = await import('../src/index/load.ts');
const { hash, slugify } = await import('../src/util.ts');
const { getMeme } = await import('../src/engine.ts');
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
/** What yt-dlp says about every video, whatever it is asked for. */
const trouble = (message = '') => writeFileSync(join(root, 'trouble'), message);
const BLOCKED = 'ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser';
const near = (a: number | undefined, b: number, what: string) => assert.ok(a !== undefined && Math.abs(a - b) < 0.15, `${what}: ${a}, expected about ${b}`);

before(async () => {
  if (skip) return;
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=25:d=12', '-f', 'lavfi', '-i', 'sine=f=440:d=12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(root, 'source.mp4')]);
  assert.equal(r.code, 0, r.stderr);
  writeFileSync(join(root, 'yt-dlp'), `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const a = process.argv.slice(2), url = a.at(-1), at = (f) => a[a.indexOf(f) + 1];
if (url.startsWith('ytsearch')) {
  const entry = (id, title) => ({ id, title, duration: 12 });
  console.log(JSON.stringify({ entries: [entry('pinnedpinne', 'Test wave meme template'), entry('otherother1', 'Test wave meme'), entry('thirdthird1', 'Something else')] }));
  process.exit(0);
}
const trouble = readFileSync(${JSON.stringify(join(root, 'trouble'))}, 'utf8');
if (trouble) { console.error(trouble); process.exit(1); }
if (readFileSync(${JSON.stringify(join(root, 'gone'))}, 'utf8').split('\\n').includes(url)) { console.error('ERROR: [youtube] Video unavailable'); process.exit(1); }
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
  const entry = (id: string, title: string, source: object) => writeFileSync(join(home, 'index', 'clips', `${id}.yaml`), JSON.stringify({ id, title, kind: 'clip', description: 'A generated test pattern for tests.', tags: ['test'], source }));
  entry('test-wave', 'Test wave', { url: PIN, search: 'test wave', start: 5, end: 7 });
  entry('test-search', 'Another test wave', { search: 'test wave' });
  entry('test-long', 'A long test wave', { url: THIRD, start: 1, end: 8 });
  getIndex(true);
});

beforeEach(() => {
  for (const f of [join(home, 'memory.json'), join(home, 'cache'), join(root, 'calls')]) rmSync(f, { recursive: true, force: true });
  gone();
  trouble();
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

for (const [what, message] of [
  ['YouTube limits this computer', BLOCKED],
  ['there is no connection', 'ERROR: [youtube] abc: Unable to download webpage: <urlopen error [Errno 8] nodename nor servname provided>'],
  ['the download fails for an unclear reason', 'ERROR: unable to download video data: HTTP Error 403: Forbidden'],
] as const) {
  test(`while ${what}, no other video takes the place of the pin or of a confirmed clip`, { skip }, async () => {
    trouble(message);
    await assert.rejects(fetchMeme({ id: 'index:test-wave', audio: false }));
    trouble();
    assert.equal((await fetchMeme({ id: 'index:test-wave', audio: false })).sourceUrl, PIN);
    confirmPick('index:test-wave', { url: THIRD, start: 1, end: 2 });
    trouble(message);
    await assert.rejects(fetchMeme({ id: 'index:test-wave', audio: false }));
    trouble();
    assert.equal((await fetchMeme({ id: 'index:test-wave', audio: false })).sourceUrl, THIRD);
  });
}

test('a confirmed clip that is gone gives way to the pin, and is never overruled by a stand-in', { skip }, async () => {
  gone(PIN);
  await fetchMeme({ id: 'index:test-wave', audio: false });
  confirmPick('index:test-wave', { url: PIN, start: 3, end: 4 });
  gone();
  assert.deepEqual((await fetchMeme({ id: 'index:test-wave', audio: false })).trim, { start: 3, end: 4 });
  confirmPick('index:test-wave', { url: THIRD, start: 1, end: 2 });
  rmSync(join(home, 'cache'), { recursive: true, force: true });
  gone(THIRD);
  const r = await fetchMeme({ id: 'index:test-wave', audio: false });
  assert.deepEqual([r.sourceUrl, r.trim, r.insteadOf], [PIN, { start: 5, end: 7 }, THIRD]);
});

test('a single time moves one side of the pinned window', { skip }, async () => {
  assert.deepEqual((await fetchMeme({ id: 'index:test-wave', end: 6, audio: false })).trim, { start: 5, end: 6 });
  assert.deepEqual((await fetchMeme({ id: 'index:test-wave', start: 6, audio: false })).trim, { start: 6, end: 7 });
  assert.deepEqual((await fetchMeme({ id: 'index:test-wave', end: 4, audio: false })).trim, { start: undefined, end: 4 });
});

test('clips downloaded by 0.2.0 are still found without a connection', { skip }, async () => {
  // Its key was made without the video.
  const old = async (id: string, start: number | '', end: number | '') => {
    const title = slugify((await getMeme(id))!.title, 40);
    mkdirSync(join(home, 'cache', 'media'), { recursive: true });
    copyFileSync(join(root, 'source.mp4'), join(home, 'cache', 'media', `${title}-${hash(`${id}|mp4|${start}|${end}|`, 8)}.mp4`));
  };
  await old('youtube:otherother1', '', '');
  await old('index:test-wave', 1, 2);
  confirmPick('index:test-wave', { url: THIRD, start: 1, end: 2 });
  trouble(BLOCKED);
  assert.equal((await fetchMeme({ id: 'index:test-wave', audio: false })).cached, true);
  assert.equal((await fetchMeme({ id: 'youtube:otherother1', audio: false })).cached, true);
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

test('picking: words, fit and times change the clip that is there, never the video', { skip, timeout: 60_000 }, async () => {
  const dir = join(root, 'same');
  const srt = join(root, 'same.srt');
  writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\nTest wave.\n');
  await readVideo({ video: join(root, 'source.mp4'), dir, transcript: srt });
  await castBeats({ dir, beats: [{ id: 'wave', role: 'cutaway', after_line: 1, moment: 'a test wave', queries: ['test wave'] }] });
  const pick = async (p: object) => {
    const { outcomes } = await pickMemes({ dir, picks: [{ beat: 'wave', ...p }] });
    assert.ok(outcomes[0]!.ok, outcomes[0]!.detail);
    return { ...loadPlan(dir).beats[0]!.asset!, detail: outcomes[0]!.detail };
  };
  gone(PIN);
  const standIn = await pick({ choice: 'index:test-wave' });
  assert.equal(standIn.sourceUrl, OTHER);
  assert.match(standIn.detail, /known video is unavailable.*check that it is the right clip/, 'pick_memes says that the clip was replaced');

  // The pin is back, and later nothing can be downloaded at all: neither may touch the clip that was looked at.
  gone();
  rmSync(join(home, 'cache', 'resolved.json'));
  const before = calls().length;
  trouble(BLOCKED);
  const { sourceUrl, trim } = await pick({ label: 'HELLO' });
  assert.deepEqual([sourceUrl, trim, calls().length], [OTHER, standIn.trim, before]);
  trouble();
  assert.deepEqual((await pick({ start: 2, end: 3 })).trim, { start: 2, end: 3 });
  assert.deepEqual((await pick({ end: 4 })).trim, { start: 2, end: 4 }, 'a new end keeps the start');
  assert.equal(calls().length, before, 'the whole video is already here');

  // Only an end: the clip still starts where the pinned window starts.
  assert.deepEqual((await pick({ choice: 'index:test-wave', end: 6 })).trim, { start: 5, end: 6 });
  // Outside of what was downloaded: the same video again, not whatever the meme points at now.
  confirmPick('index:test-wave', { url: THIRD, start: 1, end: 2 });
  const wider = await pick({ start: 8, end: 9 });
  assert.deepEqual([wider.sourceUrl, wider.trim, calls().at(-1)], [PIN, { start: 8, end: 9 }, { url: PIN, section: '8-9' }]);
  const long = await pick({ hold: 20 });
  near(long.trim.end, 12, 'the end stops where the video stops');
});

test('a meme can still be cast after its pinned video was rejected', { skip }, async () => {
  rejectPick('index:test-wave', PIN);
  const dir = join(root, 'rejected');
  await readVideo({ dir, script: 'Test wave.' });
  await castBeats({ dir, beats: [{ id: 'again', role: 'cutaway', after_line: 1, moment: 'a test wave', queries: ['test wave'] }] });
  const ids = loadPlan(dir).beats.find((b) => b.id === 'again')!.candidates.map((c) => c.id);
  assert.ok(ids.includes('index:test-wave'), ids.join());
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
  // A limit on this computer says nothing about the video.
  gone();
  for (const message of [BLOCKED, 'ERROR: [youtube] abc: HTTP Error 503: Service Unavailable', 'ERROR: [youtube] abc: The uploader has not made this video available in your country']) {
    trouble(message);
    const { ok, unchecked } = await verifySource(entry);
    assert.deepEqual([ok, unchecked], [false, true], message);
  }
});

test('a clip is cut for where it plays, also when it was confirmed somewhere else', { skip, timeout: 90_000 }, async () => {
  const transcript = join(root, 'place.srt');
  writeFileSync(transcript, '1\n00:00:01,000 --> 00:00:03,000\nIt broke.\n');
  let n = 0;
  /** A new video each time: only the memory of earlier edits carries over. */
  const cut = async (choice: string, place?: 'opening' | 'ending', times: { start?: number; end?: number } = {}, confirm = false) => {
    const dir = join(root, `place-${n++}`);
    await readVideo({ dir, transcript, canvas: { width: 320, height: 180, fps: 25, duration: 8 } });
    await castBeats({ dir, beats: [{ id: 'x', role: 'cutaway', moment: 'it broke', ...(place ? { place } : { after_line: 1 }) }] });
    const { outcomes, plan } = await pickMemes({ dir, picks: [{ beat: 'x', choice, ...times }] });
    assert.ok(outcomes[0]!.ok, outcomes[0]!.detail);
    if (confirm) await pickMemes({ dir, confirm: ['x'] });
    return plan.beats[0]!.asset!;
  };
  // The index knows 7 s of this one: too long in front, fine at the end.
  const front = await cut('index:test-long', 'opening');
  assert.ok(front.duration <= 2.7 && front.trim.start! >= 1 && front.trim.end! <= 8.1, JSON.stringify(front.trim));
  near((await cut('index:test-long', 'ending', {}, true)).duration, 7, 'the ending');
  assert.ok((await cut('index:test-long')).duration <= 2.7, 'confirmed as an ending, used on a line');

  // Confirmed on a line, then used at the end: longer, from the same moment, and no more than the clip has.
  const line = await cut('index:test-search', undefined, { start: 3, end: 5 }, true);
  near(line.duration, 2, 'on the line');
  const end = await cut('index:test-search', 'ending');
  near(end.trim.start, 3, 'the same moment');
  near(end.duration, 4, 'the length of an ending');
  near((await cut('index:test-search')).duration, 2, 'on a line it stays as confirmed');
});
