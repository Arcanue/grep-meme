/**
 * Generates the `starter` pack: 100% original, synthesized media (CC0) — no third-party clips.
 * Sounds are ffmpeg expressions, visuals are SVG text/shapes rendered with rsvg-convert and animated
 * with ffmpeg. Reproducible: `npm run starter` (needs ffmpeg + rsvg-convert).
 *
 *   starter/pack/media/…     generated media
 *   starter/pack/items.yaml  hand-written metadata (titles, quotes, tags, mood, language)
 *   starter/pack/pack.yaml   pack metadata
 *   starter/pack/pack.json   written by the builder
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPack } from '../src/pack/builder.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'starter');
const PACK = join(ROOT, 'pack');
const MEDIA = join(PACK, 'media');
const WORK = join(ROOT, 'build');
const SR = 44100;

const FF = process.env.GREP_MEME_FFMPEG ?? 'ffmpeg';
const ff = (...args: string[]) => execFileSync(FF, ['-hide_banner', '-v', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });

function out(kind: string, file: string): string {
  const p = join(MEDIA, kind, file);
  mkdirSync(dirname(p), { recursive: true });
  return p;
}

// ------------------------------------------------------------------ text → PNG (via SVG)

const LATIN = "'Helvetica Neue', Helvetica, Arial, sans-serif";
const DEVA = "'Kohinoor Devanagari', 'Devanagari Sangam MN', 'Noto Sans Devanagari', sans-serif";
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

interface TextOpts {
  w: number;
  h: number;
  size: number;
  fill?: string;
  stroke?: string;
  strokeW?: number;
  font?: string;
  weight?: number | string;
  bg?: string;
  rotate?: number;
  lines?: string[];
  extra?: string;
}

function svgText(text: string, o: TextOpts): string {
  const lines = o.lines ?? [text];
  const lh = o.size * 1.15;
  const y0 = o.h / 2 - ((lines.length - 1) * lh) / 2;
  const t = lines
    .map((l, i) => `<text x="${o.w / 2}" y="${y0 + i * lh}" text-anchor="middle" dominant-baseline="central" font-family="${o.font ?? LATIN}" font-weight="${o.weight ?? 800}" font-size="${o.size}" fill="${o.fill ?? '#fff'}"${o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.strokeW ?? 10}" paint-order="stroke" stroke-linejoin="round"` : ''}>${esc(l)}</text>`)
    .join('');
  const g = o.rotate ? `<g transform="rotate(${o.rotate} ${o.w / 2} ${o.h / 2})">${o.extra ?? ''}${t}</g>` : `${o.extra ?? ''}${t}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${o.w}" height="${o.h}" viewBox="0 0 ${o.w} ${o.h}">${o.bg ? `<rect width="100%" height="100%" fill="${o.bg}"/>` : ''}${g}</svg>`;
}

function png(name: string, svg: string): string {
  const s = join(WORK, `${name}.svg`);
  const p = join(WORK, `${name}.png`);
  writeFileSync(s, svg);
  execFileSync('rsvg-convert', ['-o', p, s]);
  return p;
}

// ------------------------------------------------------------------ sounds (ffmpeg aevalsrc)

/** Mono expression → stereo 44.1k, limited to avoid clipping. */
function synth(file: string, expr: string, d: number, post = ''): string {
  const af = ['aformat=channel_layouts=stereo', post, 'alimiter=limit=0.89', `afade=t=out:st=${(d - 0.05).toFixed(2)}:d=0.05`].filter(Boolean).join(',');
  ff('-f', 'lavfi', '-i', `aevalsrc='${expr}':s=${SR}:d=${d}`, '-af', af, ...codec(file), file);
  return file;
}

function codec(file: string): string[] {
  if (file.endsWith('.mp3')) return ['-c:a', 'libmp3lame', '-q:a', '2'];
  if (file.endsWith('.wav')) return ['-c:a', 'pcm_s16le'];
  return ['-c:a', 'aac', '-b:a', '192k'];
}

