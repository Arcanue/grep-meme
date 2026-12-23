import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.GREP_MEME_HOME = mkdtempSync(join(tmpdir(), 'grep-meme-media-'));
process.env.GREP_MEME_QUIET = '1';

const { findFfmpeg, run } = await import('../src/media/bin.ts');
const { prepareMeme, detectKeyColor } = await import('../src/media/prep.ts');
const { probe } = await import('../src/media/probe.ts');
const { previewLocal } = await import('../src/media/preview.ts');

const { ffmpeg } = findFfmpeg();
const skip = !ffmpeg && 'ffmpeg not installed';
const dir = mkdtempSync(join(tmpdir(), 'gm-media-'));

/** Synthetic "green screen meme": a red box moving over pure green, with a 440 Hz tone. */
async function makeGreenScreen(): Promise<string> {
  const out = join(dir, 'gs.mp4');
  const r = await run(ffmpeg!, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x00B140:s=640x360:d=2:r=25',
    '-f', 'lavfi', '-i', 'color=c=red:s=160x160:d=2:r=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-filter_complex', '[0][1]overlay=x=100+t*100:y=100[v]',
    '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out,
  ]);
  assert.equal(r.code, 0, r.stderr);
  return out;
}

test('detects green screen and keys it to VP9 alpha webm', { skip }, async () => {
  const src = await makeGreenScreen();
  const key = await detectKeyColor(src);
  assert.equal(key?.kind, 'green');
  const r = await prepareMeme({ input: src, chromaKey: 'auto', format: 'mp4', outDir: dir });
  assert.equal(r.format, 'webm', 'mp4 cannot hold alpha → switched to webm');
  assert.ok(r.info.hasAlpha, 'output should carry alpha');
  assert.ok(r.info.hasAudio, 'audio kept');
  assert.ok(Math.abs((r.info.duration ?? 0) - 2) < 0.3);
});

test('ProRes 4444 output for NLEs', { skip }, async () => {
  const src = await makeGreenScreen();
  const r = await prepareMeme({ input: src, chromaKey: 'green', format: 'mov', outDir: dir });
  assert.equal(r.info.videoCodec, 'prores');
  assert.ok(r.info.hasAlpha);
});

test('crop to 9:16, trim, speed and loudnorm', { skip }, async () => {
  const src = await makeGreenScreen();
  const r = await prepareMeme({ input: src, aspect: '9:16', start: 0.5, end: 1.5, speed: 2, loudnorm: true, outDir: dir });
  assert.equal(r.info.width, 1080);
  assert.equal(r.info.height, 1920);
  assert.ok((r.info.duration ?? 9) < 0.8, `duration ${r.info.duration}`);
});

test('loudnorm keeps a standard sample rate (regression: 96 kHz AAC)', { skip }, async () => {
  const src = await makeGreenScreen();
  const r = await prepareMeme({ input: src, loudnorm: true, format: 'mp4', outDir: dir });
  const { ffprobe } = findFfmpeg();
  const p = await run(ffprobe!, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', r.path]);
  assert.equal(p.code, 0, p.stderr);
  assert.equal(Number(p.stdout.trim()), 48000, `sample rate ${p.stdout.trim()}`);
});

test('audio extract to mp3 and gif export', { skip }, async () => {
  const src = await makeGreenScreen();
  const mp3 = await prepareMeme({ input: src, format: 'mp3', outDir: dir });
  assert.equal(mp3.info.hasVideo, false);
  assert.equal(mp3.info.audioCodec, 'mp3');
  const gif = await prepareMeme({ input: src, format: 'gif', outDir: dir });
  assert.equal(gif.info.videoCodec, 'gif');
  assert.ok((gif.info.width ?? 999) <= 480);
});

test('contact-sheet preview of a local file', { skip }, async () => {
  const src = await makeGreenScreen();
  const p = await previewLocal(src);
  assert.equal(p.mimeType, 'image/jpeg');
  assert.ok(Buffer.from(p.data, 'base64').length > 1000);
  const info = await probe(src);
  assert.ok(info.hasVideo && info.hasAudio);
});

test('opaque GIFs are not reported as transparent; GIFs with transparency are (regression: pal8/bgra)', { skip }, async () => {
  const opaque = join(dir, 'opaque.gif');
  const trans = join(dir, 'trans.gif');
  let r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x120:d=1:r=10', opaque]);
  assert.equal(r.code, 0, r.stderr);
  r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red@0.0:s=64x64:d=0.5:r=10,format=rgba,drawbox=x=10:y=10:w=20:h=20:color=blue:t=fill', '-vf', 'split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128', trans]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal((await probe(opaque)).hasAlpha, false);
  assert.equal((await probe(trans)).hasAlpha, true);
  // and an opaque GIF converted to webm is not encoded with an alpha plane
  const webm = await prepareMeme({ input: opaque, format: 'webm', outDir: dir });
  assert.equal(webm.info.hasAlpha, false);
});

test('two-pass loudnorm lands on -16 LUFS for a short clip', { skip }, async () => {
  const src = join(dir, 'quiet.wav');
  let r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=2,volume=-30dB', src]);
  assert.equal(r.code, 0, r.stderr);
  const out = await prepareMeme({ input: src, loudnorm: true, format: 'wav', outDir: dir });
  assert.ok(!out.notes.some((n) => n.includes('single pass')), out.notes.join('; '));
  r = await run(ffmpeg!, ['-hide_banner', '-nostats', '-i', out.path, '-af', 'ebur128', '-f', 'null', '-']);
  const i = Number(/I:\s+(-?[\d.]+) LUFS/.exec(r.stderr.split('Summary:').at(-1) ?? '')?.[1]);
  assert.ok(Math.abs(i + 16) <= 1, `integrated loudness ${i} LUFS`);
});

/** Synthetic template: 1 s silent title card → 1.5 s loud tone with motion → 2 s silent static end card. */
async function makeTemplate(): Promise<string> {
  const out = join(dir, 'template.mp4');
  const r = await run(ffmpeg!, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:d=1:r=25',
    '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1.5:r=25',
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=2:r=25',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=600:duration=1.5',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=2',
    '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0[v];[3][4][5]concat=n=3:v=0:a=1[a]',
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out,
  ]);
  assert.equal(r.code, 0, r.stderr);
  return out;
}

