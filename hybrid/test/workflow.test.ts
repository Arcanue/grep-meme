import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The whole video-first workflow on generated media. No network, no models.
const root = mkdtempSync(join(tmpdir(), 'gm-flow-'));
process.env.GREP_MEME_HOME = join(root, 'home');
process.env.GREP_MEME_QUIET = '1';
process.env.GREP_MEME_SEMANTIC = '0';
process.env.GREP_MEME_ASR = '0';
process.env.GREP_MEME_SOURCES = 'packs';
process.env.GREP_MEME_PACKS_OFFLINE = '1';

const { findFfmpeg, run, runBuffer } = await import('../src/media/bin.ts');
const { probe } = await import('../src/media/probe.ts');
const { prepareMeme } = await import('../src/media/prep.ts');
const { fetchMeme } = await import('../src/media/fetch.ts');
const { readVideo, describeVideo } = await import('../src/edit/read.ts');
const { castBeats, describeCast } = await import('../src/edit/cast.ts');
const { pickMemes } = await import('../src/edit/pick.ts');
const { placeMemes, describePlacement } = await import('../src/edit/deliver.ts');
const { loadPlan } = await import('../src/edit/plan.ts');

const { ffmpeg } = findFfmpeg();
const skip = !ffmpeg && 'ffmpeg not installed';
const video = join(root, 'talk.mp4');
const dir = join(root, 'proj', 'public', 'memes');
const srt = join(root, 'talk.srt');