const env = (a: number, k: number) => `gte(t,${a})*exp(-(t-${a})*${k})`;
const NOISE = '(2*random(0)-1)';

const SOUNDS: Record<string, { expr: string; d: number; post?: string }> = {
  // Deep pitch-dropping boom for punchlines.
  'bass-boom': { expr: `0.95*sin(2*PI*(45*t+160*(1-exp(-14*t))/14))*exp(-2.6*t)+0.25*${NOISE}*exp(-60*t)`, d: 1.8, post: 'lowpass=f=900' },
  // Springy cartoon boing.
  'cartoon-boing': { expr: `0.7*sin(2*PI*(240*t+6*exp(-2*t)*sin(2*PI*11*t)+40*t*t))*exp(-2.4*t)`, d: 1.3 },
  // Airy whoosh for transitions.
  'whoosh-transition': { expr: `0.8*${NOISE}*pow(sin(PI*t/0.9),3)`, d: 0.9, post: 'highpass=f=300,lowpass=f=5000,aecho=0.6:0.4:40:0.3' },
  // Bright "correct!" bell.
  'ding-correct': { expr: `(0.5*sin(2*PI*1318.5*t)+0.25*sin(2*PI*2637*t)+0.12*sin(2*PI*3955*t))*exp(-3*t)`, d: 1.6 },
  // Nasty game-show style wrong buzzer (original tone).
  'wrong-buzzer': { expr: `0.35*(sgn(sin(2*PI*98*t))+sgn(sin(2*PI*104*t)))*(lt(t,0.75))`, d: 0.85, post: 'lowpass=f=2500' },
  // Four descending sawtooth notes — generic "fail" motif.
  'fail-descend': {
    expr: ['523.25', '440', '349.23', '261.63']
      .map((f, i) => `0.3*(2*(${f}*(1+0.006*sin(2*PI*6*t))*t-floor(0.5+${f}*(1+0.006*sin(2*PI*6*t))*t)))*between(t,${i * 0.32},${i * 0.32 + (i === 3 ? 1.1 : 0.3)})*exp(-(t-${i * 0.32})*${i === 3 ? 1.6 : 3})`)
      .join('+'),
    d: 2.4,
    post: 'lowpass=f=3000',
  },
  // Ba-dum-tss: two tom hits + a cymbal.
  'ba-dum-tss': { expr: `0.8*sin(2*PI*190*t)*${env(0, 18)}+0.8*sin(2*PI*140*(t-0.17))*${env(0.17, 16)}+0.5*${NOISE}*${env(0.42, 4.5)}`, d: 1.6 },
  // Record scratch / rewind.
  'record-scratch': { expr: `0.6*${NOISE}*abs(sin(2*PI*5*t))*lt(t,0.7)+0.4*sin(2*PI*(400+300*sin(2*PI*5*t))*t)*lt(t,0.7)`, d: 0.8, post: 'bandpass=f=1200:width_type=o:w=2' },
  // Awkward-silence crickets.
  crickets: { expr: `0.35*sin(2*PI*4400*t)*gt(sin(2*PI*28*t),0)*lt(mod(t,1.1),0.22)+0.25*sin(2*PI*4650*t)*gt(sin(2*PI*31*t),0)*between(mod(t+0.5,1.3),0,0.2)`, d: 4.4 },
  // Dun... dun... DUNNN.
  'dramatic-sting': {
    expr: [0, 0.4, 0.85]
      .map((a, i) => {
        const f = [98, 92.5, 87.3][i];
        return `(0.35*sin(2*PI*${f}*t)+0.2*sin(2*PI*${f * 1.5}*t)+0.15*sin(2*PI*${f * 2}*t)+0.1*sin(2*PI*${f * 3}*t))*${env(a, i === 2 ? 0.9 : 5)}`;
      })
      .join('+'),
    d: 3.2,
    post: 'aecho=0.8:0.5:60|120:0.3|0.2',
  },
  // Dhol-style "dhum ta" groove (synthesized membrane hits).
  'dhol-beat-drop': {
    expr: [0, 0.25, 0.5, 0.625, 0.75, 1.0, 1.25, 1.375, 1.5, 1.75]
      .map((a, i) => (i % 3 === 1 ? `0.45*${NOISE}*${env(a, 35)}` : `0.85*sin(2*PI*(55*(t-${a})+70*(1-exp(-(t-${a})*25))/25))*${env(a, 7)}`))
      .join('+'),
    d: 2.3,
    post: 'lowpass=f=4000',
  },
};