test('find_moment skips the title and end cards and returns the loud, moving part', { skip }, async () => {
  const { findMoment } = await import('../src/media/moment.ts');
  const r = await findMoment({ path: await makeTemplate() });
  const top = r.candidates[0]!;
  assert.ok(top, 'a candidate');
  assert.ok(top.start >= 0.8 && top.start <= 1.15, `start ${top.start}`);
  assert.ok(top.end >= 2.4 && top.end <= 2.8, `end ${top.end}`);
  assert.ok(r.still.some(([a, b]) => a <= 0.1 && b >= 0.9), `title card seen as static: ${JSON.stringify(r.still)}`);
  assert.ok(r.still.some(([a, b]) => a <= 2.6 && b >= 4.3), `end card seen as static: ${JSON.stringify(r.still)}`);
});

test('find_moment cue: uses a whisper CLI when present, notes its absence otherwise', { skip }, async () => {
  const { findMoment } = await import('../src/media/moment.ts');
  const { writeFileSync, chmodSync } = await import('node:fs');
  const src = await makeTemplate();
  // A stand-in for whisper-ctranslate2: writes word timings for "wow" at 3.0–3.4 s.
  const stub = join(dir, 'whisper-stub');
  writeFileSync(stub, `#!/bin/sh
out=""; lang=""
while [ $# -gt 0 ]; do case "$1" in --output_dir) out="$2"; shift;; --language) lang="$2"; shift;; esac; shift; done
echo "{\\"segments\\":[{\\"start\\":2.9,\\"end\\":3.5,\\"text\\":\\" Wow!\\",\\"words\\":[{\\"word\\":\\" Wow!\\",\\"start\\":3.0,\\"end\\":3.4}]}],\\"lang\\":\\"$lang\\"}" > "$out/template.json"
`);
  chmodSync(stub, 0o755);
  process.env.GREP_MEME_WHISPER = stub;
  try {
    const r = await findMoment({ path: src, cue: 'wow' });
    assert.match(r.candidates[0]!.reason, /heard "Wow!"/);
    assert.ok(r.candidates[0]!.start >= 2.8 && r.candidates[0]!.start <= 3.0);
  } finally {
    delete process.env.GREP_MEME_WHISPER;
  }
  process.env.GREP_MEME_WHISPER = join(dir, 'no-such-whisper');
  try {
    const r = await findMoment({ path: src, cue: 'wow' });
    assert.ok(r.notes.some((n) => n.includes('cue "wow"')), r.notes.join('; '));
    assert.ok(r.candidates.length >= 1, 'still ranks by sound and motion');
  } finally {
    delete process.env.GREP_MEME_WHISPER;
  }
});

test('watermark: finds a static text overlay on moving footage and delogo removes it', { skip }, async () => {
  const { detectWatermark } = await import('../src/media/watermark.ts');
  const src = join(dir, 'wm.mp4');
  // Moving footage (testsrc2) with a static "URL" burned into the bottom-right.
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:d=3:r=25', '-vf', "drawtext=text='www.memetest.example':fontsize=28:fontcolor=white:x=w-tw-40:y=h-th-30", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  assert.equal(r.code, 0, r.stderr);
  const wm = await detectWatermark(src);
  assert.equal(wm.where, 'bottom-right', JSON.stringify(wm));
  const b = wm.box!;
  // The text sits around x 940–1240, y 662–690.
  assert.ok(b.x >= 850 && b.x <= 960 && b.x + b.w >= 1220 && b.x + b.w <= 1279, `x range ${JSON.stringify(b)}`);
  assert.ok(b.y >= 630 && b.y <= 665 && b.y + b.h >= 685 && b.y + b.h <= 719 && b.h <= 70, `y range ${JSON.stringify(b)}`);
  const out = await prepareMeme({ input: src, delogo: 'auto', outDir: dir });
  assert.ok(out.notes.some((n) => n.startsWith('removed a watermark')), out.notes.join('; '));
});