const ff = async (...args: string[]) => {
  const r = await run(ffmpeg!, ['-v', 'error', '-y', ...args]);
  assert.equal(r.code, 0, r.stderr);
};
const pixel = async (file: string, t: number, crop = 'iw:ih:0:0') => {
  const b = await runBuffer(ffmpeg!, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `crop=${crop},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return [b[0]!, b[1]!, b[2]!] as const;
};
const is = (p: readonly number[], colour: 'red' | 'blue' | 'green') => {
  const i = { red: 0, green: 1, blue: 2 }[colour];
  return p.every((v, k) => (k === i ? v > 100 : v < 110)) && p[i]! > Math.max(...p.filter((_, k) => k !== i)) + 50;
};

const near = (a: number, b: number, tolerance = 0.05) => assert.ok(Math.abs(a - b) <= tolerance, `${a} should be about ${b}`);

before(async () => {
  if (skip) return;
  const media = join(root, 'home', 'packs', 'demo', 'media');
  mkdirSync(media, { recursive: true });
  // 8 s, vertical, blue then a cut to white at 5 s. "Speech" (tone) at 1-2 s and 3-4 s.
  await Promise.all([
    ff('-f', 'lavfi', '-i', 'color=c=blue:s=360x640:r=30:d=5', '-f', 'lavfi', '-i', 'color=c=white:s=360x640:r=30:d=3', '-f', 'lavfi', '-i', "aevalsrc='0.3*sin(2*PI*220*t)*(between(t,1,2)+between(t,3,4))':d=8:s=48000", '-filter_complex', '[0][1]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', video),
    // 6 s wide red clip whose only sound is at 3-5 s: the window should land there.
    ff('-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=25:d=6', '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*600*t)*between(t,3,5)':d=6:s=44100", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(media, 'reaction.mp4')),
    // Boom with 0.4 s of silence in front.
    ff('-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*80*t)*gte(t,0.4)*exp(-3*(t-0.4))':d=1.4:s=44100", join(media, 'boom.wav')),
    ff('-f', 'lavfi', '-i', 'color=c=0x00B140:s=200x200:r=25:d=2', '-vf', 'drawbox=x=60:y=60:w=80:h=140:color=red:t=fill', '-pix_fmt', 'yuv420p', join(media, 'sticker.mp4')),
    // Green-screen template: loudest while the screen is still empty; the subject walks in at 2 s.
    ff('-f', 'lavfi', '-i', 'color=c=0x00B140:s=360x640:r=25:d=6', '-f', 'lavfi', '-i', "aevalsrc='(0.8*lt(t,1.5)+0.2*gte(t,2.2))*sin(2*PI*500*t)':d=6:s=44100", '-vf', "drawbox=x=120:y=240:w=120:h=400:color=red:t=fill:enable='gte(t,2)'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(root, 'template.mp4')),
  ]);
  const item = (id: string, title: string, kind: string, ext: string, o = {}) => ({ id, title, kind, description: `${title} for tests`, tags: [kind], files: [{ path: `media/${id}.${ext}`, format: ext, role: 'main', sha256: id }], ...o });
  writeFileSync(join(root, 'home', 'packs', 'demo', 'pack.json'), JSON.stringify({ name: 'demo', license: 'CC0-1.0', rights: 'original', items: [
    item('reaction', 'Shocked reaction', 'clip', 'mp4', { duration: 6, has_audio: true }),
    item('boom', 'Deep boom', 'sfx', 'wav', { duration: 1.4, has_audio: true }),
    item('sticker', 'Thumbs up sticker', 'sticker', 'mp4', { duration: 2 }),
  ] }));
  writeFileSync(srt, '1\n00:00:01,000 --> 00:00:02,600\nWe shipped on Friday.\n\n2\n00:00:03,000 --> 00:00:04,000\nIt broke.\n');
});

test('read → cast → pick → confirm → place, offline', { skip, timeout: 120_000 }, async () => {
  const sha = () => createHash('sha256').update(readFileSync(video)).digest('hex');
  const original = sha();

  const read = await readVideo({ dir, video, transcript: srt });
  assert.deepEqual([read.plan.video.canvas.width, read.plan.video.canvas.height, read.plan.video.canvas.fps], [360, 640, 30]);
  const [one, two] = read.plan.video.lines;
  assert.ok(Math.abs(one!.end - 2) < 0.06, `caption end 2.6 should snap to the measured pause at 2.0, got ${one!.end}`);
  assert.ok(Math.abs(two!.gap - 4) < 0.1);
  assert.deepEqual(read.plan.video.cuts.map(Math.round), [5]);
  assert.ok(read.image!.length > 1000);
  assert.match(describeVideo(read.plan, read), /We shipped on Friday\./);

  const cast = await castBeats({ dir, beats: [
    { id: 'shock', role: 'cutaway', after_line: 1, moment: 'shocked reaction to a friday release', queries: ['shocked reaction'] },
    { id: 'boom', role: 'sound', on_line: 2, moment: 'boom on it broke', queries: ['deep boom'] },
    { id: 'punch', role: 'zoom', on_line: 2, moment: 'punch in' },
  ] });
  assert.deepEqual(cast.cast.map((b) => b.candidates[0]?.id), ['pack:demo/reaction', 'pack:demo/boom', undefined]);
  await assert.rejects(castBeats({ dir, beats: [{ role: 'sound', after_line: 40, moment: 'nope' }] }), /no line 40/);
  await assert.rejects(castBeats({ dir, beats: [{ role: 'sound', moment: 'no anchor' }] }), /exactly one of/);

  const picked = await pickMemes({ dir, picks: [{ beat: 'shock', choice: 'a', hold: 1.5 }, { beat: 'boom', choice: 'A' }] });
  assert.ok(picked.outcomes.every((o) => o.ok), JSON.stringify(picked.outcomes));
  const shock = loadPlan(dir).beats.find((b) => b.id === 'shock')!.asset!;
  assert.deepEqual([shock.width, shock.height], [360, 640], 'fitted to the video');
  assert.ok(Math.abs(shock.trim.start - 2.92) < 0.08, `window starts at the sound, got ${shock.trim.start}`);

  const blocked = await placeMemes({ dir, render: 'draft' });
  assert.equal(blocked.written.length, 0);
  assert.match(describePlacement(blocked), /has not been confirmed/);
  assert.ok(!existsSync(join(root, 'talk.memes.draft.mp4')));

  await pickMemes({ dir, confirm: ['shock', 'boom'] });
  const placed = await placeMemes({ dir, render: 'final', exports: ['remotion'] });
  assert.equal(placed.timeline.issues.filter((i) => i.level === 'error').length, 0);
  const out = placed.rendered!;
  assert.equal(out.path, join(root, 'talk.memes.mp4'));
  // 1 s of quiet is too short for a 1.5 s clip with sound, so the video pauses for it.
  assert.ok(Math.abs(out.duration - 9.5) < 0.1, `duration ${out.duration}`);
  const at = placed.timeline.items.find((i) => i.beat === 'shock')!.at;
  assert.ok(is(await pixel(out.path, at - 0.05), 'blue'));
  assert.ok(is(await pixel(out.path, at + 0.05, 'iw:ih/6:0:ih*5/12'), 'red'), 'clip on the first frame');
  assert.ok(is(await pixel(out.path, at + 1.4, 'iw:ih/6:0:ih*5/12'), 'red'));
  assert.ok(is(await pixel(out.path, at + 1.55), 'blue'));
  assert.ok(placed.image!.length > 1000);
  assert.ok(existsSync(join(root, 'proj', 'MemeTrack.tsx')));
  assert.match(readFileSync(join(dir, 'cues.md'), 'utf8'), /insert/);
  assert.equal(sha(), original, 'the original video is untouched');

  // A mono voice comes out as loud as it went in. ffmpeg on its own would lose 3 dB.
  const levelOf = async (file: string) => {
    const left = await runBuffer(ffmpeg!, ['-v', 'error', '-ss', '1.2', '-t', '0.5', '-i', file, '-af', 'pan=mono|c0=c0', '-f', 's16le', '-']);
    let sum = 0;
    for (let i = 0; i + 1 < left.length; i += 2) sum += left.readInt16LE(i) ** 2;
    return Math.sqrt(sum / (left.length / 2));
  };
  assert.ok(Math.abs((await levelOf(out.path)) / (await levelOf(video)) - 1) < 0.05);

  const boom = placed.timeline.items.find((i) => i.beat === 'boom')!;
  const hit = placed.timeline.items.find((i) => i.beat === 'punch')!;
  const onset = loadPlan(dir).beats.find((b) => b.id === 'boom')!.asset!.onset;
  assert.ok(Math.abs(boom.at + onset - (hit.at - 2 / 30)) < 0.02, 'the boom is heard two frames before the zoom');
});

test('re-reading keeps beats; rejecting moves on and cleans up', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'second');
  await readVideo({ dir: d, video, transcript: srt });
  await castBeats({ dir: d, beats: [{ id: 'x', role: 'cutaway', after_line: 2, moment: 'shocked reaction' }] });
  await pickMemes({ dir: d, picks: [{ beat: 'x', choice: 'A' }] });
  const file = loadPlan(d).beats[0]!.asset!.file;
  assert.ok(existsSync(join(d, file)));
  const again = await readVideo({ dir: d, video, transcript: srt });
  assert.equal(again.plan.beats[0]!.asset!.file, file);
  const r = await pickMemes({ dir: d, reject: [{ beat: 'x', reason: 'wrong face' }] });
  assert.ok(!existsSync(join(d, file)));
  assert.match(r.outcomes.at(-1)!.detail, /no candidates left/);
  const next = await castBeats({ dir: d, beats: [{ id: 'x', role: 'cutaway', after_line: 2, moment: 'shocked reaction' }], remove: [] });
  assert.equal(next.plan.beats.length, 1, 'same id replaces the beat');
});

test('a handwritten file is never replaced', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'own', 'public', 'memes');
  await readVideo({ dir: d, video, transcript: srt });
  await castBeats({ dir: d, beats: [{ role: 'zoom', on_line: 1, moment: 'punch in' }] });
  writeFileSync(join(root, 'own', 'MemeTrack.tsx'), '// mine');
  await assert.rejects(placeMemes({ dir: d, exports: ['remotion'] }), /not generated by grep-meme/);
  assert.equal(readFileSync(join(root, 'own', 'MemeTrack.tsx'), 'utf8'), '// mine');
  await assert.rejects(placeMemes({ dir: d, render: 'final', output: video }), /overwrite the original/);
});

test('green screens are keyed for overlays, stills become clips, blur keeps the size', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'files');
  const png = join(root, 'still.png');
  await ff('-f', 'lavfi', '-i', 'color=c=red:s=300x200:d=1', '-frames:v', '1', png);
  await readVideo({ dir: d, video, transcript: srt });
  await castBeats({ dir: d, beats: [{ id: 'still', role: 'overlay', after_line: 2, moment: 'a picture pops up' }, { id: 'key', role: 'overlay', kinds: ['clip'], at: 6, moment: 'green screen thing' }] });
  const r = await pickMemes({ dir: d, picks: [{ beat: 'still', file: png, hold: 1 }, { beat: 'key', file: join(root, 'home', 'packs', 'demo', 'media', 'sticker.mp4') }] });
  assert.ok(r.outcomes.every((o) => o.ok), JSON.stringify(r.outcomes));
  const [still, key] = loadPlan(d).beats.map((b) => b.asset!);
  assert.ok(Math.abs(still!.duration - 1) < 0.1);
  assert.equal(still!.rights, 'user-supplied');
  assert.ok(key!.hasAlpha, 'keyed');
  const blurred = await prepareMeme({ input: join(root, 'home', 'packs', 'demo', 'media', 'reaction.mp4'), output: join(root, 'blur.mp4'), width: 360, height: 640, fit: 'blur' });
  const info = await probe(blurred.path);
  assert.deepEqual([info.width, info.height], [360, 640]);
  assert.equal(readdirSync(d).filter((f) => f.endsWith('.webm')).length, 2);
});

test('phone video that is stored sideways is read upright', { skip, timeout: 60_000 }, async () => {
  const flat = join(root, 'flat.mp4');
  const phone = join(root, 'phone.mp4');
  await ff('-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', flat);
  await ff('-display_rotation', '90', '-i', flat, '-c', 'copy', phone);
  const d = join(root, 'phone');
  const { plan } = await readVideo({ dir: d, video: phone });
  assert.deepEqual([plan.video.canvas.width, plan.video.canvas.height], [360, 640]);
  await castBeats({ dir: d, beats: [{ role: 'zoom', at: 1, moment: 'punch in' }] });
  const { rendered } = await placeMemes({ dir: d, render: 'draft' });
  const out = await probe(rendered!.path);
  assert.deepEqual([out.width, out.height], [360, 640]);
});

test('a green-screen cutaway waits for its subject and plays over a freeze of the video', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'template');
  await readVideo({ dir: d, video, transcript: srt });
  await castBeats({ dir: d, beats: [{ id: 'walk', role: 'cutaway', after_line: 2, moment: 'they walk in', hold: 1.5 }] });
  const r = await pickMemes({ dir: d, picks: [{ beat: 'walk', file: join(root, 'template.mp4') }] });
  assert.match(r.outcomes[0]!.detail, /green screen removed/);
  const a = loadPlan(d).beats[0]!.asset!;
  assert.ok(a.trim.start >= 1.99, `starts when there is something to see, got ${a.trim.start}`);
  assert.deepEqual([a.width, a.height, a.hasAlpha], [360, 640, false]);
  assert.ok(Math.abs(a.duration - 1.5) < 0.1);
  const file = join(d, a.file);
  assert.ok(is(await pixel(file, 0.7, '60:200:150:420'), 'red'), 'the subject');
  assert.ok(is(await pixel(file, 0.7, '60:200:10:20'), 'blue'), 'the frame of the video behind it');
});

/** A pack of flat pictures with a yellow figure in front. */
const drawn = async (pack: string, colours: Record<string, string>, o = {}) => {
  const home = join(root, 'home', 'packs', pack);
  mkdirSync(join(home, 'media'), { recursive: true });
  for (const [id, colour] of Object.entries(colours)) await ff('-f', 'lavfi', '-i', `color=c=${colour}:s=360x640:r=25:d=1`, '-vf', 'drawbox=x=120:y=240:w=120:h=400:color=yellow:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(home, 'media', `${id}.mp4`));
  writeFileSync(join(home, 'pack.json'), JSON.stringify({ name: pack, license: 'CC0-1.0', rights: 'original', items: Object.keys(colours).map((id) => ({ id, title: id, kind: 'clip', files: [{ path: `media/${id}.mp4`, format: 'mp4', role: 'main' }], ...o })) }));
};
const like = (p: readonly number[], colour: readonly number[]) => assert.ok(p.every((v, i) => Math.abs(v - colour[i]!) <= 8), `${p} should be about ${colour}`);

test('a cutaway from a pack keeps a background of its own', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'backgrounds');
  await drawn('unsaid', { purple: '0x5A2BD0' });
  await drawn('said', { sky: '0x2563EB' }, { green_screen: false });
  await readVideo({ dir: d, video, transcript: srt });
  await castBeats({ dir: d, beats: [{ id: 'p', role: 'cutaway', after_line: 1, moment: 'purple', hold: 1 }, { id: 's', role: 'cutaway', after_line: 2, moment: 'blue', hold: 1 }] });
  const { plan, outcomes } = await pickMemes({ dir: d, picks: [{ beat: 'p', choice: 'pack:unsaid/purple' }, { beat: 's', choice: 'pack:said/sky' }] });
  assert.ok(outcomes.every((o) => o.ok && !/green screen/.test(o.detail)), JSON.stringify(outcomes));
  const [p, s] = plan.beats.map((b) => join(d, b.asset!.file));
  like(await pixel(p!, 0.5, '60:60:10:10'), [0x5a, 0x2b, 0xd0]);
  like(await pixel(s!, 0.5, '60:60:10:10'), [0x25, 0x63, 0xeb]);
});

test('a pack file that was redrawn under the same id is not taken from the cache', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'redrawn');
  const pick = async () => join(d, (await pickMemes({ dir: d, picks: [{ beat: 'x', choice: 'pack:art/figure' }] })).plan.beats[0]!.asset!.file);
  await drawn('art', { figure: 'red' });
  await readVideo({ dir: d, video, transcript: srt });
  await castBeats({ dir: d, beats: [{ id: 'x', role: 'cutaway', after_line: 1, moment: 'a figure', hold: 1 }] });
  like(await pixel(await pick(), 0.5, '60:60:10:10'), [255, 0, 0]);
  await drawn('art', { figure: 'white' });
  like(await pixel(await pick(), 0.5, '60:60:10:10'), [255, 255, 255]);
  const fetched = async () => (await fetchMeme({ id: 'pack:art/figure', audio: false })).cached;
  assert.deepEqual([await fetched(), await fetched()], [false, true], 'an unchanged file still is');
});

test('a film that is still being made: script, then voice-over, then placed', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'making', 'public', 'memes');
  const first = await readVideo({ dir: d, script: 'It broke. We shipped on Friday. It broke.', canvas: { width: 360, height: 640, fps: 30 } });
  assert.equal(first.plan.video.transcript, 'script');
  await castBeats({ dir: d, beats: [{ id: 'walk', role: 'cutaway', after_line: 3, moment: 'they walk in', hold: 1 }, { id: 'hit', role: 'zoom', on_line: 2, on_word: 'shipped', moment: 'punch in' }] });
  const r = await pickMemes({ dir: d, picks: [{ beat: 'walk', file: join(root, 'template.mp4') }] });
  assert.match(r.outcomes[0]!.detail, /dark background/, 'no picture to freeze yet');
  await pickMemes({ dir: d, confirm: ['walk'] });
  assert.match(describePlacement(await placeMemes({ dir: d, exports: ['remotion'] })), /estimates from a script/);

  // The recording drops the first line, so everything is numbered differently.
  const voice = join(root, 'voice.wav');
  await ff('-i', video, '-vn', voice);
  const { plan, notes, image } = await readVideo({ dir: d, video: voice, transcript: srt });
  assert.equal(image, undefined);
  assert.deepEqual([plan.video.canvas.width, plan.video.canvas.height, plan.video.hasVideo], [360, 640, false], 'keeps the size of the film');
  assert.deepEqual(plan.beats.map((b) => b.afterLine ?? b.onLine), [2, 1], notes.join(' '));
  const placed = await placeMemes({ dir: d, exports: ['remotion'] });
  assert.deepEqual(placed.timeline.issues.filter((i) => i.level === 'error'), []);
  assert.ok(Math.abs(placed.timeline.items.find((i) => i.beat === 'walk')!.srcAt - (4 + 2 / 30)) < 0.05);
  await assert.rejects(placeMemes({ dir: d, render: 'draft' }), /no picture to render onto/);
});

test('a silent film needs only its scenes, or its length', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'silent', 'public', 'memes');
  const { plan } = await readVideo({ dir: d, scenes: [{ text: 'Button', start: 2, end: 5 }, { text: 'Title', start: 0, end: 2 }], canvas: { width: 360, height: 640, fps: 30 } });
  assert.deepEqual([plan.video.lines.map((l) => l.text), plan.video.canvas.duration], [['Title', 'Button'], 5]);
  await assert.rejects(readVideo({ dir: d, scenes: [{ text: 'a', start: 0, end: 3 }, { text: 'b', start: 2, end: 5 }] }), /overlaps/);
  await assert.rejects(readVideo({ dir: join(root, 'none') }), /Pass what exists so far/);
  const bare = join(root, 'bare', 'public', 'memes');
  await readVideo({ dir: bare, canvas: { duration: 12 } });
  await castBeats({ dir: bare, beats: [{ role: 'zoom', at: 4, moment: 'the logo' }] });
  assert.equal((await placeMemes({ dir: bare, exports: ['remotion'] })).written.length, 2);
});

test('moving a beat keeps its clip, and your own file can be changed later', { skip, timeout: 60_000 }, async () => {
  const own = join(root, 'move', 'memes');
  const picture = join(root, 'my-face.png');
  await ff('-f', 'lavfi', '-i', 'color=c=white:s=300x300', '-vf', 'drawbox=x=90:y=60:w=120:h=240:color=red:t=fill', '-frames:v', '1', picture);
  await readVideo({ dir: own, video, transcript: srt });
  const joke = { id: 'face', role: 'overlay' as const, moment: 'me, on Friday', queries: ['proud'] };
  await castBeats({ dir: own, beats: [{ ...joke, after_line: 1 }] });
  const first = await pickMemes({ dir: own, picks: [{ beat: 'face', file: picture, label: 'ME' }], confirm: [] });
  assert.ok(first.outcomes.every((x) => x.ok), JSON.stringify(first.outcomes));
  await pickMemes({ dir: own, confirm: ['face'] });

  const moved = await castBeats({ dir: own, beats: [{ ...joke, after_line: 2 }] });
  const [b] = moved.plan.beats;
  assert.deepEqual([b!.afterLine, b!.label, b!.asset?.confirmed], [2, 'ME', true]);
  assert.match(describeCast({ ...moved, hasImage: false }), /Moved\. Keeps "my-face", confirmed/);

  const again = await pickMemes({ dir: own, picks: [{ beat: 'face', hold: 1, offset: 0.2 }] });
  assert.ok(again.outcomes.every((x) => x.ok), JSON.stringify(again.outcomes));
  assert.ok(Math.abs(again.plan.beats[0]!.asset!.duration - 1) < 0.1);
  assert.equal(again.plan.beats[0]!.asset!.id, `file:${picture}`);
  const other = await castBeats({ dir: own, beats: [{ ...joke, moment: 'another joke', after_line: 2 }] });
  assert.equal(other.plan.beats[0]!.asset, undefined);
});

test('a small figure on a big green screen is cropped to the figure', { skip, timeout: 60_000 }, async () => {
  const input = join(root, 'tiny.mp4');
  await ff('-f', 'lavfi', '-i', 'color=c=0x00B140:s=640x360:r=25:d=1', '-vf', 'drawbox=x=300:y=200:w=60:h=100:color=red:t=fill', '-pix_fmt', 'yuv420p', input);
  const r = await prepareMeme({ input, output: join(root, 'tiny.webm'), chromaKey: 'auto', tight: true });
  assert.ok(Math.abs(r.info.width! - 60) <= 6 && Math.abs(r.info.height! - 100) <= 6, `${r.info.width}x${r.info.height}`);
  assert.ok(r.info.hasAlpha && !r.cutOffBelow);
});

test('an opening and an ending: short clips play in full, places can be swapped, nothing else is', { skip, timeout: 90_000 }, async () => {
  const d = join(root, 'ends');
  const own = (name: string) => join(root, name);
  await Promise.all([['short', 3.4], ['mid', 7], ['long', 14]].map(([name, s]) =>
    ff('-f', 'lavfi', '-i', `color=c=red:s=360x640:r=30:d=${s}`, '-f', 'lavfi', '-i', `sine=f=500:d=${s}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', own(`${name}.mp4`))));
  await readVideo({ dir: d, video, transcript: srt });
  const open = { id: 'open', role: 'cutaway' as const, place: 'opening' as const, moment: 'what is this about' };
  const end = { id: 'end', role: 'cutaway' as const, place: 'ending' as const, moment: 'how it all went' };

  // One of each, looking at the plan as it will be.
  await assert.rejects(castBeats({ dir: d, beats: [open, { ...open, id: 'other' }] }), /would both be the opening/);
  await assert.rejects(castBeats({ dir: d, beats: [{ ...open, place: 'middle' as never }] }), /"opening" or "ending", not "middle"/);
  await assert.rejects(castBeats({ dir: d, beats: [{ ...open, offset: 1 }] }), /takes no offset/);
  await castBeats({ dir: d, beats: [open, end] });
  await assert.rejects(castBeats({ dir: d, beats: [{ ...open, id: 'other' }] }), /open and other would both be the opening/);
  await assert.rejects(pickMemes({ dir: d, picks: [{ beat: 'end', file: own('mid.mp4'), offset: 1 }] }), /takes no offset/);

  const lengths = async (a: string, b: string) => {
    const { plan, outcomes } = await pickMemes({ dir: d, picks: [{ beat: 'open', file: own(a) }, { beat: 'end', file: own(b) }] });
    assert.ok(outcomes.every((o) => o.ok), JSON.stringify(outcomes));
    return plan.beats.map((b) => Math.round(b.asset!.duration * 10) / 10);
  };
  assert.deepEqual(await lengths('mid.mp4', 'long.mp4'), [2.5, 4], 'too long: the best part');
  assert.deepEqual(await lengths('short.mp4', 'mid.mp4'), [3.4, 7], 'short enough: in full');

  // Skipping the first moment doesn't cost the last one.
  const later = await pickMemes({ dir: d, picks: [{ beat: 'open', file: own('short.mp4'), start: 0.4 }, { beat: 'end', start: 0.5 }] });
  assert.deepEqual(later.plan.beats.map((b) => Math.round(b.asset!.duration * 10) / 10), [3, 6.5]);
  await lengths('short.mp4', 'mid.mp4');

  // A mistake in one part of a call leaves the other parts undone, not half done.
  const files = () => loadPlan(d).beats.map((b) => [b.asset?.confirmed, existsSync(join(d, b.asset!.file))]);
  await assert.rejects(pickMemes({ dir: d, reject: [{ beat: 'open' }], confirm: ['end'], picks: [{ beat: 'end', offset: 0.5 }] }), /takes no offset/);
  assert.deepEqual(files(), [[false, true], [false, true]]);

  await pickMemes({ dir: d, confirm: ['open', 'end'] });
  const out = await placeMemes({ dir: d, render: 'draft' });
  assert.deepEqual(out.timeline.issues, []);
  near(out.timeline.total, 3.4 + 8 + 7);
  const file = out.rendered!.path;
  near((await probe(file)).duration!, 18.4, 0.1);
  assert.ok(is(await pixel(file, 1), 'red') && is(await pixel(file, 4.5), 'blue') && is(await pixel(file, 17), 'red'));

  // Swapping both in one call works, and each keeps its clip.
  const swapped = await castBeats({ dir: d, beats: [{ ...open, place: 'ending' }, { ...end, place: 'opening' }] });
  assert.deepEqual(swapped.plan.beats.map((b) => [b.id, b.place, !!b.asset]).sort(), [['end', 'opening', true], ['open', 'ending', true]]);
  assert.match(describeCast({ ...swapped, hasImage: false }), /end keeps the 7s it was cut to for the ending/);
});

