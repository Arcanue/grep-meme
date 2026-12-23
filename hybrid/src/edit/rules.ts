import type { Canvas, Place, Position, Role, Style } from './types.ts';
import { RIGHTS, type Kind } from '../types.ts';

/**
 * House rules: every number that decides how a meme is timed, mixed, sized and spaced.
 * They live here, not in the skill text, so the agent spends its effort on the joke and the
 * placement comes out the same in every editor.
 */

export const TIMING = {
  /** A cutaway or overlay lands this many frames after the line it reacts to. */
  visualDelayFrames: 2,
  /** A sound is heard this many frames before the picture it accents. */
  soundLeadFrames: 2,
  /** Two sounds closer than this read as noise. */
  soundAirSeconds: 0.3,
  /** Beats within this many seconds count as one moment (a punch-in plus its boom). */
  sameMomentSeconds: 0.6,
  /** A cutaway may run this far into the next line before the video has to pause for it. */
  spillSeconds: 0.15,
  /** A sliver of the film shorter than this, between a cut and a meme or at the very end, reads as a glitch. */
  flashSeconds: 0.25,
};

/** Default hold in seconds, and the longest hold before the check complains. */
export const HOLD: Record<Role, { ideal: number; max: number }> = {
  cutaway: { ideal: 2.5, max: 5 },
  overlay: { ideal: 1.8, max: 6 },
  sound: { ideal: 1.5, max: 5 },
  zoom: { ideal: 0.5, max: 2 },
};

/** A voice that never stops needs shorter memes: the next thing is always waiting. */
const NARRATED_HOLD: Partial<Record<Role, { ideal: number; max: number }>> = {
  cutaway: { ideal: 2, max: 4 },
  overlay: { ideal: 2, max: 5 },
};
/**
 * The clip that opens or closes the video has the screen to itself, so up to `max` it plays in full. A longer
 * one is cut to its best `ideal` seconds. An opening is short: people decide right there whether to stay.
 */
const PLACE_HOLD: Record<Place, { ideal: number; max: number }> = {
  opening: { ideal: 2.5, max: 4 },
  ending: { ideal: 4, max: 10 },
};
/** A clip of 4 seconds at 29.97 fps measures 4.004: that is not too long. */
export const HOLD_SLACK = 0.1;
export const holdFor = (role: Role, style: Style, place?: Place) => (place && PLACE_HOLD[place]) || (style === 'narrated' && NARRATED_HOLD[role]) || HOLD[role];
/** Narrated: a meme makes way for the next one, but only once it has been seen. */
export const MIN_SEEN_SECONDS = 0.8;

/** Loudness relative to the voice, in LU. */
export const LEVEL: Record<Role, number> = { cutaway: -1, overlay: -6, sound: -3, zoom: 0 };
export const DEFAULT_VOICE_LUFS = -16;
export const PEAK_CEILING_DB = -1;
export const DUCK_DB = -10;
export const DUCK_RAMP_SECONDS = 0.12;

export const ZOOM_SCALE = 1.2;
export const OVERLAY_SIZE = 0.35;
export const SAFE_MARGIN = 0.08;
/** Captions and app buttons sit here on vertical video. */
export const VERTICAL_BOTTOM_UNSAFE = 0.2;

export const ROLE_KINDS: Record<Role, Kind[]> = {
  cutaway: ['clip'],
  overlay: ['sticker', 'gif', 'clip', 'image'],
  sound: ['sfx'],
  zoom: [],
};
/** Under a voice that keeps going, a silent picture fills the screen as well as a clip does. */
export const kindsFor = (role: Role, style: Style): Kind[] => (style === 'narrated' && role === 'cutaway' ? ['clip', 'image', 'gif'] : ROLE_KINDS[role]);

/** Good enough for a sponsored or brand video. The user answers for files they supply themselves. */
export function isCleared(rights: string): boolean {
  return rights === 'user-supplied' || RIGHTS.indexOf(rights) >= RIGHTS.indexOf('creator-contributed');
}

/** How many meme moments a video can carry before they stop being funny. */
export function budget(duration: number, style: Style): { min: number; max: number } {
  const short = duration <= 90;
  const every: Record<Style, [slow: number, fast: number]> = short
    ? { dry: [Infinity, 60], balanced: [40, 25], chaotic: [10, 4], narrated: [12, 6] }
    : { dry: [240, 120], balanced: [90, 30], chaotic: [30, 10], narrated: [15, 7] };
  const [slow, fast] = every[style];
  const max = Math.max(style === 'dry' || duration < 10 ? 1 : 2, Math.round(duration / fast));
  return { min: Math.min(max, Math.max(style === 'dry' ? 0 : 1, Math.floor(duration / slow))), max };
}

/** Overlay box (fractions of the canvas) inside the safe area for an asset of the given shape. */
export function overlayBox(canvas: Canvas, asset: { width?: number; height?: number; grounded?: boolean }, size = OVERLAY_SIZE, position: Position = asset.grounded ? 'bottom-right' : 'top-right') {
  const vertical = canvas.height > canvas.width;
  const ratio = asset.width && asset.height ? asset.height / asset.width : 1;
  let w = Math.min(size, 1 - 2 * SAFE_MARGIN);
  let h = (w * canvas.width * ratio) / canvas.height;
  const stands = asset.grounded && !vertical && position.startsWith('bottom');
  const bottom = vertical ? VERTICAL_BOTTOM_UNSAFE : stands ? 0 : SAFE_MARGIN;
  const roomH = 1 - SAFE_MARGIN - bottom;
  if (h > roomH) {
    w *= roomH / h;
    h = roomH;
  }
  const x = position === 'center' ? (1 - w) / 2 : position.endsWith('left') ? SAFE_MARGIN : 1 - SAFE_MARGIN - w;
  const y = position === 'center' ? SAFE_MARGIN + (roomH - h) / 2 : position.startsWith('top') ? SAFE_MARGIN : 1 - bottom - h;
  const r = (n: number) => Math.round(n * 1e4) / 1e4;
  return { x: r(x), y: r(y), w: r(w), h: r(h) };
}
