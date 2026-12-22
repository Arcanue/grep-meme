import { existsSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { ensureDir, paths } from '../config.ts';
import { hash } from '../util.ts';
import { requireFfmpeg, run, runBuffer } from './bin.ts';
import { inputArgs, probe, type ProbeInfo } from './probe.ts';

export const VIDEO_FORMATS = ['mp4', 'webm', 'mov', 'gif'] as const;
export const AUDIO_FORMATS = ['mp3', 'wav', 'm4a', 'ogg'] as const;
export const IMAGE_FORMATS = ['png', 'jpg', 'webp'] as const;
export type OutFormat = (typeof VIDEO_FORMATS)[number] | (typeof AUDIO_FORMATS)[number] | (typeof IMAGE_FORMATS)[number];
export const ALL_FORMATS = [...VIDEO_FORMATS, ...AUDIO_FORMATS, ...IMAGE_FORMATS] as const;

export const ASPECTS: Record<string, [number, number]> = {
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '4:3': [1440, 1080],
};

export interface PrepOptions {
  input: string;
  /** Explicit output path. Otherwise <outDir>/<input-name>.<suffix>.<format>. */
  output?: string;
  outDir?: string;
  format?: OutFormat;
  start?: number;
  end?: number;
  /** 'auto' samples the frame border; 'green' | 'blue' | '#RRGGBB'. */
  chromaKey?: string | false;
  similarity?: number;
  blend?: number;
  /** Remove green/blue colour spill on edges after keying (default true). */
  despill?: boolean;
  /** Remove letterbox / black bars (cropdetect). */
  autoCrop?: boolean;
  aspect?: string;
  /** cover = fill and crop, contain = pad, blur = whole frame over a blurred copy of itself. */
  fit?: 'cover' | 'contain' | 'blur';
  width?: number;
  height?: number;
  fps?: number;
  speed?: number;
  loudnorm?: boolean;
  /** Gain in dB (e.g. -6). */
  volume?: number;
  mute?: boolean;
  /** Always two channels. Mono plays at full level on both sides, as players do; ffmpeg alone would drop it by 3 dB. */
  stereo?: boolean;
  fadeIn?: number;
  fadeOut?: number;
  /** Turn a still image into a clip of this many seconds. */
  stillSeconds?: number;
}

export interface PrepResult {
  path: string;
  format: OutFormat;
  keyColor?: string;
  info: ProbeInfo;
  notes: string[];
}

const hex = (r: number, g: number, b: number) => '0x' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('').toUpperCase();

/** Sample the border of a frame and return the key colour if it looks like a green/blue screen. */
export async function detectKeyColor(input: string, at = 0.5): Promise<{ color: string; kind: 'green' | 'blue' } | undefined> {
  const { ffmpeg } = requireFfmpeg();
  const N = 32;
  let buf: Buffer;
  try {
    buf = await runBuffer(ffmpeg, ['-v', 'error', '-ss', String(at), ...inputArgs(input), '-frames:v', '1', '-vf', `scale=${N}:${N}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    if (buf.length < N * N * 3) {
      buf = await runBuffer(ffmpeg, ['-v', 'error', ...inputArgs(input), '-frames:v', '1', '-vf', `scale=${N}:${N}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    }
  } catch {
    return undefined;
  }
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (x > 2 && x < N - 3 && y > 2 && y < N - 3) continue; // border ring only
      const i = (y * N + x) * 3;
      r += buf[i]!;
      g += buf[i + 1]!;
      b += buf[i + 2]!;
      n++;
    }
  }
  if (!n) return undefined;
  r /= n; g /= n; b /= n;
  if (g > 90 && g > r * 1.35 && g > b * 1.35) return { color: hex(r, g, b), kind: 'green' };
  if (b > 90 && b > r * 1.35 && b > g * 1.15) return { color: hex(r, g, b), kind: 'blue' };
  return undefined;
}

