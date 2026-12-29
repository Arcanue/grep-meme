import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'gm-edit-'));
process.env.GREP_MEME_HOME = home;
process.env.GREP_MEME_QUIET = '1';
process.env.GREP_MEME_PACKS_OFFLINE = '1';
delete process.env.GREP_MEME_PACKS_MIN_RIGHTS;

const { parseTranscript, toLines, wordTime, estimate, follow } = await import('../src/edit/transcript.ts');
const { windowEnd } = await import('../src/edit/asr.ts');
const { HOP, bestWindow, islands, onsetOf, pausesBetween } = await import('../src/edit/audio.ts');
const { budget, kindsFor, overlayBox } = await import('../src/edit/rules.ts');
const { compile, momentsOf } = await import('../src/edit/place.ts');
const { cues, hyperframes, remotion } = await import('../src/edit/export.ts');
const { findCuts } = await import('../src/edit/read.ts');
const { hideEmpty, lookAt } = await import('../src/edit/picture.ts');
const { fitFor } = await import('../src/edit/pick.ts');
const { looksLikeBars } = await import('../src/media/prep.ts');
const memory = await import('../src/memory.ts');
const { knownResolution } = await import('../src/providers/youtube.ts');
const { packs, getPackItem } = await import('../src/providers/packs.ts');
type MemePlan = import('../src/edit/types.ts').MemePlan;
type Beat = import('../src/edit/types.ts').Beat;
type Asset = import('../src/edit/types.ts').Asset;

const canvas = { width: 1080, height: 1920, fps: 30, duration: 20 };
const asset = (o: Partial<Asset> = {}): Asset => ({
  file: 'x.mp4', id: 'pack:p/x', title: 'X', kind: 'clip', trim: { start: 0, end: 2 }, duration: 2, width: 1080, height: 1920,
  hasAudio: true, hasAlpha: false, onset: 0, lufs: -16, peakDb: -3, rights: 'original', confirmed: true, ...o,
});
const beat = (o: Partial<Beat> & { id: string }): Beat => ({ role: 'cutaway', moment: 'm', queries: ['q'], candidates: [], ...o });
/** Two lines: 1-3 s, then 4-6 s, on a 20 s video. */
const plan = (beats: Beat[], o: Partial<MemePlan> = {}): MemePlan => ({
  version: 1,
  video: {
    source: '/v.mp4', hasAudio: true, canvas, pauses: [], cuts: [], peaks: [], lufs: -16, transcript: 'file',
    lines: [
      { n: 1, start: 1, end: 3, text: 'We deployed on Friday.', gap: 1, words: [['We', 1], ['deployed', 1.4], ['on', 2], ['Friday.', 2.2]] },
      { n: 2, start: 4, end: 6, text: 'It broke.', gap: 14 },
    ],
  },
  audience: {}, style: 'balanced', purpose: 'personal', beats, updated: '', ...o,
});
const near = (a: number, b: number, tolerance = 0.002) => assert.ok(Math.abs(a - b) <= tolerance, `${a} should be about ${b}`);

test('reads captions and transcript JSON from common tools', () => {
  const srt = '1\n00:00:01,500 --> 00:00:03,000\nHello <i>there</i>\nfriend\n\n2\n00:01:00,000 --> 00:01:01,250\nBye';
  assert.deepEqual(parseTranscript(srt, '.srt').chunks, [{ text: 'Hello there friend', start: 1.5, end: 3 }, { text: 'Bye', start: 60, end: 61.25 }]);
  assert.equal(parseTranscript('WEBVTT\n\n00:01.000 --> 00:02.000 align:start\nHi', '.vtt').chunks[0]!.end, 2);
  const word = { text: 'Hi', start: 1, end: 1.5 };
  for (const [name, json] of Object.entries({
    whisper: { segments: [{ start: 1, end: 1.5, text: 'Hi', words: [{ word: 'Hi', start: 1, end: 1.5 }] }] },
    whisperCpp: { transcription: [{ offsets: { from: 1000, to: 1500 }, text: ' Hi' }] },
    elevenlabs: { words: [{ text: 'Hi', type: 'word', start: 1, end: 1.5 }, { text: ' ', type: 'spacing', start: 1.5, end: 1.6 }] },
    remotion: [{ text: ' Hi', startMs: 1000, endMs: 1500 }],
    transformers: { chunks: [{ text: 'Hi', timestamp: [1, 1.5] }] },
    deepgram: { results: { channels: [{ alternatives: [{ words: [{ word: 'hi', punctuated_word: 'Hi', start: 1, end: 1.5 }] }] }] } },
  })) {
    const [got] = parseTranscript(JSON.stringify(json), '.json').chunks;
    assert.equal(got?.text.toLowerCase(), 'hi', name);
    assert.deepEqual([got!.start, got!.end], [word.start, word.end], name);
  }
  assert.equal(parseTranscript('Just a script. Two lines!', '.txt').timed, false);
});

