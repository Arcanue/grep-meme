import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { settings } from '../config.ts';
import { getMeme } from '../engine.ts';
import { confirmPick, confirmedPick, rejectPick, videoKey } from '../memory.ts';
import { fetchMeme } from '../media/fetch.ts';
import { isStill, prepareMeme, type PrepOptions } from '../media/prep.ts';
import { probe, type ProbeInfo } from '../media/probe.ts';
import { readStill, type Still } from '../media/still.ts';
import { forgetResolved } from '../providers/youtube.ts';
import type { Kind, MemeResult } from '../types.ts';
import { mapLimit, slugify } from '../util.ts';
import { transcribe } from './asr.ts';
import { bestWindow, decodeMono, envelope, loudness, onsetOf } from './audio.ts';
import { checkPlace, rightsLabel } from './cast.ts';
import { firstPicture, hideEmpty, lookAtFile, overBackdrop } from './picture.ts';
import { freezeAt } from './place.ts';
import { loadPlan, savePlan } from './plan.ts';
import { HOLD_SLACK, OVERLAY_SIZE, SAFE_MARGIN, VERTICAL_BOTTOM_UNSAFE, holdFor } from './rules.ts';
import { cellFor, sheet, type Cell } from './sheet.ts';
import { r3 } from './transcript.ts';
import { footageOf, type Asset, type Beat, type Canvas, type MemePlan, type Position } from './types.ts';

export interface PickInput {
  beat: string;
  /** Candidate letter from cast_memes, or any meme id. */
  choice?: string;
  url?: string;
  /** A file already on this machine. */
  file?: string;
  start?: number;
  end?: number;
  offset?: number;
  hold?: number;
  position?: Position;
  size?: number;
  mode?: 'over' | 'insert';
  mute?: boolean;
  fit?: 'cover' | 'contain' | 'blur';
  crop?: boolean;
  label?: string;
  labelAt?: 'top' | 'bottom';
  cutout?: boolean;
}

export interface PickOptions {
  dir: string;
  picks?: PickInput[];
  confirm?: string[];
  reject?: { beat: string; reason?: string }[];
}

export interface PickOutcome {
  beat: string;
  ok: boolean;
  detail: string;
}

const AUDIO_EXT = /\.(mp3|wav|m4a|ogg|flac|aiff?)$/i;

/** Crop to fill when little is lost; otherwise show the whole frame over a blurred copy of itself. */
export function fitFor(src: { width?: number; height?: number }, canvas: Canvas): 'cover' | 'blur' {
  if (!src.width || !src.height) return 'cover';
  const a = src.width / src.height;
  const b = canvas.width / canvas.height;
  return Math.min(a, b) / Math.max(a, b) >= 0.7 ? 'cover' : 'blur';
}