// ------------------------------------------------------------------ visuals

const H264 = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
const AAC = ['-c:a', 'aac', '-b:a', '160k'];
const VP9A = ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '32', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-metadata:s:v:0', 'alpha_mode=1', '-an'];

/** Still PNG over a background → zoom-in clip with a sound. */
function zoomClip(file: string, bgFilter: string, textPng: string, audio: string, d: number, zoomTo = 1.6): void {
  const frames = Math.round(d * 30);
  ff(
    '-f', 'lavfi', '-i', `${bgFilter}:s=1280x720:d=${d}:r=30`,
    '-loop', '1', '-t', String(d), '-i', textPng,
    '-i', audio,
    '-filter_complex', `[0:v][1:v]overlay=(W-w)/2:(H-h)/2,scale=2560:1440,zoompan=z='min(1+(${zoomTo}-1)*on/${frames},${zoomTo})':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1280x720:fps=30,format=yuv420p[v]`,
    '-map', '[v]', '-map', '2:a', '-af', 'apad', '-t', String(d), ...H264, ...AAC, file,
  );
}

/** Text that pulses (scale) or shakes on a background → clip with sound. */
function motionClip(file: string, bg: string, textPng: string, audio: string, d: number, motion: 'pulse' | 'shake' | 'pop'): void {
  const fg =
    motion === 'pulse'
      ? `scale=w='iw*(1+0.08*sin(2*PI*2*t))':h=-1:eval=frame`
      : motion === 'pop'
        ? `scale=w='iw*min(1,0.2+t*5)*(1+0.12*exp(-t*4)*sin(2*PI*5*t))':h=-1:eval=frame`
        : 'null';
  const x = motion === 'shake' ? `(W-w)/2+14*sin(2*PI*17*t)*exp(-t*0.8)` : '(W-w)/2';
  const y = motion === 'shake' ? `(H-h)/2+9*cos(2*PI*13*t)*exp(-t*0.8)` : '(H-h)/2';
  ff(
    '-f', 'lavfi', '-i', `${bg}:s=1280x720:d=${d}:r=30`,
    '-loop', '1', '-t', String(d), '-framerate', '30', '-i', textPng,
    '-i', audio,
    '-filter_complex', `[1:v]${fg}[t];[0:v][t]overlay=x='${x}':y='${y}':eval=frame,format=yuv420p[v]`,
    '-map', '[v]', '-map', '2:a', '-af', 'apad', '-t', String(d), ...H264, ...AAC, file,
  );
}

/** Transparent animated sticker (VP9 alpha webm). */
function sticker(file: string, textPng: string, d: number, motion: 'pulse' | 'shake' | 'spin-in', size = 512): void {
  const fg =
    motion === 'pulse'
      ? `scale=w='iw*(0.92+0.08*sin(2*PI*1.5*t))':h=-1:eval=frame`
      : motion === 'spin-in'
        ? `rotate=a='-0.35*exp(-t*3)*cos(2*PI*2*t)':c=none:ow=rotw(0.4):oh=roth(0.4),fade=t=in:st=0:d=0.25:alpha=1`
        : 'null';
  const x = motion === 'shake' ? `(W-w)/2+10*sin(2*PI*15*t)` : '(W-w)/2';
  ff(
    '-f', 'lavfi', '-i', `color=c=black@0.0:s=${size}x${size}:d=${d}:r=30,format=yuva420p`,
    '-loop', '1', '-t', String(d), '-framerate', '30', '-i', textPng,
    '-filter_complex', `[1:v]format=rgba,${fg}[t];[0:v][t]overlay=x='${x}':y='(H-h)/2':eval=frame:format=auto,format=yuva420p[v]`,
    '-map', '[v]', '-t', String(d), ...VP9A, file,
  );
}