test('a clip that moves from a line to the end keeps its cut, and says how to get all of it', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'moved');
  const seven = join(root, 'seven.mp4');
  await ff('-f', 'lavfi', '-i', 'color=c=red:s=360x640:r=30:d=7', '-f', 'lavfi', '-i', 'sine=f=500:d=7', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', seven);
  await readVideo({ dir: d, video, transcript: srt });
  const b = { id: 'x', role: 'cutaway' as const, moment: 'it broke' };
  await castBeats({ dir: d, beats: [{ ...b, after_line: 2 }] });
  const cut = (await pickMemes({ dir: d, picks: [{ beat: 'x', file: seven }] })).plan.beats[0]!.asset!.duration;
  near(cut, 2.5, 0.1);
  const moved = await castBeats({ dir: d, beats: [{ ...b, place: 'ending' }] });
  assert.equal(moved.plan.beats[0]!.asset!.duration, cut);
  assert.match(describeCast({ ...moved, hasImage: false }), /keeps the 2\.\d+s it was cut to for its line/);
  near((await pickMemes({ dir: d, picks: [{ beat: 'x', file: seven }] })).plan.beats[0]!.asset!.duration, 7, 0.1);
});

test('a green-screen ending freezes the last picture, also when the sound of the film runs on', { skip, timeout: 60_000 }, async () => {
  const film = join(root, 'tail.mp4');
  const d = join(root, 'tail');
  // 3 s of picture, 4 s of sound.
  await ff('-f', 'lavfi', '-i', 'color=c=blue:s=360x640:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=300:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', film);
  await readVideo({ dir: d, video: film, transcript: srt });
  await castBeats({ dir: d, beats: [{ id: 'e', role: 'cutaway', place: 'ending', moment: 'he walks in' }] });
  const { plan, outcomes } = await pickMemes({ dir: d, picks: [{ beat: 'e', file: join(root, 'template.mp4'), start: 2, end: 5 }] });
  assert.ok(outcomes[0]!.ok, outcomes[0]!.detail);
  const file = join(d, plan.beats[0]!.asset!.file);
  assert.equal((await probe(file)).hasVideo, true);
  assert.ok(is(await pixel(file, 1, '60:60:10:10'), 'blue') && is(await pixel(file, 1, '60:60:150:400'), 'red'));
});