test('lines end where the speech stops, not where the recogniser says', () => {
  const words = [['And', 2.9, 3.1], ['guess', 3.1, 3.6], ['what?', 3.6, 5.7], ['Gone.', 5.9, 6.4]].map(([text, start, end]) => ({ text, start, end }) as { text: string; start: number; end: number });
  const lines = toLines(words, [[0, 2.9], [4.1, 5.9], [6.4, 8]], 8);
  assert.deepEqual(lines.map((l) => [l.text, l.start, l.end, l.gap]), [['And guess what?', 2.9, 4.1, 1.8], ['Gone.', 5.9, 6.4, 1.6]]);
  assert.equal(wordTime(lines[0]!, 'GUESS'), 3.1);
  assert.equal(wordTime(lines[0]!, 'missing'), undefined);
});

test('a measured silence splits a line even without a full stop', () => {
  const words = [['new', 1, 1.4], ['feature', 1.4, 3.1], ['and', 3.1, 3.2], ['they', 3.2, 3.6], ['laughed.', 3.6, 4.2]].map(([text, start, end]) => ({ text, start, end }) as { text: string; start: number; end: number });
  const lines = toLines(words, [[0, 1], [2, 3.05], [4.2, 6]], 6);
  assert.deepEqual(lines.map((l) => [l.text, l.start, l.end]), [['new feature', 1, 2], ['and they laughed.', 3.1, 4.2]]);
});

test('long recordings are cut inside pauses', () => {
  assert.equal(windowEnd(0, 20, []), 20);
  assert.equal(windowEnd(0, 60, [[10, 11], [25, 26], [30, 31]]), 25.5);
  assert.equal(windowEnd(25.5, 90, []), 53.5);
});

test('sentences in other scripts split and match too', () => {
  const words = ['सब', 'ठीक', 'था।', 'फिर', 'बंद', 'हुआ।'].map((text, i) => ({ text, start: i, end: i + 0.9 }));
  const lines = toLines(words, [], 6);
  assert.deepEqual(lines.map((l) => l.text), ['सब ठीक था।', 'फिर बंद हुआ।']);
  assert.equal(wordTime(lines[1]!, 'बंद'), 4);
  assert.equal(estimate('これはテストです。終わり。').length, 2);
});

test('finds the strong part of a clip and where its sound starts', () => {
  const at = (s: number) => Math.round(s / HOP);
  const env = new Array(at(10)).fill(-80) as number[];
  env.fill(-30, at(1), at(2)); // quiet talk
  env.fill(-10, at(5), at(6.5)); // the punchline
  assert.deepEqual(islands(env).map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10]), [[1, 2], [5, 6.5]]);
  const w = bestWindow(env, 2.5);
  near(w.start, 4.92, 0.03);
  near(w.end, 6.7, 0.03);
  near(onsetOf(env.slice(at(4))), 1, 0.03);
  assert.equal(pausesBetween([[1, 2], [5, 6]], 6).length, 2);
  assert.deepEqual(islands(new Array(100).fill(-90)), []);
});

test('budget grows with length and style, and short videos stay restrained', () => {
  assert.deepEqual(budget(30, 'balanced'), { min: 1, max: 2 });
  assert.ok(budget(30, 'chaotic').max >= 6);
  assert.deepEqual(budget(20, 'dry'), { min: 0, max: 1 });
  assert.deepEqual(budget(600, 'balanced'), { min: 6, max: 20 });
});

test('overlays stay inside the safe area, above captions on vertical video', () => {
  for (const position of ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'center'] as const) {
    for (const c of [canvas, { ...canvas, width: 1920, height: 1080 }]) {
      const b = overlayBox(c, { width: 400, height: 900 }, 0.6, position);
      const bottom = c.height > c.width ? 0.8 : 0.92;
      assert.ok(b.x >= 0.0799 && b.x + b.w <= 0.9201 && b.y >= 0.0799 && b.y + b.h <= bottom + 0.0001, `${position} ${JSON.stringify(b)}`);
    }
  }
});

test('a clip with sound pauses the video when there is no room for it, and later beats move', () => {
  const t = compile(plan([
    beat({ id: 'a', afterLine: 1, asset: asset({ duration: 2 }) }), // 1 s of quiet, 2 s clip
    beat({ id: 'z', role: 'zoom', onLine: 2 }),
  ]));
  const [a, z] = t.items;
  assert.equal(a!.mode, 'insert');
  near(a!.at, 3 + 2 / 30);
  assert.equal(z!.srcAt, 4);
  near(z!.at, 6);
  near(t.total, 22);
  assert.equal(a!.duckDb, 0);
});

test('a clip that fits the quiet, or has no sound, plays over the video', () => {
  const fits = compile(plan([beat({ id: 'a', afterLine: 1, asset: asset({ duration: 0.9 }) })]));
  assert.equal(fits.items[0]!.mode, 'over');
  assert.ok(fits.items[0]!.duckDb < 0);
  assert.equal(fits.total, 20);
  const silent = compile(plan([beat({ id: 'a', afterLine: 1, asset: asset({ hasAudio: false }) })]));
  assert.deepEqual([silent.items[0]!.mode, silent.items[0]!.duckDb], ['over', 0]);
  const muted = compile(plan([beat({ id: 'a', afterLine: 1, mute: true, asset: asset() })]));
  assert.equal(muted.items[0]!.mode, 'over');
  const forced = compile(plan([beat({ id: 'a', afterLine: 1, mode: 'over', asset: asset() })]));
  assert.match(forced.issues[0]!.message, /over someone talking/);
});

