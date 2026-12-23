import { DEFAULT_VOICE_LUFS, DUCK_DB, HOLD, HOLD_SLACK, LEVEL, MIN_SEEN_SECONDS, PEAK_CEILING_DB, TIMING, ZOOM_SCALE, budget, holdFor, isCleared, overlayBox } from './rules.ts';
import { clock, r3, wordTime } from './transcript.ts';
import type { Beat, Issue, Item, Line, MemePlan, Timeline, VideoMap } from './types.ts';

/** Where a beat reacts, in the original video. `after` = it follows a line, so it needs a tiny delay. */
export function anchorOf(beat: Beat, video: VideoMap): { t: number; after: boolean; line?: Line } | undefined {
  if (beat.place) return beat.place === 'opening' ? { t: 0, after: false } : { t: video.canvas.duration, after: true };
  const line = video.lines.find((l) => l.n === (beat.afterLine ?? beat.onLine));
  if (beat.at !== undefined) return { t: beat.at + (beat.offset ?? 0), after: false };
  if (!line) return undefined;
  if (beat.afterLine !== undefined) return { t: line.end + (beat.offset ?? 0), after: true, line };
  const word = beat.onWord ? wordTime(line, beat.onWord) : undefined;
  return { t: (word ?? line.start) + (beat.offset ?? 0), after: false, line };
}

/** The second of the film a green-screen clip stands on: the picture it interrupts. */
export const freezeAt = (beat: Beat, video: VideoMap): number => Math.max(0, Math.min(anchorOf(beat, video)?.t ?? 0, video.canvas.duration - 0.1));

/** Beats close together are one moment: a punch-in and its boom are one joke, not two. The opening and the ending don't count. */
export function momentsOf(plan: MemePlan): number {
  const times = plan.beats.filter((b) => !b.place).map((b) => anchorOf(b, plan.video)?.t).filter((t): t is number => t !== undefined).sort((a, b) => a - b);
  let count = 0;
  let last = -Infinity;
  for (const t of times) {
    if (t - last > TIMING.sameMomentSeconds) count++;
    last = t;
  }
  return count;
}

/** Quiet time available from t until someone speaks again. */
function roomAt(t: number, video: VideoMap): number {
  for (const l of video.lines) {
    if (l.start <= t + 0.05 && l.end > t + 0.05) return 0;
    if (l.start > t) return l.start - t;
  }
  return video.canvas.duration - t;
}

function gainFor(beat: Beat, voice: number): number {
  const a = beat.asset!;
  if (!a.hasAudio || beat.mute || a.lufs === undefined) return 0;
  let gain = voice + LEVEL[beat.role] - a.lufs;
  if (a.peakDb !== undefined) gain = Math.min(gain, PEAK_CEILING_DB - a.peakDb);
  return Math.round(Math.max(-30, Math.min(12, gain)) * 10) / 10;
}

/**
 * Turn the plan into exact placements and check them. Pure: no files, no network. Errors mean the result
 * would be wrong; warnings are judgement calls to look at.
 */
