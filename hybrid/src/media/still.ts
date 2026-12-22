import type { Sharp } from 'sharp';
import { ensureDir, paths, settings } from '../config.ts';
import { log } from '../util.ts';

/** Longest side kept. Overlays and full frames never need more, and the model works at 1024 anyway. */
const MAX_SIDE = 1920;

interface Pixels {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface Still {
  /** PNG, cropped to what is visible. */
  png: Buffer;
  width: number;
  height: number;
  transparent: boolean;
  /** The subject is cut off below, so it has to stand on the bottom of the frame. */
  grounded: boolean;
  /** How the background went away. */
  via?: 'already transparent' | 'flat background' | 'model';
}

const loadSharp = async (): Promise<(input?: string | Buffer | Uint8Array, o?: object) => Sharp> => (await import('sharp')).default as never;

const distance = (d: Uint8Array, i: number, c: readonly number[]) => Math.hypot(d[i]! - c[0]!, d[i + 1]! - c[1]!, d[i + 2]! - c[2]!);

/** The one colour around the picture, if there is one. The bottom doesn't count: people and drawings are cut off there. */
export function flatBackground({ data, width: w, height: h }: Pixels): [number, number, number] | undefined {
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x * 4);
  for (let y = 0; y < h * 0.6; y++) border.push(y * w * 4, (y * w + w - 1) * 4);
  const middle = [0, 1, 2].map((c) => border.map((i) => data[i + c]!).sort((a, b) => a - b)[border.length >> 1]!) as [number, number, number];
  return border.filter((i) => distance(data, i, middle) < 24).length >= border.length * 0.9 ? middle : undefined;
}

/** Label connected groups of marked pixels. */
function groups(marked: Uint8Array, w: number): { id: Int32Array; boxes: { left: number; right: number; top: number; bottom: number; area: number }[] } {
  const id = new Int32Array(marked.length).fill(-1);
  const boxes: { left: number; right: number; top: number; bottom: number; area: number }[] = [];
  for (let s = 0; s < marked.length; s++) {
    if (!marked[s] || id[s] !== -1) continue;
    const box = { left: w, right: 0, top: Infinity, bottom: 0, area: 0 };
    const stack = [s];
    id[s] = boxes.length;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w;
      const y = (p - x) / w;
      box.area++;
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q >= 0 && q < marked.length && marked[q] && id[q] === -1) (id[q] = boxes.length), stack.push(q);
      }
    }
    boxes.push(box);
  }
  return { id, boxes };
}

/** Steps from the marked pixels, up to `reach`, walking only where `open` allows. */
function steps(from: Uint8Array, reach: number, w: number, open?: (p: number) => boolean): Uint8Array {
  const out = new Uint8Array(from.length).fill(255);
  let ring: number[] = [];
  for (let p = 0; p < from.length; p++) if (from[p]) (out[p] = 0), ring.push(p);
  for (let d = 1; d <= reach && ring.length; d++) {
    const next: number[] = [];
    for (const p of ring) {
      const x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q >= 0 && q < from.length && out[q] === 255 && (!open || open(q))) (out[q] = d), next.push(q);
      }
    }
    ring = next;
  }
  return out;
}

/**
 * Clear a flat background from the top and the sides inwards. White inside a drawing stays, because its
 * outline stops the fill; that is what a segmentation model gets wrong on line art. Outlines have gaps and
 * people are drawn open at the bottom, so a second, careful fill (wide brush, each figure closed underneath)
 * shows where the first one slipped inside. Returns the share cleared.
 */