/** Fetch one pick and turn it into a file that only has to be placed: right moment, size, fps and alpha. */
async function prepareAsset(dir: string, beat: Beat, pick: PickInput, meme: MemeResult | undefined, plan: MemePlan, same?: Asset): Promise<Asset> {
  const temp = mkdtempSync(join(tmpdir(), 'grep-meme-pick-'));
  try {
    return await prepareIn(temp, dir, beat, pick, meme, plan, same);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** `same` is the clip this beat already has, when only its times or its look change: the video must stay the same. */
async function prepareIn(temp: string, dir: string, beat: Beat, pick: PickInput, meme: MemeResult | undefined, plan: MemePlan, same?: Asset): Promise<Asset> {
  const { canvas } = plan.video;
  const sound = beat.role === 'sound';
  let input: string;
  let sourceUrl: string | undefined;
  let title = meme?.title ?? '';
  let trimmed: { start?: number; end?: number } = {};
  let source: Asset['source'];
  let replaced = false;
  const { ideal, max } = holdFor(beat.role, plan.style, beat.place);
  const asked = pick.hold ?? beat.hold;
  const want = asked ?? ideal;
  /** The opening and the ending play in full if they are short enough, unless a length was asked for. */
  const full = beat.place !== undefined && asked === undefined;
  const until = pick.end ?? (pick.start === undefined || full ? undefined : pick.start + want);
  // Cut in an earlier edit. For another use the clip needs another length, around the same moment.
  const known = meme?.source === 'index' ? confirmedPick(meme.id) : undefined;
  const recut = known !== undefined && known.place !== beat.place;
  const had = same?.source;
  const covers = had && existsSync(had.file) && (pick.start ?? 0) >= (had.start ?? 0) - 0.05 && (until ?? 0) <= (had.end ?? Infinity) + 0.05;

  if (pick.file) {
    input = resolve(pick.file);
    if (!existsSync(input)) throw new Error(`File not found: ${input}`);
    title = basename(input, extname(input));
  } else if (same && had && covers) {
    source = had;
    input = had.file;
    trimmed = { start: had.start, end: had.end };
    sourceUrl = same.sourceUrl;
    title = same.title;
  } else {
    const got = await fetchMeme({
      ...(meme ? { id: meme.id } : { url: pick.url }),
      format: sound ? 'mp3' : beat.role === 'overlay' && meme && (meme.kind === 'gif' || meme.kind === 'sticker') ? 'webm' : undefined,
      // Times given here may lie outside the known window, so ask for them instead of cutting inside it.
      ...(meme?.source === 'index' && meme.recipe && (pick.start !== undefined || until !== undefined) ? { start: pick.start, end: until } : {}),
      ...(recut && beat.place ? { whole: true } : {}),
      ...(meme?.recipe && same?.sourceUrl ? { video: same.sourceUrl } : {}),
      maxHeight: Math.min(1080, Math.max(480, canvas.height)),
      audio: false,
    });
    input = got.cachePath;
    trimmed = got.trim ?? {};
    source = { file: input, ...trimmed };
    replaced = !!got.insteadOf;
    sourceUrl = got.sourceUrl;
    title = got.resolvedTitle && !meme?.quote && meme?.source !== 'index' ? got.resolvedTitle : got.title;
  }

  const original = input;
  const still = !sound && isStill(input);
  let cut: Still | undefined;
  if (still) {
    cut = await readStill(input, { cutout: beat.role === 'overlay' && beat.cutout !== false, trim: pick.crop ?? true });
    input = join(temp, 'still.png');
    writeFileSync(input, cut.png);
  }
  const src = await probe(input);
  if (sound && !src.hasAudio) throw new Error('This file has no sound.');
  if (!sound && !src.hasVideo) throw new Error(`This file has no picture, so it can't be a ${beat.role}. Recast the beat as a sound.`);

  // The downloaded file is already cut to a known window; only look for the moment in uncut ones.
  const windowed = trimmed.start !== undefined || trimmed.end !== undefined;
  // Trim times are always seconds in the source, whatever part of it was downloaded.
  const offset = windowed ? (trimmed.start ?? 0) : 0;
  const look = !sound && !still ? await lookAtFile(input).catch(() => undefined) : undefined;
  let start = Math.max(0, (pick.start ?? offset) - offset);
  const fits = (from: number) => full && src.duration !== undefined && src.duration - from <= max + HOLD_SLACK;
  let end = pick.end !== undefined ? pick.end - offset : pick.start === undefined ? undefined : fits(start) ? src.duration : start + want;
  if (end !== undefined && end <= start) throw new Error(`end must be after start (source seconds${offset ? `; this clip begins at ${offset}s` : ''}).`);
  if (end === undefined && !still) {
    const length = src.duration ?? want;
    // A known window is used as it is, but one that was made for a line can be too long for an opening.
    const whole = fits(0) || (windowed && !recut && (!beat.place || known !== undefined));
    const moment = recut && beat.place && known.end !== undefined && sourceUrl && videoKey(sourceUrl) === videoKey(known.url) ? ([Math.max(0, (known.start ?? 0) - offset), known.end - offset] as const) : undefined;
    if (whole || length <= want * 1.15) end = whole ? length : Math.min(length, want);
    else if (moment && moment[1] - moment[0] <= want) {
      start = Math.min(moment[0], length - want);
      end = start + want;
    } else if (src.hasAudio) ({ start, end } = bestWindow(hideEmpty(envelope(await decodeMono(input)), [...(look?.empty ?? []), ...(moment ? [[0, moment[0]], [moment[1], length]] as [number, number][] : [])]), want));
    else {
      start = Math.min(firstPicture(look?.empty ?? []), Math.max(0, length - want));
      end = Math.min(length, start + want);
    }
  }
  if (src.duration && start >= src.duration) throw new Error(`start ${start}s is past the end of the clip (${src.duration}s).`);
  if (src.duration && end !== undefined) end = Math.min(end, src.duration);
  // A cut file is a few frames shorter or longer than asked. Keep the exact time, so the same window is found again.
  const endAt = (end ?? want) + offset;
  const trimEnd = [pick.end, trimmed.end].find((t) => t !== undefined && Math.abs(t - endAt) < 0.15) ?? endAt;

  // A green screen is never meant to be seen: overlays lose it, cutaways get a freeze of the video behind them.
  // A pack says which of its clips are green screens, so a flat blue background in any other cutaway is its own.
  // Overlays are still looked at: building a pack checks clips and GIFs only, never stickers.
  const ownBackground = beat.role === 'cutaway' && meme?.source === 'packs' && meme.greenScreen === false;
  const key = sound || still || src.hasAlpha || ownBackground ? undefined : (look?.screen ?? (meme?.greenScreen ? 'auto' : undefined));
  const standIn = beat.role === 'cutaway' && key !== undefined;
  const ext = sound ? 'wav' : beat.role === 'overlay' ? 'webm' : 'mp4';
  const output = join(resolve(dir), `${beat.id}-${slugify(title, 40)}.${ext}`);
  const vertical = canvas.height > canvas.width;
  const words: Partial<PrepOptions> = beat.label
    ? beat.role === 'overlay'
      ? // Someone standing on the bottom edge wears the words above the head, unless told otherwise.
        { label: beat.label, labelAt: beat.labelAt ?? (cut?.grounded ? 'top' : 'bottom'), labelMargin: 0, labelOutside: !(cut?.grounded && beat.labelAt === 'bottom') }
      : { label: beat.label, labelAt: beat.labelAt ?? 'bottom', labelMargin: vertical && beat.labelAt !== 'top' ? VERTICAL_BOTTOM_UNSAFE : SAFE_MARGIN }
    : {};
  const wide = canvas.width * Math.max(OVERLAY_SIZE, pick.size ?? beat.size ?? 0);
  const prep: PrepOptions = {
    input,
    output: standIn ? join(temp, 'keyed.mov') : output,
    format: standIn ? 'mov' : ext,
    stereo: true,
    ...(still ? {} : { start, end }),
    ...(standIn
      ? { chromaKey: key }
      : beat.role === 'cutaway'
      ? { width: canvas.width, height: canvas.height, fps: canvas.fps, fit: pick.fit ?? fitFor(src, canvas), autoCrop: pick.crop ?? true }
      : beat.role === 'overlay'
        ? { fps: canvas.fps, width: Math.round((beat.label ? wide : Math.min(src.width ?? 1080, wide) || 480) / 2) * 2, ...(key ? { chromaKey: key, tight: true } : {}), ...(pick.crop ? { autoCrop: true } : {}) }
        : {}),
    ...(still ? { stillSeconds: want } : {}),
    ...(standIn || sound ? {} : words),
  };
  let done: { path: string; info: ProbeInfo; cutOffBelow?: boolean } = await prepareMeme(prep);
  const at = freezeAt(beat, plan.video);
  if (standIn) {
    const flat = beat.label ? join(temp, 'flat.mp4') : output;
    await overBackdrop({ keyed: done.path, output: flat, canvas, fill: (pick.fit ?? fitFor(src, canvas)) === 'cover', video: footageOf(plan.video), at });
    done = beat.label ? await prepareMeme({ input: flat, output, format: 'mp4', ...words }) : { path: output, info: await probe(output) };
  }
  if (beat.asset && beat.asset.file !== basename(output)) rmSync(join(resolve(dir), beat.asset.file), { force: true });
  const seen = sound || still ? undefined : await lookAtFile(done.path).catch(() => undefined);
  const blank = (seen?.empty ?? []).reduce((s, [a, b]) => s + b - a, 0) > (done.info.duration ?? want) / 2;

  const env = done.info.hasAudio ? envelope(await decodeMono(done.path)) : [];
  const level = done.info.hasAudio ? await loudness(done.path) : {};
  // The agent can't hear. For anything spoken, tell it what the clip says.
  const spoken = !!meme?.quote || (!sound && (meme?.kind ?? 'clip') === 'clip');
  const said = settings.asr && done.info.hasAudio && spoken ? (await transcribe(done.path, meme?.language).catch(() => null))?.text : undefined;
  // What Whisper writes when it hears music or noise.
  const heard = said && !/^[\s\p{P}]*(you|thank you|thanks for watching|music|applause)?[\s\p{P}]*$/iu.test(said) ? said : undefined;

  const remarks = [
    replaced ? 'the known video is unavailable and this is another one: check that it is the right clip' : '',
    cut?.via === 'model' ? 'background removed: check the edges' : beat.role === 'overlay' && cut && !cut.transparent && beat.cutout !== false ? 'still has its background: it could not be removed here' : '',
    blank ? 'most of this window has no picture: pass start and end' : !standIn ? '' : footageOf(plan.video) ? 'green screen removed, over a freeze of the video' : 'green screen removed, over a dark background; pick it again once a draft render exists to put it over the film',
  ].filter(Boolean);

  return {
    file: basename(done.path),
    id: meme?.id ?? (pick.url ? `url:${pick.url}` : `file:${original}`),
    title,
    kind: (still ? 'image' : meme?.kind ?? (AUDIO_EXT.test(input) ? 'sfx' : 'clip')) as Kind,
    ...(sourceUrl ? { sourceUrl } : {}),
    trim: { start: r3(start + offset), end: r3(trimEnd) },
    ...(source && !still ? { source } : {}),
    duration: r3(done.info.duration ?? want),
    width: done.info.width,
    height: done.info.height,
    hasAudio: done.info.hasAudio,
    hasAlpha: done.info.hasAlpha && cut?.transparent !== false,
    ...(cut?.grounded || (beat.role === 'overlay' && done.cutOffBelow) ? { grounded: true } : {}),
    onset: r3(onsetOf(env)),
    ...level,
    ...(heard ? { heard } : {}),
    ...(meme?.attribution ? { attribution: meme.attribution } : {}),
    ...(meme?.license ? { license: meme.license } : {}),
    ...(remarks.length ? { note: remarks.join('; ') } : {}),
    rights: meme ? rightsLabel(meme) : pick.file ? 'user-supplied' : 'third-party',
    ...(standIn && footageOf(plan.video) ? { freeze: r3(at) } : {}),
    confirmed: false,
  };
}

function applyOverrides(beat: Beat, p: PickInput): void {
  if (p.offset !== undefined) beat.offset = p.offset;
  if (p.hold !== undefined) beat.hold = p.hold;
  if (p.position) beat.position = p.position;
  if (p.size !== undefined) beat.size = p.size;
  if (p.mode) beat.mode = p.mode;
  if (p.mute !== undefined) beat.mute = p.mute;
  if (p.label?.trim()) beat.label = p.label.trim();
  else if (p.label !== undefined) delete beat.label;
  if (p.labelAt) beat.labelAt = p.labelAt;
  if (p.cutout !== undefined) beat.cutout = p.cutout;
}

/**
 * Download and prepare picks, and record the verdict on ones already prepared. A confirmed index meme
 * keeps its exact video and trim for every later project; a rejected one never comes back.
 */
export async function pickMemes(o: PickOptions): Promise<{ plan: MemePlan; image?: Buffer; rows: string[]; outcomes: PickOutcome[] }> {
  const plan = loadPlan(o.dir);
  const outcomes: PickOutcome[] = [];
  const find = (id: string) => {
    const b = plan.beats.find((x) => x.id === id);
    if (!b) throw new Error(`No beat "${id}". Beats in this plan: ${plan.beats.map((x) => x.id).join(', ') || 'none'}.`);
    return b;
  };
  const work: { beat: Beat; pick: PickInput; same?: Asset }[] = [];

  // Check the whole call first: a mistake in one part must not leave the others half done.
  for (const id of o.confirm ?? []) if (!find(id).asset) throw new Error(`Beat "${id}" has nothing to confirm yet. Pick a clip first.`);
  for (const { beat: id } of o.reject ?? []) if (!find(id).asset) throw new Error(`Beat "${id}" has nothing to reject yet.`);
  for (const p of o.picks ?? []) {
    const beat = find(p.beat);
    if (beat.role === 'zoom') throw new Error(`Beat "${p.beat}" is a zoom: it uses the video itself and needs no pick.`);
    const named = [p.choice, p.url, p.file].filter(Boolean).length;
    if (named > 1) throw new Error(`Beat "${p.beat}": pass only one of choice, url or file.`);
    if (!named && (!beat.asset || o.reject?.some((r) => r.beat === p.beat))) throw new Error(`Beat "${p.beat}": pass choice (A, B, C or an id), url or file.`);
    checkPlace(beat.id, { ...p, place: beat.place, role: beat.role });
  }

  for (const id of o.confirm ?? []) {
    const beat = find(id);
    if (!beat.asset) continue;
    beat.asset.confirmed = true;
    if (beat.asset.id.startsWith('index:') && beat.asset.sourceUrl) {
      confirmPick(beat.asset.id, { url: beat.asset.sourceUrl, start: beat.asset.trim.start, end: beat.asset.trim.end, ...(beat.place ? { place: beat.place } : {}), title: beat.candidates.find((c) => c.id === beat.asset!.id)?.resolved?.title ?? beat.asset.title });
    }
    outcomes.push({ beat: id, ok: true, detail: `confirmed "${beat.asset.title}"` });
  }

  for (const { beat: id, reason } of o.reject ?? []) {
    const beat = find(id);
    const bad = beat.asset;
    if (!bad) continue;
    rejectPick(bad.id, bad.sourceUrl ?? bad.id, reason);
    forgetResolved(bad.id);
    rmSync(join(resolve(o.dir), bad.file), { force: true });
    delete beat.asset;
    delete beat.picked;
    outcomes.push({ beat: id, ok: true, detail: `rejected "${bad.title}"${reason ? ` (${reason})` : ''}; it won't be offered for this meme again` });
    if (o.picks?.some((p) => p.beat === id)) continue;
    // An index meme gets another video of the same meme; anything else moves on to the next candidate.
    const again = bad.id.startsWith('index:') && bad.kind !== 'image' ? bad.id : beat.candidates[beat.candidates.findIndex((c) => c.id === bad.id) + 1]?.id;
    if (again) work.push({ beat, pick: { beat: id, choice: again } });
    else outcomes.push({ beat: id, ok: false, detail: 'no candidates left; cast this beat again with other words' });
  }

  for (const p of o.picks ?? []) {
    const beat = find(p.beat);
    applyOverrides(beat, p);
    if (!p.choice && !p.url && !p.file) {
      const same = beat.asset!.id;
      // Placement-only change: nothing to download again.
      if (p.start === undefined && p.end === undefined && p.hold === undefined && !p.fit && p.crop === undefined && p.label === undefined && !p.labelAt && p.cutout === undefined) {
        outcomes.push({ beat: beat.id, ok: true, detail: 'updated placement' });
        continue;
      }
      const from = same.startsWith('url:') ? { url: same.slice(4) } : same.startsWith('file:') ? { file: same.slice(5) } : { choice: same };
      // Another length, end, fit or label is not another moment: stay where the clip already starts.
      const { trim, kind } = beat.asset!;
      const stay = kind !== 'image' && p.start === undefined ? { start: trim.start, ...(p.end === undefined && p.hold === undefined ? { end: trim.end } : {}) } : {};
      work.push({ beat, pick: { ...p, ...stay, ...from }, same: beat.asset });
    } else work.push({ beat, pick: p });
  }

  const done: Beat[] = [];
  await mapLimit(work, 3, async ({ beat, pick, same }) => {
    try {
      const id = pick.choice && (beat.candidates.find((c) => c.key === pick.choice!.toUpperCase())?.id ?? pick.choice);
      const meme = id ? await getMeme(id) : undefined;
      if (id && !meme) throw new Error(`"${pick.choice}" is neither a candidate of this beat (${beat.candidates.map((c) => c.key).join(', ') || 'none'}) nor a known meme id.`);
      beat.asset = await prepareAsset(o.dir, beat, pick, meme, plan, same);
      beat.picked = beat.asset.id;
      done.push(beat);
      const a = beat.asset;
      outcomes.push({
        beat: beat.id,
        ok: true,
        detail: `${a.title} · ${a.duration}s${a.width ? ` · ${a.width}x${a.height}` : ''}${a.hasAlpha ? ' · transparent' : ''}${a.hasAudio ? '' : ' · silent'}${beat.label ? ` · says "${beat.label}"` : ''}${a.note ? ` · ${a.note}` : ''}${a.kind === 'image' ? ' · still picture' : ` · from ${a.trim.start}s to ${a.trim.end}s of the source`}${a.heard ? ` · speech recognition hears: "${a.heard.slice(0, 120)}"` : ''}`,
      });
    } catch (e) {
      outcomes.push({ beat: beat.id, ok: false, detail: (e as Error).message.split('\n')[0]!.slice(0, 300) });
    }
  });
  savePlan(o.dir, plan);

  const ready = plan.beats.filter((b) => done.includes(b));
  const cells: Cell[][] = [];
  const rows: string[] = [];
  const fileOf = (b: Beat) => join(resolve(o.dir), b.asset!.file);
  for (const b of ready.filter((x) => x.asset!.kind !== 'image')) {
    cells.push(b.role === 'sound' ? [{ wave: fileOf(b) }] : [0.05, 0.35, 0.65, 0.92].map((f) => ({ src: fileOf(b), at: b.asset!.duration * f })));
    rows.push(b.id);
  }
  // One look is enough for a picture that doesn't move, so four share a row.
  const stills = ready.filter((x) => x.asset!.kind === 'image');
  for (let i = 0; i < stills.length; i += 4) {
    cells.push(stills.slice(i, i + 4).map((b) => ({ src: fileOf(b), at: b.asset!.duration / 2 })));
    rows.push(`stills ${stills.slice(i, i + 4).map((b) => b.id).join(' | ')}`);
  }
  const image = rows.length ? await sheet(cells, cellFor(plan.video.canvas.width, plan.video.canvas.height, 260)).catch(() => undefined) : undefined;
  return { plan, image, rows, outcomes };
}

export function describePicks(o: { plan: MemePlan; rows: string[]; outcomes: PickOutcome[]; hasImage: boolean }): string {
  const out = o.outcomes.map((x) => `${x.ok ? 'ok ' : 'FAILED '} ${x.beat}: ${x.detail}`);
  const open = o.plan.beats.filter((b) => b.role !== 'zoom' && !b.asset).map((b) => b.id);
  const waiting = o.plan.beats.filter((b) => b.asset && !b.asset.confirmed).map((b) => b.id);
  if (o.hasImage) out.push('', `Image, row by row: ${o.rows.join('; ')}. Frames of the prepared file left to right; stills share a row. Sounds show a waveform.`);
  out.push('');
  if (waiting.length) out.push(`Waiting for your verdict: ${waiting.join(', ')}. Check that each is the right moment, has no watermark and reads at this size, then pick_memes {confirm: [...], reject: [{beat, reason}]}.`);
  if (open.length) out.push(`Still without a clip: ${open.join(', ')}.`);
  if (!waiting.length && !open.length) out.push('Every beat is confirmed. Next: place_memes.');
  return out.join('\n');
}