test('sounds are lined up by where they become audible, two frames early', () => {
  const t = compile(plan([beat({ id: 's', role: 'sound', onLine: 1, onWord: 'friday', asset: asset({ onset: 0.3, kind: 'sfx' }) })]));
  near(t.items[0]!.srcAt, 2.2 - 2 / 30 - 0.3, 0.02);
});

test('levels follow the voice and never clip', () => {
  const gain = (lufs: number, peakDb: number) => compile(plan([beat({ id: 'a', afterLine: 1, asset: asset({ lufs, peakDb }) })])).items[0]!.gainDb;
  assert.equal(gain(-10, -5), -7);
  assert.equal(gain(-30, -4), 3, 'a boost stops where the peak would pass -1 dB');
});

test('mistakes are errors', () => {
  const errors = (p: MemePlan) => compile(p).issues.filter((i) => i.level === 'error').map((i) => i.message).join('|');
  assert.match(errors(plan([beat({ id: 'a', afterLine: 1 })])), /No clip picked/);
  assert.match(errors(plan([beat({ id: 'a', afterLine: 1, asset: asset({ confirmed: false }) })])), /not been confirmed/);
  assert.match(errors(plan([beat({ id: 'a', afterLine: 9, asset: asset() })])), /no longer exists/);
  assert.match(errors(plan([beat({ id: 'a', at: 25, asset: asset() })])), /after the video ends/);
  assert.match(errors(plan([beat({ id: 'a', afterLine: 1, asset: asset({ rights: 'third-party' }) })], { purpose: 'commercial' })), /not cleared/);
  assert.equal(errors(plan([beat({ id: 'a', afterLine: 1, asset: asset({ rights: 'open-license' }) })], { purpose: 'commercial' })), '');
  assert.match(errors(plan([beat({ id: 'a', at: 8, asset: asset() }), beat({ id: 'b', at: 9, asset: asset({ id: 'pack:p/y' }) })])), /both fill the screen/);
  assert.match(errors(plan([beat({ id: 'a', afterLine: 1, anchorText: 'Nobody had a backup.', asset: asset() })])), /is gone; line 1 is now/);
  const script = plan([beat({ id: 'z', role: 'zoom', onLine: 1 })]);
  script.video.transcript = 'script';
  assert.match(errors(script), /estimates/);
});

test('judgement calls are warnings', () => {
  const warnings = (p: MemePlan) => compile(p).issues.filter((i) => i.level === 'warning').map((i) => i.message).join('|');
  assert.match(warnings(plan([beat({ id: 'z', role: 'zoom', onLine: 1, onWord: 'Monday' })])), /not in line 1 any more/);
  assert.match(warnings(plan([beat({ id: 'a', at: 8, asset: asset() }), beat({ id: 'b', at: 12, asset: asset() })])), /Same meme as a/);
  assert.match(warnings(plan([8, 10, 12, 14].map((at, i) => beat({ id: `z${i}`, role: 'zoom', at })))), /4 meme moments/);
  const boom = plan([beat({ id: 'z', role: 'zoom', at: 8 }), beat({ id: 's', role: 'sound', at: 8, asset: asset() })]);
  assert.equal(momentsOf(boom), 1, 'a punch-in and its boom are one joke');
  assert.equal(warnings(boom), '');
});

