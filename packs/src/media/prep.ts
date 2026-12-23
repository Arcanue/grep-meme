// Ported from grep-meme (hybrid) src/media/prep.ts. Output never goes inside the pack library.
import { existsSync, realpathSync, renameSync, rmSync } from 'node:fs';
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
  fit?: 'cover' | 'contain';
  width?: number;
  height?: number;
  fps?: number;
  speed?: number;
  loudnorm?: boolean;
  /** Gain in dB (e.g. -6). */
  volume?: number;
  mute?: boolean;
  fadeIn?: number;
  fadeOut?: number;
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

async function detectCrop(input: string, start = 0): Promise<string | undefined> {
  const { ffmpeg } = requireFfmpeg();
  const r = await run(ffmpeg, ['-hide_banner', '-ss', String(start), ...inputArgs(input), '-t', '3', '-vf', 'cropdetect=limit=24:round=2:reset=0', '-f', 'null', '-'], { timeoutMs: 60_000 });
  const all = [...r.stderr.matchAll(/crop=(\d+:\d+:\d+:\d+)/g)];
  return all.at(-1)?.[1];
}

const LOUDNORM = 'loudnorm=I=-16:TP=-1.5:LRA=11';

/**
 * First pass of two-pass loudnorm: measure the (trimmed, sped-up, gain-adjusted) audio. Single-pass
 * loudnorm adapts as it goes and is noticeably off on the 1–5 s clips memes usually are; feeding the
 * measurement back in (linear mode) lands on target. Returns undefined when the audio can't be
 * measured (e.g. pure silence → -inf), in which case the caller falls back to single pass.
 */
export async function measureLoudness(input: string, preFilters: string[], start?: number, end?: number): Promise<string | undefined> {
  const { ffmpeg } = requireFfmpeg();
  const args = ['-hide_banner', '-nostats', '-v', 'info'];
  if (start !== undefined) args.push('-ss', String(start));
  if (end !== undefined) args.push('-to', String(end));
  args.push(...inputArgs(input), '-vn', '-af', [...preFilters, `${LOUDNORM}:print_format=json`].join(','), '-f', 'null', '-');
  const r = await run(ffmpeg, args, { timeoutMs: 5 * 60_000 });
  if (r.code !== 0) return undefined;
  const m = /\{[^{}]*"input_i"[^{}]*\}/.exec(r.stderr);
  if (!m) return undefined;
  try {
    const j = JSON.parse(m[0]) as Record<string, string>;
    const v = ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'].map((k) => Number(j[k]));
    if (!v.every(Number.isFinite)) return undefined;
    const [i, tp, lra, thresh, offset] = v as [number, number, number, number, number];
    // Sound boosted past full scale measures above 0, which the second pass doesn't accept.
    if (i > 0 || thresh > 0 || [i, tp, thresh, offset].some((x) => Math.abs(x) > 99) || lra > 99) return undefined;
    return `${LOUDNORM}:measured_I=${i}:measured_TP=${tp}:measured_LRA=${lra}:measured_thresh=${thresh}:offset=${offset}:linear=true`;
  } catch {
    return undefined;
  }
}

/** The useful part of ffmpeg's stderr: the first error-looking lines plus the last line. */
export function ffmpegError(stderr: string): string {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const errs = lines.filter((l) => /error|invalid|no such|not found|unable|could not|does not|unknown|failed/i.test(l));
  const pick = [...new Set([...errs.slice(0, 3), lines.at(-1) ?? ''])].filter(Boolean);
  return pick.join(' | ').slice(0, 1200) || '(no output)';
}

function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let s = speed;
  while (s > 2) { out.push('atempo=2'); s /= 2; }
  while (s < 0.5) { out.push('atempo=0.5'); s /= 0.5; }
  out.push(`atempo=${s.toFixed(4)}`);
  return out;
}

/** Also true for another spelling of the path (a link, or other upper and lower case on Mac and Windows). */
function sameFile(a: string, b: string): boolean {
  return existsSync(b) && realpathSync.native(a) === realpathSync.native(b);
}

