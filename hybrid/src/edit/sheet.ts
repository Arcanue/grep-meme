import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireFfmpeg, run, runBuffer } from '../media/bin.ts';
import { inputArgs } from '../media/probe.ts';
import { mapLimit } from '../util.ts';

/** One picture in a sheet: a frame of a video/image (file or URL), or the waveform of a sound. */
export type Cell = { src: string; at?: number } | { wave: string } | null;

/**
 * Tile rows of frames into one JPEG the agent can look at. Many ffmpeg builds can't draw text, so the
 * caller explains rows and columns in words. Cells that can't be read stay grey.
 */
export async function sheet(rows: Cell[][], cell: { w: number; h: number }): Promise<Buffer> {
  const { ffmpeg } = requireFfmpeg();
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const cells = rows.flatMap((r) => [...r, ...(new Array(cols - r.length).fill(null) as null[])]);
  const dir = mkdtempSync(join(tmpdir(), 'grep-meme-sheet-'));
  const { w, h } = cell;
  const bg = `color=c=0x5A5A5A:s=${w}x${h}:d=1`;
  try {
    await mapLimit(cells, 6, async (c, i) => {
      const out = join(dir, `${String(i).padStart(4, '0')}.png`);
      const blank = () => run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', bg, '-frames:v', '1', out]);
      if (!c) return blank();
      const args =
        'wave' in c
          ? ['-v', 'error', '-y', '-f', 'lavfi', '-i', bg, '-i', c.wave, '-filter_complex', `[1:a]aformat=channel_layouts=mono,showwavespic=s=${w}x${h}:colors=white[f];[0:v][f]overlay`, '-frames:v', '1', out]
          : ['-v', 'error', '-y', '-f', 'lavfi', '-i', bg, ...(c.at ? ['-ss', c.at.toFixed(3)] : []), ...inputArgs(c.src), '-filter_complex', `[1:v]setpts=PTS-STARTPTS,scale=${w}:${h}:force_original_aspect_ratio=decrease[f];[0:v][f]overlay=(W-w)/2:(H-h)/2`, '-frames:v', '1', out];
      const r = await run(ffmpeg, args, { timeoutMs: 30_000 }).catch(() => ({ code: 1 }));
      // Seeking past the last frame succeeds without writing a file, so make sure every cell exists.
      const ok = r.code === 0 && (await run(ffmpeg, ['-v', 'error', '-i', out, '-f', 'null', '-'])).code === 0;
      if (!ok) await blank();
    });
    return await runBuffer(ffmpeg, ['-v', 'error', '-framerate', '1', '-i', join(dir, '%04d.png'), '-vf', `tile=${cols}x${rows.length}:padding=6:margin=6:color=white`, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4', '-']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Cell size for a canvas shape, keeping the sheet readable but small. */
export function cellFor(width: number, height: number, long = 240): { w: number; h: number } {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return width >= height ? { w: long, h: even((long * height) / width) } : { w: even((long * width) / height), h: long };
}
