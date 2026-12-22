import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const root = mkdtempSync(join(tmpdir(), 'gm-still-'));
process.env.GREP_MEME_HOME = join(root, 'home');
process.env.GREP_MEME_QUIET = '1';
process.env.GREP_MEME_CUTOUT = '0'; // no model: only what plain arithmetic can do

const { readStill } = await import('../src/media/still.ts');
const { labelImage } = await import('../src/media/label.ts');
const { prepareMeme } = await import('../src/media/prep.ts');
const { findFfmpeg } = await import('../src/media/bin.ts');
const { entryToResult } = await import('../src/index/load.ts');
const { IndexEntrySchema } = await import('../src/index/schema.ts');
const skip = !findFfmpeg().ffmpeg && 'ffmpeg not installed';

const svg = (body: string, bg = '#fff', w = 400, h = 400) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${bg}"/>${body}</svg>`)).png().toBuffer();
const at = async (png: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (Math.round(y * (info.height - 1)) * info.width + Math.round(x * (info.width - 1))) * 4;
  return [...data.subarray(i, i + 4)] as [number, number, number, number];
};
/** Head and shoulders in outline: white inside, open at the bottom, with a gap in the line. */
const person = '<path d="M60 380 C60 300 140 290 150 250 C90 200 100 60 200 60 C300 60 310 200 250 250 C260 290 340 300 340 380" fill="none" stroke="#000" stroke-width="6"/><circle cx="170" cy="150" r="8"/><circle cx="230" cy="150" r="8"/>';

test('a drawing keeps its white face when the white page around it goes', async () => {
  for (const [name, gap] of [['closed', ''], ['with a gap', '<rect x="196" y="50" width="4" height="20" fill="#fff"/>']] as const) {
    const r = await readStill(await svg(person + gap), { cutout: true });
    assert.equal(r.via, 'flat background', name);
    assert.ok(r.transparent && r.grounded, name);
    assert.equal((await at(r.png, 0.02, 0.02))[3], 0, `${name}: page`);
    assert.deepEqual(await at(r.png, 0.5, 0.45), [255, 255, 255, 255], `${name}: face`);
    assert.deepEqual(await at(r.png, 0.5, 0.95), [255, 255, 255, 255], `${name}: chest`);
  }
});

test('the space between two legs is background, a whole picture is not a person', async () => {
  const table = await readStill(await svg('<path d="M100 100 H300 V360 H270 V160 H130 V360 H100 Z" fill="#a33"/>', '#cfe'), { cutout: true });
  assert.equal((await at(table.png, 0.5, 0.9))[3], 0);
  assert.equal((await at(table.png, 0.05, 0.5))[3], 255);
  assert.equal(table.grounded, false);
  const photo = await readStill(await svg('<rect x="40" y="40" width="320" height="320" fill="#26a"/>'), { cutout: true });
  assert.equal(photo.grounded, false);
});

test('without a flat background or a model the picture stays as it was', async () => {
  const busy = '<rect width="200" height="400" fill="#a22"/><rect x="200" width="200" height="200" fill="#2a2"/><rect x="200" y="200" width="200" height="200" fill="#22a"/>';
  const r = await readStill(await svg(busy), { cutout: true });
  assert.deepEqual([r.transparent, r.via, r.width, r.height], [false, undefined, 400, 400]);
  assert.equal((await readStill(await svg(person), {})).transparent, false);
});

test('labels are white with a black outline, fit their box and survive any text', async () => {
  for (const text of ['MY WEEKEND PROJECT', 'a < b && "c" </span>', 'मेरा प्रोजेक्ट', '私のせい']) {
    const { png, width, height } = await labelImage(text, { width: 400, height: 120 });
    assert.ok(width <= 400 && height <= 120 && width > 60, `${text}: ${width}x${height}`);
    const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    let white = 0;
    let black = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 250) data[i]! > 240 ? white++ : data[i]! < 15 && black++;
    assert.ok(white > 200 && black > 200, `${text}: ${white} white, ${black} black`);
  }
});

test('a cut-out with words becomes a transparent clip with the words beside it', { skip }, async () => {
  const input = join(root, 'person.png');
  await sharp(await svg(person)).toFile(input);
  const plain = await prepareMeme({ input, output: join(root, 'plain.png'), cutout: true });
  assert.match(plain.notes.join(), /background removed \(flat background\)/);
  const clip = await prepareMeme({ input, output: join(root, 'clip.webm'), cutout: true, label: 'THE AUTHOR', labelOutside: true, stillSeconds: 1, fps: 30, width: 300 });
  assert.ok(clip.info.hasAlpha && Math.abs(clip.info.duration! - 1) < 0.1);
  const ratio = plain.info.height! / plain.info.width!;
  assert.ok(clip.info.height! > 300 * ratio + 20, 'room for the words was added');
  const flat = await prepareMeme({ input, output: join(root, 'flat.mp4'), label: 'WORKS ON MY MACHINE', labelMargin: 0.08, stillSeconds: 1, fps: 30 });
  assert.deepEqual([flat.info.width, flat.info.height, flat.info.hasAlpha], [400, 400, false]);
});

test('index pictures are downloaded directly, not through a video site', () => {
  const entry = (kind: string, url: string) => entryToResult(IndexEntrySchema.parse({ id: 'some-meme', title: 'Some meme', kind, description: 'A meme for this test.', tags: ['x'], source: { url } }));
  const picture = entry('image', 'https://example.com/a/meme.JPEG?x=1');
  assert.equal(picture.recipe, undefined);
  assert.deepEqual([picture.media[0]!.format, picture.previewUrl], ['jpg', 'https://example.com/a/meme.JPEG?x=1']);
  assert.ok(entry('clip', 'https://www.youtube.com/watch?v=abcdefghijk').recipe);
});

test('the empty caption strip of a template goes, a drawing on plain paper stays whole', async () => {
  const photo = '<rect width="400" height="250" y="150" fill="#a63"/><rect width="150" height="250" y="150" fill="#36a"/>';
  const r = await readStill(await svg(photo), { trim: true });
  assert.deepEqual([r.width, r.height], [400, 250]);
  assert.equal((await readStill(await svg(photo), {})).height, 400);
  assert.equal((await readStill(await svg(person), { trim: true })).height, 400);
});