export function clearFlat({ data, width: w, height: h }: Pixels, bg: readonly number[]): number {
  const size = w * h;
  const off = new Float32Array(size);
  const line = new Uint8Array(size);
  for (let p = 0; p < size; p++) {
    off[p] = distance(data, p * 4, bg);
    if (off[p]! > 30) line[p] = 1;
  }

  const fill = (wall: Uint8Array, reach: number): Uint8Array => {
    const near = steps(wall, reach, w);
    const seeds = new Uint8Array(size);
    for (let x = 0; x < w; x++) if (near[x] === 255) seeds[x] = 1;
    // Down each side only to the first line: below it the figure itself may be cut off by the side.
    for (const x of [0, w - 1]) for (let y = 0; y < h && !wall[y * w + x]; y++) if (near[y * w + x] === 255) seeds[y * w + x] = 1;
    const free = groups(near.map((d) => (d === 255 ? 1 : 0)), w);
    const reached = new Set<number>();
    for (let p = 0; p < size; p++) if (seeds[p]) reached.add(free.id[p]!);
    const gone = new Uint8Array(size);
    for (let p = 0; p < size; p++) if (free.id[p] !== -1 && reached.has(free.id[p]!)) gone[p] = 1;
    // Then up to the line itself.
    const rest = steps(gone, reach + 1, w, (p) => !wall[p] && off[p]! < 48);
    for (let p = 0; p < size; p++) if (rest[p] !== 255) gone[p] = 1;
    return gone;
  };

  const small = Math.max(1, Math.round(Math.min(w, h) * 0.003));
  const joined = steps(line, small * 2, w);
  const figures = groups(joined.map((d) => (d === 255 ? 0 : 1)), w);
  const closed = Uint8Array.from(line);
  figures.boxes.forEach((box, g) => {
    if (box.right - box.left < w * 0.08) return;
    // The lower edge of the figure as a rubber band would draw it.
    const hull: [number, number][] = [];
    for (let x = box.left; x <= box.right; x++) {
      let y = box.bottom;
      while (y >= box.top && !(line[y * w + x] && figures.id[y * w + x] === g)) y--;
      if (y < box.top) continue;
      while (hull.length > 1) {
        const [a, b] = [hull.at(-2)!, hull.at(-1)!];
        if ((b[1] - a[1]) * (x - a[0]) > (y - a[1]) * (b[0] - a[0])) break;
        hull.pop();
      }
      hull.push([x, y]);
    }
    for (let i = 1; i < hull.length; i++) {
      const [a, b] = [hull[i - 1]!, hull[i]!];
      const n = Math.max(1, 2 * Math.max(b[0] - a[0], Math.abs(b[1] - a[1])));
      for (let k = 0; k <= n; k++) {
        const p = Math.round(a[1] + ((b[1] - a[1]) * k) / n) * w + Math.round(a[0] + ((b[0] - a[0]) * k) / n);
        closed[p] = 1;
        if (p % w < w - 1) closed[p + 1] = 1;
      }
    }
  });

  const gone = fill(line, small);
  const careful = fill(closed, Math.max(small + 1, Math.round(Math.min(w, h) * 0.015)));
  // What only the first fill cleared is either a gap (between two legs) or the inside of a drawing.
  // A drawing is mostly paper with a little ink; a solid thing with legs is mostly ink.
  const ink = figures.boxes.map(() => 0);
  for (let p = 0; p < size; p++) if (line[p]) ink[figures.id[p]!]!++;
  const area = (f: { left: number; right: number; top: number; bottom: number }) => (f.right - f.left + 1) * (f.bottom - f.top + 1);
  const slipped = groups(gone.map((g, p) => (g && !careful[p] ? 1 : 0)), w);
  const inside = slipped.boxes.map((s) => {
    const around = figures.boxes.map((f, g) => ({ f, g })).filter(({ f }) => f.left - 4 <= s.left && f.right + 4 >= s.right && f.top - 4 <= s.top);
    const nearest = around.sort((x, y) => area(x.f) - area(y.f))[0];
    return !!nearest && s.area > 0.15 * area(nearest.f) && ink[nearest.g]! < 0.3 * area(nearest.f);
  });
  let cleared = 0;
  for (let p = 0; p < size; p++) {
    if (gone[p] && slipped.id[p] !== -1 && inside[slipped.id[p]!]) gone[p] = 0;
    cleared += gone[p]!;
  }

  for (let p = 0; p < size; p++) {
    const i = p * 4;
    if (gone[p]) {
      data[i + 3] = 0;
      continue;
    }
    // Pixels next to the cleared part are a mix of line and background: make them see-through by that much.
    const x = p % w;
    const edge = (x > 0 && gone[p - 1]) || (x < w - 1 && gone[p + 1]) || (p >= w && gone[p - w]) || (p < size - w && gone[p + w]);
    if (!edge || off[p]! < 30) continue;
    const a = Math.min(1, off[p]! / 200);
    data[i + 3] = Math.round(255 * a);
    for (let c = 0; c < 3; c++) data[i + c] = Math.max(0, Math.min(255, Math.round((data[i + c]! - bg[c]! * (1 - a)) / a)));
  }
  return cleared / size;
}

/** The picture ends in a wide edge: whoever this is was cut off there, and would float anywhere but at the bottom. */
function cutOffBelow({ data, width: w, height: h }: Pixels): boolean {
  const shown = (y: number) => {
    let n = 0;
    for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3]! > 100) n++;
    return n;
  };
  let top = 0;
  let low = h - 1;
  while (low > 0 && shown(low) < 2) low--;
  while (top < low && shown(top) < 2) top++;
  let left = w;
  let right = 0;
  for (let p = 0; p < w * h; p++) if (data[p * 4 + 3]! > 100) [left, right] = [Math.min(left, p % w), Math.max(right, p % w)];
  const width = right - left + 1;
  let visible = 0;
  for (let p = 0; p < w * h; p++) if (data[p * 4 + 3]! > 100) visible++;
  // A whole rectangle is a picture in its own right, not a person.
  if (visible > 0.96 * width * (low - top + 1)) return false;
  const edge = Math.max(...[0, 1, 2].map((d) => shown(Math.max(0, low - d))));
  // Drawn shoulders don't end on one row; a pair of feet is narrow on every row.
  const lower = Math.max(...Array.from({ length: Math.round((low - top) * 0.05) + 1 }, (_, d) => shown(low - d)));
  return edge >= width * 0.45 || lower >= width * 0.6;
}