export function compile(plan: MemePlan): Timeline {
  const { video } = plan;
  const { canvas } = video;
  const frame = 1 / canvas.fps;
  // Exact frame times, not rounded: a millisecond late is a frame late in some editors.
  const snap = (t: number) => Math.max(0, Math.round(t * canvas.fps)) / canvas.fps;
  const voice = video.lufs ?? DEFAULT_VOICE_LUFS;
  const issues: Issue[] = [];
  const err = (beat: string | undefined, message: string) => void issues.push({ level: 'error', ...(beat ? { beat } : {}), message });
  const warn = (beat: string | undefined, message: string) => void issues.push({ level: 'warning', ...(beat ? { beat } : {}), message });

  if (video.transcript === 'script') err(undefined, 'The timings are estimates from a script. Run read_video again with the voice-over, the scene times or a draft render, then place.');
  // Scenes are pictures, not speech: nobody to talk over, and a clip between two of them is a scene of its own.
  const scenes = video.transcript === 'scenes';
  // A quick voice-over never waits for a meme: pictures are silent on top of it unless the beat says otherwise.
  const narrated = plan.style === 'narrated' && !scenes;

  const ending = plan.beats.some((b) => b.place === 'ending');

  const items: Item[] = [];
  /** Where an item belongs in the original. A sound starts before its line but still belongs to it. */
  const place = new Map<Item, number>();
  /** Silence before a sound is heard, plus its head start on the picture. */
  const early = new Map<Item, number>();
  for (const beat of plan.beats) {
    const anchor = anchorOf(beat, video);
    if (!anchor) {
      err(beat.id, `Line ${beat.afterLine ?? beat.onLine} no longer exists. Cast this beat again with a new anchor.`);
      continue;
    }
    if (anchor.line && beat.anchorText !== undefined && anchor.line.text !== beat.anchorText) {
      err(beat.id, `The line it reacts to ("${beat.anchorText}") is gone; line ${anchor.line.n} is now "${anchor.line.text}". Cast it again on another line, or remove it.`);
    }
    if (beat.onWord && anchor.line?.words && wordTime(anchor.line, beat.onWord) === undefined) warn(beat.id, `"${beat.onWord}" is not in line ${anchor.line.n} any more, so it lands on the start of the line.`);
    if (beat.place && beat.role !== 'cutaway') err(beat.id, `Only a cutaway can be the ${beat.place}.`);
    if (beat.place && plan.beats.find((b) => b.place === beat.place) !== beat) err(beat.id, `The video already has another ${beat.place}. Keep one.`);
    const a = beat.asset;
    if (beat.role !== 'zoom') {
      if (!a) {
        err(beat.id, 'No clip picked yet. Use pick_memes, or remove the beat.');
        continue;
      }
      if (!a.confirmed) err(beat.id, `"${a.title}" has not been confirmed. Look at its frames, then pick_memes {confirm: ["${beat.id}"]} or {reject: [...]}.`);
      if (plan.purpose === 'commercial' && !isCleared(a.rights)) err(beat.id, `"${a.title}" is ${a.rights}: not cleared for a commercial video.`);
    }

    if (a?.freeze !== undefined && Math.abs(a.freeze - freezeAt(beat, video)) > 0.5) warn(beat.id, `It stands on the picture of the film at ${clock(a.freeze)}, but it now plays at ${clock(anchor.t)}. Pick the same clip again (its choice, url or file) to renew the picture.`);

    const hit = anchor.t + (anchor.after && !scenes ? TIMING.visualDelayFrames * frame : 0);
    let hold = r3(beat.role === 'zoom' ? (beat.hold ?? HOLD.zoom.ideal) : Math.min(beat.hold ?? a!.duration, a!.duration));
    const wanted = snap(beat.role === 'sound' ? hit - TIMING.soundLeadFrames * frame - a!.onset : hit);
    // Ending on a clip: the last line often runs right up to the end of the film.
    let srcAt = beat.role === 'cutaway' && anchor.t <= canvas.duration + 0.05 ? Math.min(wanted, snap(canvas.duration)) : wanted;
    if (srcAt > canvas.duration + 0.05) {
      err(beat.id, `Starts at ${clock(srcAt)}, after the video ends (${clock(canvas.duration)}).`);
      continue;
    }
    const spokenAfter = video.lines.some((l) => l.end > srcAt + TIMING.spillSeconds);
    if (beat.role === 'cutaway' && beat.mode !== 'over' && anchor.after && !spokenAfter && canvas.duration - srcAt < TIMING.flashSeconds) srcAt = snap(canvas.duration);
    // Shots change every few seconds here. An overlay comments on one of them, so it comes and goes with it;
    // a full-screen meme must not leave a sliver of a shot beside it. An exact time or length is left alone.
    if (narrated && !beat.place && beat.mode !== 'insert' && beat.at === undefined && !beat.offset) {
      if (beat.role === 'overlay') srcAt = snap(video.cuts.find((c) => c > srcAt && c - srcAt < MIN_SEEN_SECONDS) ?? srcAt);
      if (beat.role === 'cutaway' && !anchor.after) srcAt = snap(video.cuts.find((c) => c < srcAt && srcAt - c <= TIMING.flashSeconds) ?? srcAt);
      const cut = video.cuts.find((c) => c - srcAt >= MIN_SEEN_SECONDS - frame);
      if (beat.role === 'overlay' && beat.hold === undefined && cut !== undefined && cut < srcAt + hold) hold = r3(cut - srcAt);
      if (beat.role === 'cutaway') {
        const next = video.cuts.find((c) => c > srcAt + hold && c - srcAt - hold <= TIMING.flashSeconds);
        if (next !== undefined) srcAt = snap(next - hold);
      }
    }
    // A picture still up when the film ends just ends with it.
    const left = canvas.duration - srcAt;
    if (narrated && !beat.place && !beat.mode && left >= MIN_SEEN_SECONDS && (beat.role === 'overlay' || (beat.role === 'cutaway' && spokenAfter))) hold = r3(Math.min(hold, left));
    // Nothing hangs over into the ending: that clip has the screen and the sound to itself.
    const free = snap(canvas.duration) - srcAt;
    const onTop = beat.role !== 'cutaway' || beat.mode === 'over' || (!beat.mode && srcAt + hold <= canvas.duration + frame);
    if (ending && !beat.place && onTop && free < hold) {
      // A sound can start with silence: what counts is how much of it is heard.
      const lead = beat.role === 'sound' ? a!.onset : 0;
      if (free - lead < Math.max(frame, Math.min(TIMING.flashSeconds, (hold - lead) / 2))) {
        err(beat.id, 'There is no room for it before the ending starts. Move it earlier, or drop it.');
        continue;
      }
      if (free - lead < Math.min(hold - lead, MIN_SEEN_SECONDS) - frame) warn(beat.id, `Only ${(free - lead).toFixed(1)}s of it plays before the ending starts. Move it earlier, or drop it.`);
      else if (beat.role === 'sound' && hold - free > 0.25) warn(beat.id, `The ending cuts off its last ${(hold - free).toFixed(1)}s. Move it earlier, or use a shorter sound.`);
      hold = r3(free);
    }
    const talkedOver = narrated && !beat.place && beat.role !== 'sound' && beat.mute === undefined && beat.mode !== 'insert' && spokenAfter;
    const audible = !!a?.hasAudio && !(beat.mute ?? talkedOver);

    let mode: Item['mode'] = 'over';
    if (beat.role === 'cutaway') {
      const room = scenes ? Infinity : roomAt(srcAt, video);
      const midway = video.lines.some((l) => srcAt > l.start + (scenes ? 0.05 : -0.05) && srcAt < l.end - 0.05);
      const pastEnd = srcAt + hold > canvas.duration + frame;
      mode = beat.place ? 'insert' : beat.mode ?? (scenes || pastEnd || (!narrated && audible && hold > room + TIMING.spillSeconds) ? 'insert' : 'over');
      if (mode === 'over' && audible && hold > room + TIMING.spillSeconds) warn(beat.id, 'Its sound plays over someone talking. Mute it, shorten it, or use mode "insert".');
      if (mode === 'insert' && midway && !beat.place) warn(beat.id, `Pauses the video in the middle of a ${scenes ? 'scene' : 'line'}. Anchor it after a line instead.`);
    } else if (srcAt + hold > canvas.duration + 0.25) warn(beat.id, `Runs ${(srcAt + hold - canvas.duration).toFixed(1)}s past the end of the video and will be cut off.`);
    const longest = holdFor(beat.role, plan.style, beat.place).max;
    if (hold > longest + HOLD_SLACK) warn(beat.id, `Holds for ${hold.toFixed(1)}s; ${beat.place === 'opening' ? 'people leave an opening' : beat.place ? 'an ending drags' : `${beat.role}s stop being funny`} after about ${longest}s.`);

    const item: Item = {
      beat: beat.id,
      role: beat.role,
      title: a?.title ?? 'Punch-in',
      ...(a ? { file: a.file } : {}),
      srcAt,
      at: srcAt,
      hold,
      mode,
      gainDb: a ? gainFor(beat, voice) : 0,
      duckDb: mode === 'over' && audible && video.hasAudio !== false ? (beat.role === 'cutaway' ? DUCK_DB : beat.role === 'overlay' ? DUCK_DB / 2 : 0) : 0,
      hasAudio: audible,
      hasAlpha: !!a?.hasAlpha,
      ...(beat.role === 'overlay' ? { box: overlayBox(canvas, a!, beat.size, beat.position) } : {}),
      ...(beat.role === 'zoom' ? { zoom: beat.size && beat.size > 1 ? beat.size : ZOOM_SCALE } : {}),
    };
    items.push(item);
    place.set(item, anchor.after ? srcAt : Math.max(srcAt, snap(hit)));
    if (beat.role === 'sound') early.set(item, a!.onset + (TIMING.soundLeadFrames + 1) * frame);
  }

  // An insert pauses the video, so everything after it moves later.
  const edge = new Map(plan.beats.map((b) => [b.id, b.place === 'opening' ? -1 : b.place === 'ending' ? 1 : 0]));
  items.sort((x, y) => edge.get(x.beat)! - edge.get(y.beat)! || place.get(x)! - place.get(y)! || Number(y.mode === 'insert') - Number(x.mode === 'insert'));
  let shift = 0;
  for (const it of items) {
    it.at = snap(it.srcAt + shift);
    if (it.mode === 'insert') {
      it.hold = snap(it.hold);
      shift += it.hold;
    }
  }
  const total = canvas.duration + shift;

  // Memes come so quickly here that one simply takes over from the last.
  if (narrated) {
    const sameSpot = (x: Item, y: Item) => x.role === y.role && x.mode === 'over' && (x.role === 'cutaway' || (x.role === 'overlay' && x.box!.x === y.box!.x));
    items.forEach((x, i) => {
      const next = items.slice(i + 1).find((y) => sameSpot(x, y));
      if (next && next.at < x.at + x.hold && next.at - x.at >= MIN_SEEN_SECONDS) x.hold = r3(next.at - x.at);
    });
  }

  const from = (i: Item) => i.at + (early.get(i) ?? 0);
  // Lengths are rounded to a millisecond, so clips that touch can seem to overlap by less than a frame.
  const overlaps = (x: Item, y: Item, slack = -frame / 2) => from(x) < y.at + y.hold + slack && from(y) < x.at + x.hold + slack;
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const [x, y] = [items[i]!, items[j]!];
      const pair = `${x.beat} and ${y.beat}`;
      if (x.role === 'cutaway' && y.role === 'cutaway' && overlaps(x, y)) err(y.beat, `${pair} both fill the screen at ${clock(y.at)}. Move or drop one.`);
      else if (x.role === 'overlay' && y.role === 'overlay' && overlaps(x, y) && x.box!.x === y.box!.x && x.box!.y === y.box!.y) warn(y.beat, `${pair} sit in the same corner at ${clock(y.at)}.`);
      else if (x.role === 'sound' && y.role === 'sound' && overlaps(x, y, TIMING.soundAirSeconds)) warn(y.beat, `${pair} are two sounds on top of each other.`);
      else if ([x, y].some((k) => k.role === 'sound') && [x, y].some((k) => k.role === 'cutaway' && k.hasAudio) && overlaps(x, y)) warn(y.beat, `${pair} play two meme sounds at once. Mute the clip or drop the sound.`);
      else if ([x, y].some((k) => k.role === 'zoom') && [x, y].some((k) => k.role === 'cutaway') && overlaps(x, y)) warn(y.beat, `${pair}: the cutaway hides the zoom.`);
    }
  }

  const moments = momentsOf(plan);
  const limit = budget(canvas.duration, plan.style);
  if (moments > limit.max) warn(undefined, `${moments} meme moments in ${clock(canvas.duration)}; ${plan.style} style suits up to ${limit.max}. Cut the weakest.`);
  const seen = new Map<string, string>();
  for (const b of plan.beats) {
    if (!b.asset) continue;
    const first = seen.get(b.asset.id);
    if (first) warn(b.id, `Same meme as ${first}. Fine as a running gag, otherwise pick another.`);
    else seen.set(b.asset.id, b.id);
  }
  if (moments >= 4 && new Set(plan.beats.map((b) => b.role)).size === 1) warn(undefined, `Every beat is a ${plan.beats[0]!.role}. Mix in another kind so it doesn't feel like a formula.`);

  const credits = [...new Set(plan.beats.filter((b) => b.asset).map((b) => `${b.asset!.title}${b.asset!.attribution ? `: ${b.asset!.attribution}` : b.asset!.sourceUrl ? `: ${b.asset!.sourceUrl}` : ''}${b.asset!.license ? ` [${b.asset!.license}]` : ''}`))];
  return { items, issues, canvas, total, credits };
}
