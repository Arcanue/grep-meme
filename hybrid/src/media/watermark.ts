import { requireFfmpeg, runBuffer } from './bin.ts';
import { inputArgs, probe } from './probe.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WatermarkResult {
  box?: Box;
  /** Which band of the picture it sits in, e.g. "bottom-right". */
  where?: string;
  /** Why nothing was returned, when nothing was. */
  reason?: string;
}

const AW = 640; // analysis width
const K = 16; // frames sampled

/**
 * Find a burned-in watermark (channel URL, logo) in a video: a block of edges that stays in exactly the
 * same place in every frame while the footage under it moves. Works on the picture area inside any
 * letter/pillarbox bars. Footage that does not move at all (a still photo with a sound) cannot be told
 * apart from its overlay this way: then it returns a reason and you pass delogo {x,y,w,h} yourself.
 */
export async function detectWatermark(input: string, start?: number, end?: number): Promise<WatermarkResult> {
  const { ffmpeg } = requireFfmpeg();
  const info = await probe(input);
  if (!info.hasVideo || !info.width || !info.height) return { reason: 'no video stream' };
  const W = AW;
  const H = Math.max(2, Math.round((AW * info.height) / info.width / 2) * 2);
  const N = W * H;
  // Skip the first/last 8 % (fades, title and end cards) of the analysed range.
  const s0 = start ?? 0;
  const s1 = end ?? info.duration ?? s0 + 5;
  const span = Math.max(0.5, s1 - s0);
  const a = s0 + span * 0.08;
  const b = s1 - span * 0.08;
  const fps = (K / Math.max(0.2, b - a)).toFixed(4);
  let buf: Buffer;
  try {
    buf = await runBuffer(ffmpeg, ['-v', 'error', '-ss', String(a), '-to', String(b), ...inputArgs(input), '-an', '-vf', `fps=${fps},scale=${W}:${H},format=gray`, '-f', 'rawvideo', '-'], 120_000);
  } catch (e) {
    return { reason: `could not decode frames (${(e as Error).message.split('\n')[0]})` };
  }
  const F = Math.floor(buf.length / N);
  if (F < 4) return { reason: 'clip too short to tell an overlay from the footage' };

  // Picture area: rows/columns that are ever brighter than black bars.
  const colMax = new Uint8Array(W);
  const rowMax = new Uint8Array(H);
  for (let f = 0; f < F; f++)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const v = buf[f * N + y * W + x]!;
        if (v > colMax[x]!) colMax[x] = v;
        if (v > rowMax[y]!) rowMax[y] = v;
      }
  const x0 = Math.max(0, colMax.findIndex((v) => v > 30));
  const x1 = W - 1 - Math.max(0, [...colMax].reverse().findIndex((v) => v > 30));
  const y0 = Math.max(0, rowMax.findIndex((v) => v > 30));
  const y1 = H - 1 - Math.max(0, [...rowMax].reverse().findIndex((v) => v > 30));
  if (x1 - x0 < 40 || y1 - y0 < 40) return { reason: 'picture area too small' };

  // Persistent edge strength: 25th percentile over frames of the Sobel magnitude (a percentile, not the
  // minimum, so a few frames where the mark is covered or faded do not erase it).
  const m = 3; // stay away from the bar edges, which are persistent too
  const ax0 = x0 + m, ax1 = x1 - m, ay0 = y0 + m, ay1 = y1 - m;
  const P = new Float32Array(N);
  const q = Math.floor((F - 1) * 0.25);
  const mags = new Float32Array(F);
  for (let y = ay0; y <= ay1; y++)
    for (let x = ax0; x <= ax1; x++) {
      for (let f = 0; f < F; f++) {
        const i = f * N + y * W + x;
        const gx = -buf[i - W - 1]! - 2 * buf[i - 1]! - buf[i + W - 1]! + buf[i - W + 1]! + 2 * buf[i + 1]! + buf[i + W + 1]!;
        const gy = -buf[i - W - 1]! - 2 * buf[i - W]! - buf[i - W + 1]! + buf[i + W - 1]! + 2 * buf[i + W]! + buf[i + W + 1]!;
        mags[f] = Math.abs(gx) + Math.abs(gy);
      }
      mags.sort();
      P[y * W + x] = mags[q]!;
    }
  const T = 60;
  let total = 0;
  let area = 0;
  for (let y = ay0; y <= ay1; y++) for (let x = ax0; x <= ax1; x++) {
    area++;
    if (P[y * W + x]! > T) total++;
  }
  const globalDensity = total / Math.max(1, area);
  if (globalDensity > 0.06) return { reason: 'the footage barely moves, so an overlay cannot be told apart from it; pass delogo {x,y,w,h} (source pixels) instead' };

  // Candidate bands of the picture area: four corners and top/bottom centre.
  const pw = ax1 - ax0, ph = ay1 - ay0;
  const bw = Math.round(pw * 0.45), bh = Math.round(ph * 0.2);
  const bands: { where: string; x: number; y: number }[] = [
    { where: 'top-left', x: ax0, y: ay0 },
    { where: 'top-right', x: ax1 - bw, y: ay0 },
    { where: 'bottom-left', x: ax0, y: ay1 - bh },
    { where: 'bottom-right', x: ax1 - bw, y: ay1 - bh },
    { where: 'top', x: ax0 + Math.round((pw - bw) / 2), y: ay0 },
    { where: 'bottom', x: ax0 + Math.round((pw - bw) / 2), y: ay1 - bh },
  ];
  let best: { where: string; x: number; y: number; n: number } | undefined;
  for (const band of bands) {
    let n = 0;
    for (let y = band.y; y < band.y + bh; y++) for (let x = band.x; x < band.x + bw; x++) if (P[y * W + x]! > T) n++;
    if (!best || n > best.n) best = { ...band, n };
  }
  const density = best ? best.n / (bw * bh) : 0;
  // Compare with the rest of the picture (the band itself excluded): an overlay is a clear outlier.
  const restDensity = best ? (total - best.n) / Math.max(1, area - bw * bh) : 1;
  if (!best || best.n < 25 || density < Math.max(0.004, restDensity * 2)) return { reason: 'no static overlay found' };

  // The mark itself: on a grid of 6×6-pixel cells, keep dense cells, join them horizontally (letters of a
  // URL are separate blobs) and take the largest connected group. A band-wide bounding box also swallowed
  // unrelated static detail in the same corner.
  const C = 6;
  const gw = Math.ceil(bw / C);
  const gh = Math.ceil(bh / C);
  const dense = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      let n = 0;
      let tot = 0;
      for (let y = gy * C; y < Math.min(bh, gy * C + C); y++)
        for (let x = gx * C; x < Math.min(bw, gx * C + C); x++) {
          tot++;
          if (P[(best.y + y) * W + best.x + x]! > T) n++;
        }
      if (n / tot >= 0.15) dense[gy * gw + gx] = 1;
    }
  const label = new Int32Array(gw * gh).fill(-1);
  let bestComp: { n: number; gx0: number; gx1: number; gy0: number; gy1: number } | undefined;
  for (let i = 0; i < dense.length; i++) {
    if (!dense[i] || label[i]! >= 0) continue;
    const comp = { n: 0, gx0: gw, gx1: -1, gy0: gh, gy1: -1 };
    const stack = [i];
    label[i] = i;
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % gw;
      const cy = (c - cx) / gw;
      comp.n++;
      comp.gx0 = Math.min(comp.gx0, cx);
      comp.gx1 = Math.max(comp.gx1, cx);
      comp.gy0 = Math.min(comp.gy0, cy);
      comp.gy1 = Math.max(comp.gy1, cy);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const j = ny * gw + nx;
          if (dense[j] && label[j]! < 0) {
            label[j] = i;
            stack.push(j);
          }
        }
    }
    if (!bestComp || comp.n > bestComp.n) bestComp = comp;
  }
  if (!bestComp || bestComp.n < 2) return { reason: 'no static overlay found' };
  // Tighten to the text line: keep the densest run of rows (text is a thin, dense horizontal strip),
  // then the columns that have edges within those rows.
  const gx0p = bestComp.gx0 * C;
  const gx1p = Math.min(bw - 1, bestComp.gx1 * C + C - 1);
  const gy0p = bestComp.gy0 * C;
  const gy1p = Math.min(bh - 1, bestComp.gy1 * C + C - 1);
  const on = (x: number, y: number) => P[(best.y + y) * W + best.x + x]! > T;
  const rowN: number[] = [];
  for (let y = gy0p; y <= gy1p; y++) {
    let n = 0;
    for (let x = gx0p; x <= gx1p; x++) if (on(x, y)) n++;
    rowN.push(n);
  }
  const [ry0, ry1] = densestRun(rowN, 0.3, 2).map((v) => v + gy0p) as [number, number];
  const colN: number[] = [];
  for (let x = gx0p; x <= gx1p; x++) {
    let n = 0;
    for (let y = ry0; y <= ry1; y++) if (on(x, y)) n++;
    colN.push(n);
  }
  const [cx0, cx1] = densestRun(colN, 0.15, Math.max(6, Math.round((ry1 - ry0 + 1) * 0.8))).map((v) => v + gx0p) as [number, number];
  const pad = 4;
  const sx = info.width / W;
  const sy = info.height / H;
  let bx = Math.floor((best.x + cx0 - pad) * sx);
  let by = Math.floor((best.y + ry0 - pad) * sy);
  let bx1 = Math.ceil((best.x + cx1 + 1 + pad) * sx);
  let by1 = Math.ceil((best.y + ry1 + 1 + pad) * sy);
  // delogo needs the box strictly inside the frame.
  bx = Math.max(1, bx);
  by = Math.max(1, by);
  bx1 = Math.min(info.width - 2, bx1);
  by1 = Math.min(info.height - 2, by1);
  if (bx1 - bx < 4 || by1 - by < 4) return { reason: 'no static overlay found' };
  return { box: { x: bx, y: by, w: bx1 - bx, h: by1 - by }, where: best.where };
}