function defaultOut(o: PrepOptions, fmt: OutFormat): string {
  const base = basename(o.input, extname(o.input));
  const sig = hash(JSON.stringify({ ...o, input: resolve(o.input), output: undefined, outDir: undefined }), 6);
  const dir = o.outDir ? resolve(o.outDir) : resolve(o.input).startsWith(paths.library) ? ensureDir(join(paths.cache, 'prepared')) : dirname(resolve(o.input));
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
  for (const [k, v] of [['start', o.start], ['end', o.end]] as const) {
    if (v !== undefined && (!Number.isFinite(v) || v < 0)) throw new Error(`${k} must be a number of seconds ≥ 0, got ${v}`);
  }
  if (o.start !== undefined && o.end !== undefined && o.end <= o.start) throw new Error(`end (${o.end}s) must be after start (${o.start}s).`);
  if (o.start !== undefined && src.duration !== undefined && o.start >= src.duration) {
    throw new Error(`start (${o.start}s) is past the end of the clip (${src.duration}s long).`);
  }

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
      if (crop && src.width && src.height && crop !== `${src.width}:${src.height}:0:0`) {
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
    if (o.aspect) {
      const a = ASPECTS[o.aspect] ?? (() => {
        const m = /^(\d+):(\d+)$/.exec(o.aspect!);
        if (!m) throw new Error(`aspect must look like 9:16, got "${o.aspect}"`);
        const [w, h] = [Number(m[1]), Number(m[2])];
        return w >= h ? [1920, Math.round((1920 * h) / w / 2) * 2] : [Math.round((1920 * w) / h / 2) * 2, 1920];
      })();
      if (W && !H) H = Math.round((W * a[1]) / a[0] / 2) * 2;
      else if (H && !W) W = Math.round((H * a[0]) / a[1] / 2) * 2;
      else if (!W && !H) [W, H] = a;
      if ((o.fit ?? 'cover') === 'cover') {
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
    if (speed !== 1) af.push(...atempoChain(speed));
    if (o.volume) af.push(`volume=${o.volume}dB`);
    // loudnorm upsamples internally (to 192 kHz) and passes that rate through unless told otherwise,
    // which gave 96 kHz AAC files. Resample back to a standard rate.
    if (o.loudnorm) {
      // Two-pass for anything up to 10 minutes (one extra audio-only decode); single pass beyond that.
      const measured = outDur === undefined || outDur <= 600 ? await measureLoudness(input, [...af], o.start, o.end) : undefined;
      if (!measured) notes.push('loudnorm: single pass (could not measure the audio first)');
      af.push(measured ?? LOUDNORM, 'aresample=48000');
    }
    if (o.fadeIn) af.push(`afade=t=in:st=0:d=${o.fadeIn}`);
    if (o.fadeOut && outDur) af.push(`afade=t=out:st=${Math.max(0, outDur - o.fadeOut).toFixed(3)}:d=${o.fadeOut}`);
  }
  if (isAudioOut && !src.hasAudio) throw new Error('Input has no audio stream to export.');

  const args = ['-hide_banner', '-v', 'error', '-y'];
  if (o.start !== undefined) args.push('-ss', String(o.start));
  if (o.end !== undefined) args.push('-to', String(o.end));
  args.push(...inputArgs(input));
  if (vf.length && !isAudioOut) args.push(fmt === 'gif' ? '-filter_complex' : '-vf', vf.join(','));
  if (af.length) args.push('-af', af.join(','));
  if (!keepAudio && !isAudioOut) args.push('-an');
  args.push(...encodeArgs(fmt, alpha, keepAudio), out);

  if (sameFile(input, out)) throw new Error(`The output would replace the input (${out}). Give another output path.`);
  // Encode to a hidden temp name beside the output and rename only when it is complete and has streams:
  // a killed or failed encode used to leave a truncated file under the final name, which callers (the
  // fetch cache) then treated as done forever.
  const tmpOut = join(dirname(out), `.${Math.random().toString(36).slice(2, 10)}.partial${extname(out)}`);
  args[args.length - 1] = tmpOut;
  try {
    const r = await run(ffmpeg, args, { timeoutMs: 15 * 60_000 });
    if (r.code !== 0) throw new Error(`ffmpeg failed: ${ffmpegError(r.stderr)}`);
    const info = await probe(tmpOut);
    if (!info.hasVideo && !info.hasAudio) throw new Error('ffmpeg produced an empty file (is start past the end of the clip?)');
    renameSync(tmpOut, out);
    return { path: out, format: fmt, keyColor, info: { ...info }, notes };
  } finally {
    rmSync(tmpOut, { force: true });
  }
}