/**
 * True when cropping to w:h:x:y removes bars around a picture. A title card or a dark scene also has
 * black edges, but there the detected box is small or off-centre, and cropping would zoom into the text.
 */
export function looksLikeBars(crop: string, width: number, height: number): boolean {
  const [w, h, x, y] = crop.split(':').map(Number) as [number, number, number, number];
  if (!(w > 0 && h > 0) || (w === width && h === height)) return false;
  const centred = Math.abs(x + w / 2 - width / 2) <= width * 0.04 && Math.abs(y + h / 2 - height / 2) <= height * 0.04;
  const area = (w * h) / (width * height);
  const spansOneSide = w >= width * 0.96 || h >= height * 0.96;
  return centred && area >= (spansOneSide ? 0.3 : 0.45);
}

async function detectCrop(input: string, start = 0): Promise<string | undefined> {
  const { ffmpeg } = requireFfmpeg();
  const r = await run(ffmpeg, ['-hide_banner', '-ss', String(start), ...inputArgs(input), '-t', '3', '-vf', 'cropdetect=limit=24:round=2:reset=0', '-f', 'null', '-'], { timeoutMs: 60_000 });
  const all = [...r.stderr.matchAll(/crop=(\d+:\d+:\d+:\d+)/g)];
  return all.at(-1)?.[1];
}

/** Filter that widens or folds any sound to stereo without changing how loud it is heard. */
export const toStereo = (channels?: number): string => (channels === 1 ? 'pan=stereo|c0=c0|c1=c0' : 'aformat=channel_layouts=stereo');

function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let s = speed;
  while (s > 2) { out.push('atempo=2'); s /= 2; }
  while (s < 0.5) { out.push('atempo=0.5'); s /= 0.5; }
  out.push(`atempo=${s.toFixed(4)}`);
  return out;
}

function defaultOut(o: PrepOptions, fmt: OutFormat): string {
  const base = basename(o.input, extname(o.input));
  const sig = hash(JSON.stringify({ ...o, input: resolve(o.input), output: undefined, outDir: undefined }), 6);
  const dir = o.outDir ? resolve(o.outDir) : dirname(resolve(o.input)).startsWith(paths.media) ? ensureDir(join(paths.cache, 'prepared')) : dirname(resolve(o.input));
  return join(dir, `${base}.${sig}.${fmt}`);
}

/** Encoder args for each output format. */
function encodeArgs(fmt: OutFormat, alpha: boolean, hasAudio: boolean): string[] {
  const a = hasAudio;
  switch (fmt) {
    case 'mp4':
      return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', ...(a ? ['-c:a', 'aac', '-b:a', '192k'] : ['-an'])];
    case 'webm':
      return ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', ...(alpha ? ['-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-metadata:s:v:0', 'alpha_mode=1'] : ['-pix_fmt', 'yuv420p']), ...(a ? ['-c:a', 'libopus', '-b:a', '160k'] : ['-an'])];
    case 'mov':
      return ['-c:v', 'prores_ks', '-profile:v', alpha ? '4444' : '3', '-pix_fmt', alpha ? 'yuva444p10le' : 'yuv422p10le', '-vendor', 'apl0', ...(a ? ['-c:a', 'pcm_s16le'] : ['-an'])];
    case 'gif':
      return ['-an', '-loop', '0'];
    case 'mp3':
      return ['-vn', '-c:a', 'libmp3lame', '-q:a', '2'];
    case 'wav':
      return ['-vn', '-c:a', 'pcm_s16le'];
    case 'm4a':
      return ['-vn', '-c:a', 'aac', '-b:a', '192k'];
    case 'ogg':
      return ['-vn', '-c:a', 'libopus', '-b:a', '160k'];
    case 'png':
    case 'jpg':
    case 'webp':
      return ['-frames:v', '1', '-an', ...(fmt === 'jpg' ? ['-q:v', '2'] : [])];
  }
}

/**
 * One-shot ffmpeg pipeline: trim → speed → auto-crop → chroma key (+despill) → resize/aspect → fps →
 * fades → loudness → encode. Everything optional; output is a new file (input is never modified).
 */