/**
 * In a profile (counts per row or column), the run with the most mass among entries ≥ frac × max,
 * bridging gaps up to `gap` entries (letter spacing). Returns [first, last] indices.
 */
function densestRun(counts: number[], frac: number, gap: number): [number, number] {
  const max = Math.max(...counts);
  const thr = Math.max(1, max * frac);
  let best: [number, number, number] = [0, counts.length - 1, -1];
  let i = 0;
  while (i < counts.length) {
    if (counts[i]! < thr) {
      i++;
      continue;
    }
    let j = i;
    let mass = 0;
    let last = i;
    while (j < counts.length && j - last <= gap) {
      if (counts[j]! >= thr) {
        last = j;
        mass += counts[j]!;
      }
      j++;
    }
    if (mass > best[2]) best = [i, last, mass];
    i = last + 1;
  }
  return [best[0], best[1]];
}

/** Clamp a user-supplied box into the frame for ffmpeg delogo (which rejects boxes touching the edge). */
export function clampBox(b: Box, width: number, height: number): Box {
  const x = Math.max(1, Math.min(width - 3, Math.round(b.x)));
  const y = Math.max(1, Math.min(height - 3, Math.round(b.y)));
  const w = Math.max(2, Math.min(width - 1 - x - 1, Math.round(b.w)));
  const h = Math.max(2, Math.min(height - 1 - y - 1, Math.round(b.h)));
  return { x, y, w, h };
}
