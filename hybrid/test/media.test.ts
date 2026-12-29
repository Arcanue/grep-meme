import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

process.env.GREP_MEME_HOME = mkdtempSync(join(tmpdir(), 'grep-meme-media-'));
process.env.GREP_MEME_QUIET = '1';

const { findFfmpeg, run, sweep } = await import('../src/media/bin.ts');
const { prepareMeme, detectKeyColor } = await import('../src/media/prep.ts');
const { probe } = await import('../src/media/probe.ts');
const { previewLocal } = await import('../src/media/preview.ts');
const { hash } = await import('../src/util.ts');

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

test('finds uneven, noisy and compressed screens, but takes no purple background for one', { skip }, async () => {
  const kindOf = async (dark: string, light: string) => {
    const src = join(dir, `uneven-${dark}.mp4`);
    const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `gradients=s=320x180:r=25:d=1:c0=0x${dark}:c1=0x${light}:x0=0:y0=0:x1=320:y1=180:speed=0.00001`, '-vf', 'noise=alls=14:allf=t,drawbox=x=120:y=60:w=80:h=120:color=yellow:t=fill', '-c:v', 'libx264', '-crf', '38', '-pix_fmt', 'yuv420p', src]);
    assert.equal(r.code, 0, r.stderr);
    return (await detectKeyColor(src))?.kind;
  };
  assert.equal(await kindOf('007A2C', '30D868'), 'green');
  assert.equal(await kindOf('003590', '3A78E0'), 'blue');
  assert.equal(await kindOf('4A20B0', '6A38E8'), undefined);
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
  const src = await makeGreenScreen(); // 2 s
  await assert.rejects(prepareMeme({ input: src, start: 5, format: 'mp4', outDir: dir }), /past the end of the clip/);
  await assert.rejects(prepareMeme({ input: src, start: 1.5, end: 1, format: 'mp4', outDir: dir }), /must be after start/);
  await assert.rejects(prepareMeme({ input: src, start: Number.NaN, format: 'mp4', outDir: dir }), /must be a number/);
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes('.partial')), []);
});