test('a pick that fails leaves the clip that was there', { skip, timeout: 60_000 }, async () => {
  const d = join(root, 'keep');
  const text = join(root, 'broken.mp4');
  await readVideo({ dir: d, video, transcript: srt });
  await castBeats({ dir: d, beats: [{ id: 'k', role: 'cutaway', after_line: 2, moment: 'it broke' }] });
  const first = (await pickMemes({ dir: d, picks: [{ beat: 'k', file: join(root, 'home', 'packs', 'demo', 'media', 'reaction.mp4') }] })).plan.beats[0]!.asset!.file;
  // A picture whose data stops after the header: it can be looked at, but not prepared.
  await ff('-f', 'lavfi', '-i', 'testsrc=s=320x180:d=2', '-c:v', 'libx264', '-movflags', '+faststart', text);
  writeFileSync(text, readFileSync(text).subarray(0, 2500));
  const { outcomes, plan } = await pickMemes({ dir: d, picks: [{ beat: 'k', file: text }] });
  assert.equal(outcomes[0]!.ok, false, outcomes[0]!.detail);
  assert.equal(plan.beats[0]!.asset!.file, first);
  assert.ok(existsSync(join(d, first)));
});

test('a film goes on after the last word of its voice-over', { skip, timeout: 60_000 }, async () => {
  const voice = join(root, 'voice.wav');
  await ff('-f', 'lavfi', '-i', 'sine=f=300:d=4', voice);
  const { plan } = await readVideo({ dir: join(root, 'longer'), video: voice, transcript: srt, scenes: [{ start: 0, end: 4, text: 'talk' }, { start: 4, end: 6.5, text: 'logo' }] });
  assert.equal(plan.video.canvas.duration, 6.5);
});