export async function prepareMeme(o: PrepOptions): Promise<PrepResult> {
  const { ffmpeg } = requireFfmpeg();
  const input = resolve(o.input);
  if (!existsSync(input)) throw new Error(`Input not found: ${input}`);
  const src = await probe(input);
  const notes: string[] = [];

  const outExt = o.output ? (extname(o.output).slice(1).toLowerCase() as OutFormat) : undefined;
  let fmt: OutFormat = o.format ?? (outExt && (ALL_FORMATS as readonly string[]).includes(outExt) ? outExt : undefined) ?? ((extname(input).slice(1).toLowerCase() as OutFormat) || 'mp4');
  if (!(ALL_FORMATS as readonly string[]).includes(fmt)) fmt = src.hasVideo ? 'mp4' : 'mp3';
  const isAudioOut = (AUDIO_FORMATS as readonly string[]).includes(fmt);
  const isImageOut = (IMAGE_FORMATS as readonly string[]).includes(fmt);

  // --- chroma key
  let keyColor: string | undefined;
  if (o.chromaKey && src.hasVideo && !isAudioOut) {
    const k = o.chromaKey.toLowerCase();
    if (k === 'auto') {
      const d = await detectKeyColor(input, Math.min(0.5, (src.duration ?? 1) / 2));
      if (d) {
        keyColor = d.color;
        notes.push(`auto-detected ${d.kind} screen (${d.color})`);
      } else notes.push('chroma_key=auto: no green/blue background detected — left unkeyed');
    } else if (k === 'green') keyColor = '0x00B140';
    else if (k === 'blue') keyColor = '0x0047BB';
    else if (/^#?[0-9a-f]{6}$/i.test(k)) keyColor = '0x' + k.replace('#', '').toUpperCase();
    else throw new Error(`chroma_key must be auto|green|blue|#RRGGBB, got "${o.chromaKey}"`);
  }
  const alpha = !!keyColor || (src.hasAlpha && fmt !== 'mp4' && fmt !== 'jpg');
  if (keyColor && fmt === 'jpg') {
    notes.push('jpg cannot carry transparency — switched to png.');
    fmt = 'png';
  } else if (keyColor && fmt === 'mp4') {
    notes.push('mp4 cannot carry transparency — switched to webm (VP9 alpha). Use format "mov" for ProRes 4444 (Premiere/Final Cut/DaVinci).');
    fmt = 'webm';
  }

  let out = o.output ? resolve(o.output) : defaultOut(o, fmt);
  if (o.output && extname(out).slice(1).toLowerCase() !== fmt) out = out.slice(0, out.length - extname(out).length) + `.${fmt}`;
  ensureDir(dirname(out));

  const speed = o.speed && o.speed > 0 ? o.speed : 1;
  const start = o.start ?? 0;
  const srcEnd = o.end ?? src.duration;
  const outDur = srcEnd !== undefined ? Math.max(0, (srcEnd - start) / speed) : undefined;

  const vf: string[] = [];
  const af: string[] = [];

  if (src.hasVideo && !isAudioOut) {
    if (speed !== 1) vf.push(`setpts=PTS/${speed}`);
    if (o.autoCrop) {
      const crop = await detectCrop(input, start);
      if (crop && src.width && src.height && looksLikeBars(crop, src.width, src.height)) {
        vf.push(`crop=${crop}`);
        notes.push(`auto-cropped black bars (crop=${crop})`);
      }
    }
    if (keyColor) {
      vf.push('format=yuva444p', `chromakey=${keyColor}:${o.similarity ?? 0.13}:${o.blend ?? 0.06}`);
      if (o.despill !== false) {
        const kind = parseInt(keyColor.slice(4, 6), 16) >= parseInt(keyColor.slice(6, 8), 16) ? 'green' : 'blue';
        vf.push(`despill=type=${kind}`);
      }
    }
    let W = o.width;
    let H = o.height;
    if (o.aspect || (W && H && o.fit)) {
      const a = !o.aspect ? [W!, H!] : ASPECTS[o.aspect] ?? (() => {
        const m = /^(\d+):(\d+)$/.exec(o.aspect!);
        if (!m) throw new Error(`aspect must look like 9:16, got "${o.aspect}"`);
        const [w, h] = [Number(m[1]), Number(m[2])];
        return w >= h ? [1920, Math.round((1920 * h) / w / 2) * 2] : [Math.round((1920 * w) / h / 2) * 2, 1920];
      })();
      if (W && !H) H = Math.round((W * a[1]) / a[0] / 2) * 2;
      else if (H && !W) W = Math.round((H * a[0]) / a[1] / 2) * 2;
      else if (!W && !H) [W, H] = a;
      if (o.fit === 'blur' && !alpha) {
        vf.push(
          `split[bgsrc][fgsrc];[bgsrc]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:2,eq=brightness=-0.12[bg];[fgsrc]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`,
        );
      } else if ((o.fit ?? 'cover') === 'cover') {
        vf.push(`scale=${W}:${H}:force_original_aspect_ratio=increase`, `crop=${W}:${H}`);
      } else {
        if (alpha) vf.push('format=yuva420p');
        vf.push(`scale=${W}:${H}:force_original_aspect_ratio=decrease`, `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${alpha ? 'black@0' : 'black'}`);
      }
    } else if (W || H) {
      vf.push(`scale=${W ?? -2}:${H ?? -2}`);
    } else if (fmt === 'mp4') {
      vf.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
    }
    if (o.fps) vf.push(`fps=${o.fps}`);
    if (o.fadeIn) vf.push(`fade=t=in:st=0:d=${o.fadeIn}${alpha ? ':alpha=1' : ''}`);
    if (o.fadeOut && outDur) vf.push(`fade=t=out:st=${Math.max(0, outDur - o.fadeOut).toFixed(3)}:d=${o.fadeOut}${alpha ? ':alpha=1' : ''}`);
    if (fmt === 'gif') {
      const gw = W ? '' : `,scale='min(480,iw)':-2:flags=lanczos`;
      vf.push(`fps=${o.fps ?? 15}${gw},split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4:alpha_threshold=128`);
    }
  }

  const keepAudio = src.hasAudio && !o.mute && !isImageOut && fmt !== 'gif';
  if (keepAudio) {
    if (o.stereo && src.channels !== 2) af.push(toStereo(src.channels));
    if (speed !== 1) af.push(...atempoChain(speed));
    if (o.volume) af.push(`volume=${o.volume}dB`);
    if (o.loudnorm) af.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    if (o.fadeIn) af.push(`afade=t=in:st=0:d=${o.fadeIn}`);
    if (o.fadeOut && outDur) af.push(`afade=t=out:st=${Math.max(0, outDur - o.fadeOut).toFixed(3)}:d=${o.fadeOut}`);
  }
  if (isAudioOut && !src.hasAudio) throw new Error('Input has no audio stream to export.');

  const args = ['-hide_banner', '-v', 'error', '-y'];
  if (o.start !== undefined) args.push('-ss', String(o.start));
  if (o.end !== undefined) args.push('-to', String(o.end));
  if (o.stillSeconds) args.push('-loop', '1', '-framerate', String(o.fps ?? 30), '-t', String(o.stillSeconds));
  args.push(...inputArgs(input));
  if (vf.length && !isAudioOut) args.push(fmt === 'gif' ? '-filter_complex' : '-vf', vf.join(','));
  if (af.length) args.push('-af', af.join(','));
  if (!keepAudio && !isAudioOut) args.push('-an');
  args.push(...encodeArgs(fmt, alpha, keepAudio), out);

  const r = await run(ffmpeg, args, { timeoutMs: 15 * 60_000 });
  if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.stderr.slice(-800)}`);
  const info = await probe(out);
  return { path: out, format: fmt, keyColor, info, notes };
}