test('fetch: concurrent identical fetches share one download; a failed one caches nothing', { skip }, async () => {
  const { createServer } = await import('node:http');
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
    assert.equal(basename(a.cachePath), `served-${hash(`url:${hash(url)}|mp4|||`, 8)}.mp4`, 'downloads made by earlier versions are still found');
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

test('a transparent still picture is seen as transparent (regression: ffmpeg 9 gave no frame to look at)', { skip }, async () => {
  const png = join(dir, 'clear.png');
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red@0.0:s=64x64,format=rgba', '-frames:v', '1', '-update', '1', png]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal((await probe(png)).hasAlpha, true);
});

test('prepare never replaces its input, also when the format decides the file name', { skip }, async () => {
  const src = await makeGreenScreen();
  const before = readFileSync(src);
  await assert.rejects(prepareMeme({ input: src, output: src, start: 0.5, end: 1 }), /would replace the input/);
  const webm = join(dir, 'own.webm');
  await prepareMeme({ input: src, output: webm, format: 'webm' });
  // Transparency needs webm, so this output becomes own.webm as well.
  await assert.rejects(prepareMeme({ input: webm, output: join(dir, 'own.mp4'), chromaKey: 'auto' }), /would replace the input/);
  assert.ok(readFileSync(src).equals(before));
});

test('crop to the subject follows it for the whole clip, not only at the start', { skip, timeout: 60_000 }, async () => {
  const src = join(dir, 'late.mp4');
  // Stands left for 11 s, then right.
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x00B140:s=320x180:d=14:r=10', '-f', 'lavfi', '-i', 'color=c=red:s=40x80:d=14:r=10', '-filter_complex', "[0][1]overlay=x='if(lt(t,11),20,250)':y=60", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  assert.equal(r.code, 0, r.stderr);
  const out = await prepareMeme({ input: src, chromaKey: 'auto', tight: true, format: 'webm', outDir: dir });
  assert.ok(out.info.width! >= 265, `width ${out.info.width}`);
});

test('delogo blurs only the box it is given', { skip }, async () => {
  const src = join(dir, 'logo.png');
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x180,drawbox=x=200:y=100:w=40:h=20:color=white:t=fill', '-frames:v', '1', '-update', '1', src]);
  assert.equal(r.code, 0, r.stderr);
  const mean = async (path: string) => Number(/YAVG=([\d.]+)/.exec((await run(ffmpeg!, ['-v', 'info', '-i', path, '-vf', 'crop=40:20:200:100,signalstats,metadata=print', '-f', 'null', '-'])).stderr)?.[1]);
  const out = await prepareMeme({ input: src, delogo: { x: 194, y: 94, w: 52, h: 32 }, format: 'png', outDir: dir });
  assert.ok((await mean(src)) > 200 && (await mean(out.path)) < 40, `${await mean(src)} → ${await mean(out.path)}`);
});

test('a webm replaced by one with another codec is read with the right decoder', { skip }, async () => {
  const src = join(dir, 'swap.webm');
  for (const codec of ['libvpx', 'libvpx-vp9']) {
    const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1', '-c:v', codec, '-b:v', '300k', src]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal((await prepareMeme({ input: src, format: 'mp4', outDir: dir })).info.width, 320);
  }
});

test('leftovers of killed downloads go after an hour, everything else stays', () => {
  const d = join(dir, 'scratch');
  mkdirSync(d);
  for (const n of ['x.raw-abc.mp4', 'new.raw-abc.mp4', 'kept.mp4']) writeFileSync(join(d, n), 'x');
  const old = new Date(Date.now() - 2 * 3600_000);
  for (const n of ['x.raw-abc.mp4', 'kept.mp4']) utimesSync(join(d, n), old, old);
  sweep(d, (n) => n.includes('.raw-'));
  assert.deepEqual(['x.raw-abc.mp4', 'new.raw-abc.mp4', 'kept.mp4'].map((n) => existsSync(join(d, n))), [false, true, true]);
});

test('sound boosted past full scale is still brought to the normal level', { skip }, async () => {
  const src = join(dir, 'loud.wav');
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=d=2:a=0.9', '-ar', '44100', src]);
  assert.equal(r.code, 0, r.stderr);
  const out = await prepareMeme({ input: src, volume: 12, loudnorm: true, format: 'wav', outDir: dir });
  const level = await run(ffmpeg!, ['-hide_banner', '-nostats', '-i', out.path, '-af', 'ebur128', '-f', 'null', '-']);
  const i = Number(/I:\s+(-?[\d.]+) LUFS/.exec(level.stderr.split('Summary:').at(-1) ?? '')?.[1]);
  assert.ok(Math.abs(i + 16) <= 3, `integrated loudness ${i} LUFS`);
});

test('transparency counts wherever it is: late in a GIF, or only in the corners', { skip }, async () => {
  const make = async (name: string, ...args: string[]) => {
    const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', ...args, join(dir, name)]);
    assert.equal(r.code, 0, r.stderr);
    return (await probe(join(dir, name))).hasAlpha;
  };
  const late = "color=c=red:s=80x80:r=10:d=4,format=rgba,geq=r=200:g=30:b=30:a='if(gte(T,2)*lt(X,40),0,255)',split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse";
  const corner = "color=c=red:s=1000x1000,format=rgba,geq=r=200:g=30:b=30:a='if(lt(X,7)*lt(Y,7),0,255)'";
  // By default ffmpeg's GIF encoder paints over the pixels that turn transparent later.
  assert.equal(await make('late.gif', late, '-gifflags', '-transdiff-offsetting'), true);
  assert.equal(await make('corner.png', corner, '-frames:v', '1', '-update', '1'), true);
  assert.equal(await make('solid.gif', 'color=c=red:s=80x80:r=10:d=1'), false);
  assert.equal(await make('solid.png', 'color=c=red:s=80x80,format=rgba', '-frames:v', '1', '-update', '1'), false);
});

test('a cut-out never replaces the picture it was made from, and long names work', { skip }, async () => {
  const src = join(dir, 'face.png');
  const r = await run(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=200x200,drawbox=x=60:y=60:w=80:h=80:color=red:t=fill', '-frames:v', '1', '-update', '1', src]);
  assert.equal(r.code, 0, r.stderr);
  const before = readFileSync(src);
  await assert.rejects(prepareMeme({ input: src, cutout: true, output: src }), /would replace the input/);
  await assert.rejects(prepareMeme({ input: src, cutout: true, delogo: { x: 1, y: 1, w: 9, h: 9 }, outDir: dir }), /Use delogo first/);
  assert.ok(readFileSync(src).equals(before));
  const long = join(dir, `${'a'.repeat(240)}.jpg`);
  assert.equal((await prepareMeme({ input: src, output: long })).path, long);
});