function gif(file: string, inputArgs: string[], filter: string, d: number): void {
  ff(...inputArgs, '-filter_complex', `${filter},fps=15,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, '-t', String(d), '-loop', '0', file);
}

// ------------------------------------------------------------------ build

function main(): void {
  for (const bin of [FF, 'rsvg-convert']) {
    try {
      execFileSync(bin, [bin === FF ? '-version' : '--version'], { stdio: 'ignore' });
    } catch {
      throw new Error(`${bin} not found (brew install ffmpeg librsvg)`);
    }
  }
  rmSync(MEDIA, { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });

  // SFX
  const sfx: Record<string, string> = {};
  for (const [id, s] of Object.entries(SOUNDS)) sfx[id] = synth(out('sfx', `${id}.mp3`), s.expr, s.d, s.post);
  console.error(`sfx: ${Object.keys(sfx).length}`);

  // Clips
  const W = 1280, H = 720;
  zoomClip(out('clips', 'wait-what-dramatic-zoom.mp4'), 'gradients=c0=0x1a0033:c1=0x000000:type=radial:speed=0', png('wait-what', svgText('', { w: W, h: H, size: 150, lines: ['WAIT…', 'WHAT?'], stroke: '#000', strokeW: 14 })), sfx['dramatic-sting']!, 3.2);
  motionClip(out('clips', 'awkward-silence-crickets.mp4'), 'color=c=0x14161a', png('crickets', svgText('*crickets*', { w: 900, h: 220, size: 120, weight: 400, fill: '#d8d8d8', font: "Georgia, 'Times New Roman', serif" })), sfx.crickets!, 4.4, 'pulse');
  motionClip(out('clips', 'plot-twist-scratch.mp4'), 'color=c=0xffd400', png('plot-twist', svgText('PLOT TWIST', { w: 1100, h: 260, size: 170, fill: '#111', rotate: -4 })), sfx['record-scratch']!, 2.0, 'shake');
  motionClip(
    out('clips', 'brain-exe-stopped-working.mp4'),
    'color=c=0x0a5bd8',
    png('brain-exe', svgText('', {
      w: 900, h: 400, size: 46, fill: '#111', weight: 500, lines: ['brain.exe has stopped working', '', '[ Close program ]'],
      extra: '<rect x="20" y="20" width="860" height="360" rx="14" fill="#f2f2f2" stroke="#999" stroke-width="3"/><rect x="20" y="20" width="860" height="56" rx="14" fill="#d9d9d9"/><text x="50" y="58" font-family="Helvetica" font-size="28" fill="#333">Error</text>',
    })),
    sfx['wrong-buzzer']!, 2.4, 'pop',
  );
  motionClip(out('clips', 'jugaad-safal.mp4'), 'gradients=c0=0xff7a00:c1=0xffd23f:speed=0', png('jugaad', svgText('जुगाड़ सफल!', { w: 1100, h: 300, size: 170, font: DEVA, fill: '#fff', stroke: '#5a1f00', strokeW: 12 })), sfx['ding-correct']!, 2.2, 'pop');
  motionClip(out('clips', 'arre-bhai-dhol.mp4'), 'gradients=c0=0xc2185b:c1=0x4a148c:speed=0', png('arre-bhai-clip', svgText('अरे भाई!', { w: 1000, h: 320, size: 190, font: DEVA, fill: '#fff', stroke: '#000', strokeW: 12 })), sfx['dhol-beat-drop']!, 2.3, 'pulse');
  motionClip(out('clips', 'wow-pop-greenscreen.mp4'), 'color=c=0x00B140', png('wow', svgText('WOW!', { w: 800, h: 300, size: 220, fill: '#fff', stroke: '#222', strokeW: 14 })), sfx['cartoon-boing']!, 1.6, 'pop');
  motionClip(out('clips', 'bass-boom-impact.mp4'), 'color=c=0x000000', png('boom', svgText('BOOM', { w: 900, h: 300, size: 220, fill: '#ff3b30', stroke: '#fff', strokeW: 8 })), sfx['bass-boom']!, 1.8, 'shake');
  console.error('clips: 8');

  // GIFs
  const ring = png('ring', `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><circle cx="80" cy="80" r="60" fill="none" stroke="#444" stroke-width="16"/><path d="M80 20 A60 60 0 0 1 140 80" fill="none" stroke="#4fc3f7" stroke-width="16" stroke-linecap="round"/></svg>`);
  const loading = png('loading', svgText('loading… since 2019', { w: 480, h: 70, size: 34, weight: 500, fill: '#ddd' }));
  gif(out('gifs', 'loading-forever.gif'), ['-f', 'lavfi', '-i', 'color=c=0x1e1e1e:s=480x320:d=2:r=30', '-loop', '1', '-t', '2', '-i', ring, '-loop', '1', '-t', '2', '-i', loading], `[1:v]format=rgba,rotate=a=2*PI*t:c=none:ow=160:oh=160[r];[0:v][r]overlay=(W-w)/2:60[a];[a][2:v]overlay=0:235`, 2);
  const dots = [0, 1, 2, 3].map((n) => png(`hmm-${n}`, svgText('', { w: 480, h: 320, size: 90, fill: '#222', bg: '#fafafa', lines: [`hmm${'.'.repeat(n)}`] })));
  gif(out('gifs', 'hmm-thinking-dots.gif'), dots.flatMap((p) => ['-loop', '1', '-t', '0.5', '-i', p]), '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0', 2);
  const hehe = png('facepalm', svgText('', { w: 480, h: 320, size: 64, fill: '#fff', bg: '#263238', lines: ['*facepalm*', 'bhai please'] }));
  gif(out('gifs', 'facepalm-bhai-please.gif'), ['-loop', '1', '-t', '1.6', '-framerate', '30', '-i', hehe], `[0:v]zoompan=z='1.05+0.05*sin(2*PI*1.25*on/30)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=480x320:fps=30`, 1.6);
  console.error('gifs: 3');

  // Stickers (animated webm alpha + static png alpha)
  sticker(out('stickers', 'arre-bhai-sticker.webm'), png('arre-bhai-st', svgText('अरे भाई!', { w: 480, h: 220, size: 110, font: DEVA, fill: '#ffeb3b', stroke: '#000', strokeW: 12 })), 2, 'pulse');
  sticker(out('stickers', 'bruh-sticker.webm'), png('bruh-st', svgText('BRUH', { w: 460, h: 200, size: 150, fill: '#fff', stroke: '#000', strokeW: 14 })), 1.5, 'shake');
  sticker(out('stickers', 'sheesh-sticker.webm'), png('sheesh-st', svgText('SHEESH', { w: 470, h: 200, size: 110, fill: '#7cf9ff', stroke: '#002a5c', strokeW: 12, rotate: -6 })), 1.8, 'spin-in');
  const stamp = (txt: string, color: string, font = LATIN, size = 96) =>
    svgText(txt, { w: 512, h: 512, size, fill: color, font, rotate: -12, extra: `<rect x="56" y="156" width="400" height="200" rx="22" fill="none" stroke="${color}" stroke-width="14"/>` });
  ff('-i', png('ok-stamp', stamp('OK!', '#2e7d32', LATIN, 130)), out('stickers', 'ok-stamp-sticker.png'));
  ff('-i', png('kya-baat', svgText('', { w: 512, h: 512, size: 92, font: DEVA, fill: '#fff', stroke: '#b71c1c', strokeW: 14, lines: ['क्या बात', 'है!'] })), out('stickers', 'kya-baat-hai-sticker.png'));
  ff('-i', png('jugaad-badge', `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><circle cx="256" cy="256" r="230" fill="#ff9800" stroke="#5d2c00" stroke-width="16"/><circle cx="256" cy="256" r="190" fill="none" stroke="#fff3" stroke-width="6" stroke-dasharray="14 10"/><text x="256" y="230" text-anchor="middle" dominant-baseline="central" font-family="${DEVA}" font-weight="800" font-size="104" fill="#fff">जुगाड़</text><text x="256" y="330" text-anchor="middle" dominant-baseline="central" font-family="${LATIN}" font-weight="800" font-size="46" fill="#5d2c00">CERTIFIED</text></svg>`), out('stickers', 'jugaad-certified-badge.png'));
  console.error('stickers: 6');

  // Images (templates)
  const tpl = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080"><rect width="1080" height="1080" fill="#fff"/><rect x="0" y="0" width="1080" height="110" fill="#111"/><text x="270" y="55" text-anchor="middle" dominant-baseline="central" font-family="${LATIN}" font-weight="800" font-size="56" fill="#fff">EXPECTATION</text><text x="810" y="55" text-anchor="middle" dominant-baseline="central" font-family="${LATIN}" font-weight="800" font-size="56" fill="#fff">REALITY</text><line x1="540" y1="0" x2="540" y2="1080" stroke="#111" stroke-width="10"/><rect x="40" y="150" width="460" height="890" fill="#eef3ff" stroke="#c5d3f5" stroke-width="4" stroke-dasharray="18 12"/><rect x="580" y="150" width="460" height="890" fill="#fff1ee" stroke="#f5cdc5" stroke-width="4" stroke-dasharray="18 12"/></svg>`;
  ff('-i', png('exp-vs-reality', tpl), '-q:v', '2', out('images', 'expectation-vs-reality-template.jpg'));
  ff('-i', png('bhai-ye-kya', svgText('', { w: 1080, h: 1080, size: 120, font: DEVA, fill: '#fff', bg: '#111', lines: ['भाई ये', 'क्या था?'] })), out('images', 'bhai-ye-kya-tha-card.png'));
  const topBottom = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350"><rect width="1080" height="1350" fill="#fff"/><rect x="40" y="200" width="1000" height="950" fill="#f0f0f0" stroke="#bbb" stroke-width="4" stroke-dasharray="20 14"/><text x="540" y="100" text-anchor="middle" dominant-baseline="central" font-family="${LATIN}" font-weight="700" font-size="60" fill="#111">when the code works on the first try</text><text x="540" y="675" text-anchor="middle" dominant-baseline="central" font-family="${LATIN}" font-size="42" fill="#999">(your reaction here)</text><text x="540" y="1250" text-anchor="middle" dominant-baseline="central" font-family="${LATIN}" font-weight="700" font-size="60" fill="#111">but nobody saw it</text></svg>`;
  ff('-i', png('top-bottom', topBottom), '-q:v', '2', out('images', 'caption-top-bottom-template.jpg'));
  console.error('images: 3');
}

main();
console.error('building pack.json …');
const r = await buildPack({ dir: PACK, onProgress: (m) => console.error(m) });
console.error(`${r.pack.name}@${r.pack.version}: ${r.pack.items.length} items`);
if (r.warnings.length) console.error(`warnings:\n  ${r.warnings.join('\n  ')}`);
if (!existsSync(join(PACK, 'pack.json'))) process.exit(1);
