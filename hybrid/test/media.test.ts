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