/** Templates come with an empty strip for a caption above or below the picture. Nobody needs it here. */
function dropCaptionBox(px: Pixels): Pixels {
  const { data, width: w, height: h } = px;
  const strip = (first: number, step: 1 | -1) => {
    const colour = [...data.subarray(first * w * 4, first * w * 4 + 3)];
    let n = 0;
    for (let y = first; n < h; y += step, n++) {
      let same = 0;
      for (let x = 0; x < w; x++) if (distance(data, (y * w + x) * 4, colour) < 24) same++;
      if (same < w * 0.985) break;
    }
    return n >= h * 0.06 ? n : 0;
  };
  const top = strip(0, 1);
  const bottom = top < h ? strip(h - 1, -1) : 0;
  const height = h - top - bottom;
  if (height === h || height < h * 0.3) return px;
  return { data: data.slice(top * w * 4, (top + height) * w * 4), width: w, height };
}

type Remover = (input: unknown) => Promise<{ data: Uint8Array; width: number; height: number; channels: number } | { data: Uint8Array; width: number; height: number; channels: number }[]>;
let loading: Promise<{ remove: Remover & { dispose?: () => Promise<unknown> }; RawImage: new (data: Uint8ClampedArray, w: number, h: number, c: 1 | 2 | 3 | 4) => unknown } | null> | undefined;
let idle: NodeJS.Timeout | undefined;
let queue: Promise<unknown> = Promise.resolve();

function load() {
  loading ??= (async () => {
    try {
      const t = Date.now();
      const tf = await import('@huggingface/transformers');
      tf.env.cacheDir = ensureDir(paths.models);
      const remove = (await tf.pipeline('background-removal', settings.cutoutModel, { dtype: settings.cutoutDtype as 'uint8' })) as unknown as Remover;
      log(`cut-out model ${settings.cutoutModel} ready in ${Date.now() - t}ms`);
      return { remove, RawImage: tf.RawImage as never };
    } catch (e) {
      log(`cut-outs unavailable: ${(e as Error).message}`);
      loading = undefined; // e.g. offline on first use: try again next time
      return null;
    }
  })();
  return loading;
}

/** One picture at a time, and let go of the model once nobody has needed it for a minute: it is a big one. */
function withModel(px: Pixels): Promise<Pixels | null> {
  const next = queue.then(async () => {
    const m = await load();
    if (!m) return null;
    clearTimeout(idle);
    const out = await m.remove(new m.RawImage(new Uint8ClampedArray(px.data), px.width, px.height, 4));
    const im = Array.isArray(out) ? out[0]! : out;
    idle = setTimeout(() => {
      loading = undefined;
      void m.remove.dispose?.();
    }, 60_000);
    idle.unref();
    if (im.channels !== 4 || im.data.length !== px.data.length) throw new Error('the cut-out model returned an unexpected picture');
    const data = new Uint8Array(im.data);
    // The model leaves a faint ghost where it wasn't sure: drop what is barely there, keep what mostly is.
    for (let i = 3; i < data.length; i += 4) data[i] = Math.max(0, Math.min(255, Math.round((data[i]! - 90) * 1.9)));
    return { data, width: im.width, height: im.height };
  });
  queue = next.catch(() => undefined);
  return next;
}

/** Load a picture and, if asked, take its background away. Without a way to do that it comes back as it was. */
export async function readStill(file: string | Buffer, { cutout = false, trim = false }: { cutout?: boolean; trim?: boolean }): Promise<Still> {
  const sharp = await loadSharp();
  const read = await sharp(file, { animated: false }).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true }).ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  let px: Pixels = { data: new Uint8Array(read.data), width: read.info.width, height: read.info.height };
  let clear = 0;
  for (let i = 3; i < px.data.length; i += 4) if (px.data[i]! < 128) clear++;
  let via: Still['via'] = clear > px.width * px.height * 0.02 ? 'already transparent' : undefined;

  // A strip around a drawing on plain paper is just the paper.
  const bg = via ? undefined : flatBackground(px);
  if (trim && !via && !bg) px = dropCaptionBox(px);
  if (cutout && !via) {
    if (bg) {
      const copy = { ...px, data: new Uint8Array(px.data) };
      const share = clearFlat(copy, bg);
      // Nearly everything gone means the fill ran into the subject.
      if (share > 0.05 && share < 0.92) [px, via] = [copy, 'flat background'];
    }
    if (!via && settings.cutout) {
      const cut = await withModel(px).catch((e: Error) => (log(`cut-out failed: ${e.message}`), null));
      let shown = 0;
      if (cut) for (let i = 3; i < cut.data.length; i += 4) if (cut.data[i]! > 128) shown++;
      if (cut && shown > px.width * px.height * 0.02) [px, via] = [cut, 'model'];
    }
  }

  const image = sharp(Buffer.from(px.data), { raw: { width: px.width, height: px.height, channels: 4 } });
  const out = await (via ? image.trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 8 }) : image).png().toBuffer({ resolveWithObject: true });
  return { png: out.data, width: out.info.width, height: out.info.height, transparent: !!via, grounded: !!via && cutOffBelow(px), ...(via ? { via } : {}) };
}