test('watermark: a still image gives a reason instead of a guess', { skip }, async () => {
  const { detectWatermark } = await import('../src/media/watermark.ts');
  const src = join(dir, 'still.mp4');
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=640x360:d=1:r=1', '-vf', 'loop=loop=75:size=1:start=0,fps=25', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  assert.equal(r.code, 0, r.stderr);
  const wm = await detectWatermark(src);
  assert.equal(wm.box, undefined);
  assert.ok(wm.reason, 'explains why');
});

test('tight: keyed output is cropped to the moving subject, alpha kept', { skip }, async () => {
  const src = await makeGreenScreen(); // 640x360; 160px red box moving from x=100 to x≈300 at y=100
  const r = await prepareMeme({ input: src, chromaKey: 'auto', tight: true, format: 'webm', outDir: dir });
  assert.ok(r.info.hasAlpha);
  const w = r.info.width!;
  const h = r.info.height!;
  assert.ok(w >= 340 && w <= 420, `width ${w}`);
  assert.ok(h >= 160 && h <= 190, `height ${h}`);
  // Without keying there is nothing to crop to.
  const plain = await prepareMeme({ input: src, tight: true, format: 'mp4', outDir: dir });
  assert.equal(plain.info.width, 640);
  assert.ok(plain.notes.some((n) => n.includes('needs transparency')));
});

test('VP8 and VP9 webm inputs both decode (regression: libvpx-vp9 forced on every .webm)', { skip }, async () => {
  for (const [name, codec] of [['vp8', ['-c:v', 'libvpx', '-b:v', '300k']], ['vp9', ['-c:v', 'libvpx-vp9', '-b:v', '300k']]] as const) {
    const src = join(dir, `${name}.webm`);
    const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1', ...codec, src]);
    assert.equal(r.code, 0, r.stderr);
    const out = await prepareMeme({ input: src, format: 'mp4', outDir: dir });
    assert.equal(out.info.videoCodec, 'h264', name);
    const pv = await previewLocal(src);
    assert.ok(pv.data.length > 100, `${name} preview`);
  }
});

test('prepare: impossible trims fail clearly and leave no partial files', { skip }, async () => {
  const { readdirSync } = await import('node:fs');
  const src = await makeGreenScreen(); // 2 s
  await assert.rejects(prepareMeme({ input: src, start: 5, format: 'mp4', outDir: dir }), /past the end of the clip/);
  await assert.rejects(prepareMeme({ input: src, start: 1.5, end: 1, format: 'mp4', outDir: dir }), /must be after start/);
  await assert.rejects(prepareMeme({ input: src, start: Number.NaN, format: 'mp4', outDir: dir }), /must be a number/);
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes('.partial')), []);
});

test('fetch: concurrent identical fetches share one download; a failed one caches nothing', { skip }, async () => {
  const { createServer } = await import('node:http');
  const { readFileSync, readdirSync } = await import('node:fs');
  const { fetchMeme } = await import('../src/media/fetch.ts');
  const clip = join(dir, 'served.webm');
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=3', '-f', 'lavfi', '-i', 'sine=d=3', '-c:v', 'libvpx', '-b:v', '300k', '-c:a', 'libopus', '-shortest', clip]);
  assert.equal(r.code, 0, r.stderr);
  let hits = 0;
  const server = createServer((_q, res) => {
    hits++;
    res.writeHead(200, { 'content-type': 'video/webm' }).end(readFileSync(clip));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/served.webm`;
  try {
    const [a, b] = await Promise.all([fetchMeme({ url, format: 'mp4' }), fetchMeme({ url, format: 'mp4' })]);
    assert.equal(a.cachePath, b.cachePath);
    assert.equal(hits, 1, 'downloaded once');
    assert.ok((a.duration ?? 0) > 2.5);
    await assert.rejects(fetchMeme({ url, format: 'mp4', start: 50 }), /past the end/);
    const media = join(process.env.GREP_MEME_HOME!, 'cache', 'media');
    const left = readdirSync(media).filter((n) => n.includes('.raw-') || n.includes('.partial') || n.endsWith('.part'));
    assert.deepEqual(left, [], 'no raw/partial leftovers');
    await assert.rejects(fetchMeme({ url, format: 'mp4', start: 50 }), /past the end/, 'the failure was not cached as a success');
  } finally {
    server.close();
  }
});