test('exports carry the same frames for every editor', () => {
  const p = plan([
    beat({ id: 'a', afterLine: 1, asset: asset({ file: 'a.mp4' }) }),
    beat({ id: 'o', role: 'overlay', afterLine: 2, asset: asset({ file: 'o.webm', hasAudio: false, hasAlpha: true, width: 400, height: 400 }) }),
    beat({ id: 's', role: 'sound', onLine: 2, asset: asset({ file: 's.wav' }) }),
    beat({ id: 'z', role: 'zoom', onLine: 2 }),
  ]);
  const t = compile(p);
  const tsx = remotion(t, '/proj/public/memes');
  assert.match(tsx, /MEME_TRACK_FRAMES = 660/);
  assert.match(tsx, /PIECES: \[number, number, number\]\[\] = \[\[0, 0, 92\], \[92, 152, 508\]\]/);
  assert.match(tsx, /from=\{92\} durationInFrames=\{60\}/);
  assert.match(tsx, /staticFile\("memes\/o\.webm"\)\} transparent muted/);
  assert.throws(() => remotion(t, '/proj/media'), /public folder/);
  assert.match(tsx, /a\.mp4"\)\} volume=\{0\.891\}/);
  assert.match(remotion(t, '/proj/public/memes', { ...p.video, mono: true }), /a\.mp4"\)\} volume=\{0\.631\}/, 'Remotion lowers mono voices by 3 dB');
  // Ducks are counted in the finished video: Remotion restarts volume callbacks after every pause.
  const later = compile(plan([beat({ id: 'a', afterLine: 1, asset: asset() }), beat({ id: 'b', at: 4.5, mode: 'over', asset: asset({ id: 'pack:p/y' }) })]));
  assert.equal(later.items[0]!.mode, 'insert');
  assert.match(remotion(later, '/proj/public/memes'), /DUCKS[^=]*= \[\n  \{ from: 195, to: 255, volume: 0\.316 \}/);
  const html = hyperframes(t, '/proj/assets/memes', p.video);
  assert.match(html, /<video id="meme-a" class="clip" data-start="3\.0666" data-duration="2" [^>]*data-has-audio="true"[^>]*src="assets\/memes\/a\.mp4"/);
  assert.match(html, /<audio id="meme-s" class="clip"/);
  assert.match(html, /<video id="meme-o"[^>]* muted /);
  assert.throws(() => hyperframes(t, '/proj/public', p.video), /assets folder/);
  // Edges never land after the frame they are meant for, and split footage carries its own duck.
  assert.match(html, /footage-2" class="clip" data-start="5\.0666" data-duration="16\.9333" data-media-start="3\.0667"/);
  const split = hyperframes(later, '/proj/assets/memes', p.video).split('\n').filter((l) => l.includes('id="footage-'));
  assert.ok(!split[0]!.includes('data-automation'));
  assert.match(split[1]!, /"points":\[\{"t":0,"v":1\},\{"t":1\.313,"v":1\},\{"t":1\.433,"v":0\.316\}/);
  assert.match(cues(t), /\| 00:00:03:02 \| 00:00:05:02 \| full screen \| a\.mp4 \| cut the video at 00:00:03:02/);
});

test('black-bar removal leaves title cards and dark scenes alone', () => {
  assert.ok(looksLikeBars('1920:800:0:140', 1920, 1080), 'letterbox');
  assert.ok(looksLikeBars('608:1080:656:0', 1920, 1080), 'vertical video in a wide frame');
  assert.ok(looksLikeBars('1440:810:240:134', 1920, 1080), 'bars on all sides');
  assert.ok(!looksLikeBars('700:120:610:480', 1920, 1080), 'centred white text on black');
  assert.ok(!looksLikeBars('1920:500:0:0', 1920, 1080), 'a scene lit only at the top');
  assert.ok(!looksLikeBars('1920:1080:0:0', 1920, 1080), 'nothing to crop');
});

test('wide clips on vertical video keep the whole frame', () => {
  assert.equal(fitFor({ width: 1920, height: 1080 }, canvas), 'blur');
  assert.equal(fitFor({ width: 1080, height: 1440 }, canvas), 'cover');
});

test('memory: a rejected video is never picked for that meme again, a confirmed one always is', () => {
  const recipe = { search: 'some meme' };
  const wrong = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
  memory.confirmPick('index:m', { url: wrong, start: 1, end: 2 });
  assert.equal(knownResolution('index:m', recipe)?.via, 'confirmed');
  memory.rejectPick('index:m', 'https://youtu.be/aaaaaaaaaaa', 'wrong scene');
  assert.equal(knownResolution('index:m', recipe), undefined, 'rejecting another link to the same video undoes the confirmation');
  assert.ok(memory.isRejected('index:m', wrong));
  assert.ok(!memory.isRejected('index:other', wrong), 'it may still be right for another meme');
  assert.equal(knownResolution('index:m', { ...recipe, url: wrong }), undefined, 'a rejected pin falls back to search');
  memory.recordUse(['x', 'x', 'y'], '/a');
  memory.recordUse(['x'], '/a');
  memory.recordUse(['x'], '/b');
  assert.equal(memory.recentUses('x', '/c'), 2);
  assert.equal(memory.recentUses('x', '/a'), 1);
  assert.equal(memory.recentUses('y', '/c'), 0, 're-running a project replaces its list');
});

test('installed packs are searchable, and takedowns and rights limits apply', async () => {
  const dir = join(home, 'packs', 'demo');
  mkdirSync(join(dir, 'media'), { recursive: true });
  mkdirSync(join(home, 'cache', 'packs'), { recursive: true });
  const item = (id: string, title: string, o = {}) => ({ id, title, kind: 'sfx', description: `${title} sound`, tags: ['t'], files: [{ path: `media/${id}.mp3`, format: 'mp3', role: 'main', sha256: id }], ...o });
  const items = [item('boom', 'Deep boom'), item('taken', 'Boom taken down'), item('lazy', 'Boom not downloaded'), item('rude', 'Boom rude', { nsfw: true })];
  for (const i of items.filter((x) => x.id !== 'lazy')) writeFileSync(join(dir, 'media', `${i.id}.mp3`), 'x');
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({ name: 'demo', license: 'CC0-1.0', rights: 'original', items }));
  writeFileSync(join(home, 'cache', 'packs', 'remote-test.json'), JSON.stringify({ format: 1, entries: [{ sha256: 'taken', reason: 'takedown' }] }));
  assert.ok(packs.available().ok);
  const found = await packs.search({ query: 'boom', limit: 10, safe: true });
  assert.deepEqual(found.map((r) => r.id), ['pack:demo/boom']);
  assert.equal(found[0]!.rights, 'original');
  assert.ok((await getPackItem('pack:demo/boom'))!.media[0]!.url.startsWith('file:'));
  assert.equal((await packs.search({ query: 'boom', kinds: ['clip'], limit: 10, safe: true })).length, 0);
});

test('confirmed videos can be pinned in a clone of the index', async () => {
  const { exportPins, toYaml, normalizeEntry } = await import('../src/contrib/index.ts');
  const { parse } = await import('yaml');
  const repo = mkdtempSync(join(tmpdir(), 'gm-repo-'));
  const file = join(repo, 'hybrid', 'index', 'clips', 'some-meme.yaml');
  mkdirSync(join(repo, 'hybrid', 'index', 'clips'), { recursive: true });
  writeFileSync(file, toYaml(normalizeEntry({ title: 'Some meme', kind: 'clip', description: 'a description here', tags: ['a'], source: { search: 'some meme template', green_screen: false } })));
  const url = 'https://www.youtube.com/watch?v=bbbbbbbbbbb';
  memory.confirmPick('index:some-meme', { url, start: 1.5, end: 4 });
  assert.equal(exportPins(repo).find((p) => p.id === 'some-meme')?.written, true);
  assert.deepEqual(parse(readFileSync(file, 'utf8')).source, { url, search: 'some meme template', start: 1.5, end: 4 });
  assert.equal(exportPins(repo).find((p) => p.id === 'some-meme')?.note, 'already pinned');
});

test('sees empty stretches and real green screens, not grass or sky', () => {
  const n = 8;
  type Rgb = [number, number, number];
  const frame = (back: Rgb, subject?: Rgb) => Array.from({ length: n * n }, (_, i) => (subject && i % n > 3 ? subject : back)).flat();
  const clip = (...f: number[][]) => lookAt(Uint8Array.from(f.flat()), n, 1);
  const green: Rgb = [0, 177, 64];
  const skin: Rgb = [200, 150, 130];
  assert.deepEqual(clip(frame(green), frame(green), frame(green, skin)), { empty: [[0, 2]], screen: '#00b140' });
  assert.equal(clip(frame([20, 255, 30], skin)).screen, '#14ff1e');
  assert.equal(clip(frame([90, 140, 60], skin)).screen, undefined, 'grass');
  assert.equal(clip(frame([100, 150, 230], skin)).screen, undefined, 'sky');
  assert.equal(clip(frame([0, 71, 187], skin)).screen, '#0047bb');
  assert.equal(clip(frame([60, 70, 200], skin)).screen, '#3c46c8', 'a blue screen in warm light');
  for (const purple of [[90, 43, 208], [81, 45, 168], [49, 27, 146]] as Rgb[]) assert.equal(clip(frame(purple, skin)).screen, undefined, `purple ${purple}`);
  assert.deepEqual(clip(frame([0, 0, 0], [255, 255, 255])), { empty: [] }, 'a title card is a picture');
  const env = new Array(150).fill(-20) as number[];
  assert.equal(hideEmpty(env, [[0, 2]]).findIndex((v) => v > -50), 100);
  assert.deepEqual(hideEmpty(env, [[0, 3]]), env, 'a clip with no picture anywhere keeps its sound');
});

test('beats follow their lines through a new recording', () => {
  const lines = (...texts: string[]) => texts.map((text, i) => ({ n: i + 1, start: i * 2, end: i * 2 + 1.5, text, gap: 0.5 }));
  const script = 'The whole database was gone.';
  assert.equal(follow(script, 0.5, lines('Hello.', 'So the whole database was gone', 'Oops.'), true)?.n, 2, 'another wording');
  assert.equal(follow('The database was gone and nobody had a backup.', 0.2, lines('The database was gone', 'and nobody had a backup.', 'Oops.'), true)?.n, 2, 'split: react after the end');
  assert.equal(follow('The database was gone and nobody had a backup.', 0.2, lines('The database was gone', 'and nobody had a backup.', 'Oops.'), false)?.n, 1, 'split: land on the start');
  assert.equal(follow('No.', 0.9, lines('No.', 'Yes.', 'Maybe.', 'No.'), true)?.n, 4, 'repeated lines: the nearest');
  assert.equal(follow('データが全部消えた。', 0.5, lines('こんにちは。', 'データが全部消えました。'), true)?.n, 2);
  assert.equal(follow(script, 0.5, lines('Something else entirely.', 'Oops.'), true), undefined);
});

test('scenes are not speech: a clip between two of them is a scene of its own', () => {
  const p = plan([beat({ id: 'a', afterLine: 1, asset: asset() }), beat({ id: 's', role: 'sound', onLine: 2, asset: asset({ id: 'pack:p/s' }) })]);
  p.video = { ...p.video, source: undefined, hasAudio: false, hasVideo: false, transcript: 'scenes', lines: [{ n: 1, start: 0, end: 5, text: 'Title', gap: 0 }, { n: 2, start: 5, end: 9, text: 'Button', gap: 0 }] };
  p.video.canvas = { ...canvas, duration: 9 };
  const t = compile(p);
  assert.deepEqual(t.issues, []);
  assert.deepEqual([t.items.find((i) => i.beat === 'a')!.mode, t.items.find((i) => i.beat === 'a')!.at, t.total], ['insert', 5, 11], 'exactly on the cut');
  near(t.items.find((i) => i.beat === 's')!.at, 7 - 2 / 30, 0.001); // waits with its scene
  assert.match(hyperframes(t, '/p/assets/memes', p.video), /New start times of scenes: 2 at 7s/);
  p.beats = [beat({ id: 'a', at: 6, asset: asset() })];
  assert.match(compile(p).issues[0]!.message, /middle of a scene/);
});

test('a voice-over is cut like footage, but as sound', () => {
  const p = plan([beat({ id: 'a', afterLine: 1, asset: asset() })]);
  p.video = { ...p.video, source: '/p/voice.mp3', hasVideo: false };
  const html = hyperframes(compile(p), '/p/assets/memes', p.video);
  assert.match(html, /<audio id="voice-2" class="clip" data-start="5\.0666" data-duration="16\.9333" data-media-start="3\.0667" data-track-index="10" src="assets\/voice\.mp3">/);
  assert.ok(!html.includes('YOUR-FOOTAGE'));
});

test('a film can end on a clip, even when the last line runs to the very end', () => {
  const p = plan([beat({ id: 'a', afterLine: 2, asset: asset() })]);
  p.video.canvas = { ...canvas, duration: 6 };
  const t = compile(p);
  assert.deepEqual(t.issues, []);
  assert.deepEqual([t.items[0]!.mode, t.items[0]!.at, t.total], ['insert', 6, 8]);
  assert.match(remotion(t, '/p/public/memes'), /PIECES[^=]*= \[\[0, 0, 180\]\]/);
});

test('a quick voice-over never waits for a meme', () => {
  const lines = [
    { n: 1, start: 0.2, end: 9.8, text: 'one two three', gap: 0.1, words: [['one', 0.2], ['two', 3], ['three', 4.5]] as [string, number][] },
    { n: 2, start: 9.9, end: 19.9, text: 'four five', gap: 0.1, words: [['four', 9.9], ['five', 19]] as [string, number][] },
  ];
  const narrated = (beats: Beat[], style: MemePlan['style'] = 'narrated') => compile({ ...plan(beats), style, video: { ...plan([]).video, lines } });
  const beats = () => [
    beat({ id: 'a', onLine: 1, onWord: 'two', asset: asset({ id: 'a' }) }),
    beat({ id: 'b', onLine: 1, onWord: 'three', asset: asset({ id: 'b' }) }),
    beat({ id: 'c', role: 'overlay', onLine: 2, onWord: 'five', asset: asset({ id: 'c' }) }),
  ];
  const t = narrated(beats());
  assert.deepEqual(t.issues, []);
  near(t.total, 20);
  assert.ok(t.items.every((i) => i.mode === 'over' && !i.hasAudio && i.duckDb === 0), 'silent, over the voice, voice untouched');
  near(t.items[0]!.hold, 1.5, 0.04); // makes way for the next one
  near(t.items[2]!.hold, 1, 0.04); // ends with the film
  assert.ok(narrated(beats(), 'balanced').total > 20, 'other styles still pause for a clip with sound');

  // Asking for sound or a pause still works, and so does ending on a clip once the voice is done.
  const [loud] = narrated([beat({ id: 'a', onLine: 1, onWord: 'two', mute: false, asset: asset() })]).items;
  assert.ok(loud!.hasAudio && loud!.mode === 'over' && loud!.duckDb < 0);
  const stop = narrated([beat({ id: 'a', afterLine: 1, mode: 'insert', asset: asset() })]);
  assert.ok(stop.items[0]!.hasAudio);
  near(stop.total, 22);
  const end = narrated([beat({ id: 'z', afterLine: 2, asset: asset() })]);
  assert.ok(end.items[0]!.mode === 'insert' && end.items[0]!.hasAudio);
});

test('a quick voice-over carries a meme every few seconds, and still pictures count', () => {
  assert.deepEqual(budget(318, 'narrated'), { min: 21, max: 45 });
  assert.deepEqual(kindsFor('cutaway', 'balanced'), ['clip']);
  assert.ok(kindsFor('cutaway', 'narrated').includes('image') && kindsFor('overlay', 'dry').includes('image'));
});

test('people cut off below stand on the bottom edge', () => {
  const wide = { width: 1920, height: 1080, fps: 30, duration: 10 };
  const box = overlayBox(wide, { width: 600, height: 600, grounded: true });
  near(box.y + box.h, 1);
  assert.ok(overlayBox(wide, { width: 600, height: 600 }).y < 0.1);
  const vertical = overlayBox(canvas, { width: 600, height: 600, grounded: true });
  assert.ok(vertical.y + vertical.h <= 0.8001, 'but not under the captions of vertical video');
});

test('finds cuts between screens that look alike, but not in moving pictures', () => {
  const film = (score: (i: number) => number) => findCuts(Array.from({ length: 60 }, (_, i) => [i / 30, score(i)] as [number, number]));
  assert.deepEqual(film((i) => (i === 30 ? 0.04 : 0)), [1]);
  assert.deepEqual(film((i) => (i === 30 ? 0.6 : 0.05)), [1]);
  assert.deepEqual(film((i) => (i === 30 ? 0.06 : 0.01)), [], 'a jump in busy footage');
  assert.deepEqual(film((i) => (i === 0 ? 1 : 0)), [], 'the first frame');
});

test('in a quick voice-over a meme keeps to the shot it comments on', () => {
  const lines = [{ n: 1, start: 0, end: 19.95, text: 'a b c', gap: 0.05, words: [['a', 2], ['b', 5.5], ['c', 9]] as [string, number][] }];
  const at = (beats: Beat[], cuts: number[], style: MemePlan['style'] = 'narrated') => compile({ ...plan(beats), style, video: { ...plan([]).video, lines, cuts } }).items[0]!;
  const overlay = (o: Partial<Beat> = {}) => [beat({ id: 'o', role: 'overlay', onLine: 1, onWord: 'b', asset: asset(), ...o })];
  near(at(overlay(), [6]).at, 6); // the joke's shot is about to appear: wait for it
  const leaves = at(overlay(), [7]);
  near(leaves.at, 5.5);
  near(leaves.hold, 1.5);
  near(at(overlay({ hold: 1.9 }), [7]).hold, 1.9); // a length someone asked for
  near(at(overlay({ offset: 0.1 }), [6]).at, 5.6, 0.02); // an exact time
  near(at(overlay(), [6], 'balanced').at, 5.5);
  const cutaway = (word: string) => [beat({ id: 'c', onLine: 1, onWord: word, asset: asset() })];
  near(at(cutaway('b'), [5.3]).at, 5.3); // no sliver of the new shot before it
  near(at(cutaway('b'), [7.7]).at, 5.7); // nor of the old one after it
  near(at(cutaway('b'), [6.5]).at, 5.5);
});

test('ending on a clip leaves no flash of the film behind it', () => {
  const lines = [{ n: 1, start: 1, end: 19.85, text: 'Bye.', gap: 0.15 }];
  for (const style of ['balanced', 'narrated'] as const) {
    const [end] = compile({ ...plan([beat({ id: 'z', afterLine: 1, asset: asset() })]), style, video: { ...plan([]).video, lines } }).items;
    near(end!.at, 20);
    assert.equal(end!.mode, 'insert');
  }
});

test('a video can open and close on a meme, in every style', () => {
  for (const style of ['dry', 'balanced', 'chaotic', 'narrated'] as const) {
    const p = plan([beat({ id: 'end', place: 'ending', asset: asset({ id: 'pack:p/z', duration: 7 }) }), beat({ id: 'mid', role: 'zoom', onLine: 2 }), beat({ id: 'start', place: 'opening', asset: asset() })], { style });
    p.video.cuts = [0.2, 1.9, 19.9];
    const t = compile(p);
    assert.deepEqual(t.issues, [], style);
    assert.deepEqual(t.items.map((i) => i.beat), ['start', 'mid', 'end']);
    const [start, mid, end] = t.items;
    assert.deepEqual([start!.at, start!.hold, start!.mode, start!.hasAudio], [0, 2, 'insert', true]);
    near(mid!.at, 6);
    assert.deepEqual([end!.at, end!.hold, end!.mode, end!.hasAudio, t.total], [22, 7, 'insert', true, 29]);
    assert.equal(momentsOf(p), 1, 'the opening and the ending come on top');
  }
});

test('an opening plays before a clip on the first line, an ending after a clip on the last one', () => {
  const p = plan([beat({ id: 'z', place: 'ending', asset: asset({ id: 'a' }) }), beat({ id: 'y', at: 20, asset: asset({ id: 'b' }) }), beat({ id: 'b', at: 0, asset: asset({ id: 'c' }) }), beat({ id: 'a', place: 'opening', asset: asset({ id: 'd' }) })]);
  assert.deepEqual(compile(p).items.map((i) => i.beat), ['a', 'b', 'y', 'z']);
});

test('one opening and one ending, and only as a cutaway', () => {
  const messages = (beats: Beat[]) => compile(plan(beats)).issues.filter((i) => i.level === 'error').map((i) => i.message).join(' ');
  assert.match(messages([beat({ id: 'a', place: 'opening', asset: asset() }), beat({ id: 'b', place: 'opening', asset: asset({ id: 'b' }) })]), /already has another opening/);
  assert.match(messages([beat({ id: 'a', place: 'ending', role: 'sound', asset: asset() })]), /Only a cutaway/);
});

test('an ending stays at the end when the film gets longer', () => {
  const p = plan([beat({ id: 'z', place: 'ending', asset: asset() })]);
  p.video.canvas = { ...canvas, duration: 31 };
  assert.equal(compile(p).items[0]!.at, 31);
});

test('a clip that touches the opening or the ending is not taken for an overlap', () => {
  for (const fps of [24, 25, 29.97, 30, 60]) {
    for (let k = 0; k < 60; k++) {
      const duration = 20 + k * 0.0137;
      const p = plan([
        beat({ id: 'o', place: 'opening', asset: asset({ id: 'a', duration: 1.337 + k * 0.011 }) }),
        beat({ id: 'first', at: 0, mode: 'over', asset: asset({ id: 'b', hasAudio: false }) }),
        beat({ id: 'last', at: 18.5 + k * 0.007, mode: 'over', asset: asset({ id: 'c', hasAudio: false }) }),
        beat({ id: 'e', place: 'ending', asset: asset({ id: 'd', duration: 3.211 }) }),
      ]);
      p.video.canvas = { ...canvas, fps, duration };
      assert.deepEqual(compile(p).issues.filter((i) => i.level === 'error'), [], `${fps} fps, ${duration} s`);
    }
  }
});

test('nothing hangs over into the ending', () => {
  const late = [
    beat({ id: 's', role: 'sound', at: 19, asset: asset({ id: 'b', duration: 3 }) }),
    beat({ id: 'v', role: 'overlay', at: 18.8, asset: asset({ id: 'c', duration: 3, hasAudio: false }) }),
    beat({ id: 'q', role: 'zoom', at: 19.2, hold: 1.5 }),
  ];
  const end = beat({ id: 'e', place: 'ending', asset: asset({ id: 'd' }) });
  const t = compile(plan([...late, end]));
  assert.deepEqual(t.issues.map((i) => `${i.level} ${i.beat}: ${i.message.split('.').slice(0, 2).join('.')}`), ['warning s: The ending cuts off its last 1.9s']);
  for (const i of t.items.filter((x) => x.beat !== 'e')) near(i.at + i.hold, 20);
  assert.deepEqual([t.items.at(-1)!.beat, t.items.at(-1)!.at], ['e', 20]);
  // Too little of it is left to be seen: say so.
  const tight = compile(plan([beat({ id: 'v', role: 'overlay', at: 19.7, asset: asset({ id: 'c', duration: 3 }) }), end]));
  assert.match(tight.issues.map((i) => i.message).join(' '), /Only 0\.3s of it plays before the ending/);
  // Without an ending the old warning stays.
  assert.match(compile(plan(late)).issues.map((i) => i.message).join(' '), /will be cut off/);
});

test('an opening is short, an ending may take its time', () => {
  const messages = (place: 'opening' | 'ending', duration: number) => compile(plan([beat({ id: 'a', place, asset: asset({ duration }) })])).issues.map((i) => i.message).join(' ');
  assert.equal(messages('opening', 4), '');
  assert.match(messages('opening', 6), /people leave an opening after about 4s/);
  assert.equal(messages('ending', 10), '');
  assert.match(messages('ending', 12), /an ending drags after about 10s/);
});

test('what has no room before the ending is an error, not a flash on top of it', () => {
  const end = beat({ id: 'e', place: 'ending', asset: asset({ id: 'd' }) });
  const p = plan([
    beat({ id: 'sticker', role: 'overlay', at: 20, asset: asset({ id: 'a' }) }),
    // One second of silence in front: nothing of it would be heard.
    beat({ id: 'boom', role: 'sound', at: 19.99, asset: asset({ id: 'b', duration: 1.6, onset: 1 }) }),
    end,
  ]);
  const t = compile(p);
  assert.deepEqual(t.issues.filter((i) => i.level === 'error').map((i) => i.beat), ['sticker', 'boom']);
  assert.deepEqual(t.items.map((i) => i.beat), ['e']);
});

test('a cutaway that ends a frame after the film does not collide with the ending', () => {
  const p = plan([beat({ id: 'm', afterLine: 2, asset: asset({ duration: 2.5, hasAudio: false }) }), beat({ id: 'e', place: 'ending', asset: asset({ id: 'd' }) })]);
  p.video.canvas = { ...canvas, duration: 8.012 };
  p.video.lines[1]!.end = 5.48;
  const t = compile(p);
  assert.deepEqual(t.issues, []);
  near(t.items[0]!.at + t.items[0]!.hold, t.items[1]!.at);
});

test('a green-screen clip that moved away from its background picture says so', () => {
  const at = (freeze: number, o: Partial<Beat>) => compile(plan([beat({ id: 'g', asset: asset({ freeze }), ...o })])).issues.map((i) => i.message).join(' ');
  assert.equal(at(19.9, { place: 'ending' }), '');
  assert.match(at(19.9, { place: 'opening' }), /renew the picture/);
  assert.match(at(3, { afterLine: 2 }), /renew the picture/);
  assert.equal(at(3, { afterLine: 1 }), '');
});
