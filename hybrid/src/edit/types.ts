import type { Kind } from '../types.ts';

/** What a meme does to the edit. Each role has its own lane, so different roles may overlap. */
export const ROLES = ['cutaway', 'overlay', 'sound', 'zoom'] as const;
export type Role = (typeof ROLES)[number];

export const STYLES = ['dry', 'balanced', 'chaotic', 'narrated'] as const;
export type Style = (typeof STYLES)[number];

export const POSITIONS = ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'center'] as const;
export type Position = (typeof POSITIONS)[number];

export interface Canvas {
  width: number;
  height: number;
  fps: number;
  duration: number;
}

export interface Line {
  /** 1-based number the agent uses to anchor beats. */
  n: number;
  start: number;
  end: number;
  text: string;
  /** Seconds of quiet before the next line (or the end of the video). */
  gap: number;
  /** [word, start] pairs when the transcript has word timings. */
  words?: [string, number][];
}

export interface VideoMap {
  /** Absolute path of the video, or of the voice-over when that is all there is so far. */
  source?: string;
  hasAudio: boolean;
  /** One channel of sound, as most voice recordings have. */
  mono?: boolean;
  /** False while the film has no picture yet. */
  hasVideo?: boolean;
  canvas: Canvas;
  lines: Line[];
  pauses: [number, number][];
  cuts: number[];
  /** Moments clearly louder than the rest (laughs, shouts, impacts). */
  peaks: number[];
  /** Integrated loudness of the video's own audio. */
  lufs?: number;
  language?: string;
  /** Where the lines came from. `script` timings are estimates; `speech` means timed speech without
   *  words; `scenes` are what is on screen, with nobody talking. */
  transcript: 'file' | 'whisper' | 'script' | 'scenes' | 'speech' | 'none';
}

/** The video file, if there is a picture to draw on. */
export const footageOf = (v: VideoMap): string | undefined => (v.hasVideo === false ? undefined : v.source);

export interface Candidate {
  /** A, B, C… */
  key: string;
  id: string;
  title: string;
  kind: Kind;
  source: string;
  quote?: string;
  language?: string;
  duration?: number;
  score: number;
  why: string[];
  rights: string;
  attribution?: string;
  /** For recipes: the actual video that will be downloaded. */
  resolved?: { url: string; title?: string; weak: boolean };
}

export interface Asset {
  /** Edit-ready file, relative to the plan folder. */
  file: string;
  id: string;
  title: string;
  kind: Kind;
  sourceUrl?: string;
  /** Window used from the source, in source seconds. */
  trim: { start: number; end: number };
  /** The download it was cut from and the part of the source that holds, so another label or fit needs no new one. */
  source?: { file: string; start?: number; end?: number };
  duration: number;
  width?: number;
  height?: number;
  hasAudio: boolean;
  hasAlpha: boolean;
  /** A figure cut off below: it stands on the bottom of the frame instead of floating in it. */
  grounded?: boolean;
  /** Seconds from the start of the file to the first audible sound. */
  onset: number;
  lufs?: number;
  peakDb?: number;
  /** What speech recognition hears in the clip (a hint; unreliable on non-speech sounds). */
  heard?: string;
  /** Anything about the prepared file worth telling the agent. */
  note?: string;
  attribution?: string;
  license?: string;
  rights: string;
  /** Someone looked at the frames and said yes. */
  /** A green-screen clip that fills the screen stands on the picture of the film at this second. */
  freeze?: number;
  confirmed: boolean;
}

export const PLACES = ['opening', 'ending'] as const;
export type Place = (typeof PLACES)[number];

export interface Beat {
  id: string;
  role: Role;
  /**
   * Anchor: exactly one of place / afterLine / onLine / at.
   * place: the clip that starts the video or the one that closes it, full screen while the film waits.
   */
  place?: Place;
  afterLine?: number;
  onLine?: number;
  /** With onLine: land on this word instead of the start of the line. */
  onWord?: string;
  at?: number;
  /** Extra seconds after the anchor (may be negative). */
  offset?: number;
  /** Text of the anchor line when the beat was written, to notice when the video changes under it. */
  anchorText?: string;
  /** The situation, and why a meme here is funny. */
  moment: string;
  queries: string[];
  kinds?: Kind[];
  hold?: number;
  position?: Position;
  size?: number;
  /** Cutaways: `over` covers the picture while the video keeps running, `insert` pauses the video. */
  mode?: 'over' | 'insert';
  mute?: boolean;
  /** Words on the meme, drawn into the prepared file. */
  label?: string;
  labelAt?: 'top' | 'bottom';
  /** Still pictures: take the background away. Overlays do this unless it is false. */
  cutout?: boolean;
  candidates: Candidate[];
  /** Candidate key or id that was picked. */
  picked?: string;
  asset?: Asset;
}

export interface MemePlan {
  version: 1;
  video: VideoMap;
  audience: { language?: string; region?: string };
  style: Style;
  purpose: 'personal' | 'commercial';
  beats: Beat[];
  updated: string;
}

/** One placed item, in output time. */
export interface Item {
  beat: string;
  role: Role;
  title: string;
  file?: string;
  /** Position in the original video. */
  srcAt: number;
  /** Position in the finished video (later than srcAt once an insert has paused the video before it). */
  at: number;
  hold: number;
  mode: 'over' | 'insert';
  gainDb: number;
  /** How far the video's own audio drops while this plays (0 = not at all). */
  duckDb: number;
  hasAudio: boolean;
  hasAlpha: boolean;
  /** Overlay box as fractions of the canvas. */
  box?: { x: number; y: number; w: number; h: number };
  zoom?: number;
}

export interface Issue {
  level: 'error' | 'warning';
  beat?: string;
  message: string;
}

export interface Timeline {
  items: Item[];
  issues: Issue[];
  canvas: Canvas;
  /** Length of the finished video. */
  total: number;
  credits: string[];
}
