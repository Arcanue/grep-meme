import { resolve } from 'node:path';
import { settings } from '../config.ts';
import { getMeme, searchMemes } from '../engine.ts';
import { confirmedPick, isRejected, recentUses } from '../memory.ts';
import { resolveRecipe, weakTitle } from '../providers/youtube.ts';
import { cosine, embed } from '../search/semantic.ts';
import type { Kind, MemeResult, SourceName } from '../types.ts';
import { localPath, log, mapLimit, overlap, tokens } from '../util.ts';
import { loadPlan, savePlan } from './plan.ts';
import { budget, holdFor, isCleared, kindsFor } from './rules.ts';
import { sheet, type Cell } from './sheet.ts';
import { clock, wordTime } from './transcript.ts';
import { momentsOf } from './place.ts';
import { PLACES, type Beat, type Candidate, type MemePlan, type Place, type Position, type Role } from './types.ts';

export interface BeatInput {
  id?: string;
  role: Role;
  place?: Place;
  after_line?: number;
  on_line?: number;
  on_word?: string;
  at?: number;
  offset?: number;
  moment: string;
  queries?: string[];
  kinds?: Kind[];
  hold?: number;
  position?: Position;
  size?: number;
  mode?: 'over' | 'insert';
  mute?: boolean;
  label?: string;
}

export interface CastOptions {
  dir: string;
  beats: BeatInput[];
  remove?: string[];
  perBeat?: number;
  sources?: SourceName[];
}

const POOL = 30;
/** Sources whose results come with a license that allows commercial use (Freesound is checked per sound). */
const CLEARABLE: SourceName[] = ['packs', 'freesound'];

export function rightsLabel(r: MemeResult): string {
  if (r.rights) return r.rights;
  if (r.source === 'freesound') return /NC|Sampling/i.test(r.license ?? '') ? 'non-commercial' : 'open-license';
  return 'third-party';
}

/** The film waits for its opening and its ending, so neither can be shifted or play over it. */
export function checkPlace(id: string, b: { place?: Place; role: Role; offset?: number; mode?: 'over' | 'insert' }): void {
  if (!b.place) return;
  if (!PLACES.includes(b.place)) throw new Error(`Beat ${id}: place is "opening" or "ending", not "${b.place}".`);
  if (b.role !== 'cutaway') throw new Error(`Beat ${id}: the ${b.place} is a clip that fills the screen, so its role is cutaway.`);
  if (b.offset || b.mode === 'over') throw new Error(`Beat ${id}: the ${b.place} plays before or after the film, so it takes no offset and no mode "over".`);
}

function toBeat(input: BeatInput, plan: MemePlan, id: string): Beat {
  const anchors = [input.place, input.after_line, input.on_line, input.at].filter((x) => x !== undefined);
  if (anchors.length !== 1) throw new Error(`Beat ${id}: give exactly one of place, after_line, on_line or at.`);
  checkPlace(id, input);
  const n = input.after_line ?? input.on_line;
  const line = n !== undefined ? plan.video.lines.find((l) => l.n === n) : undefined;
  if (n !== undefined && !line) throw new Error(`Beat ${id}: there is no line ${n}. Lines run from 1 to ${plan.video.lines.length}.`);
  if (input.on_word) {
    if (!line || input.on_line === undefined) throw new Error(`Beat ${id}: on_word needs on_line.`);
    if (wordTime(line, input.on_word) === undefined) throw new Error(`Beat ${id}: "${input.on_word}" is not in line ${n} with its own timing ("${line.text}"). Use "at" instead.`);
  }
  const queries = (input.queries?.length ? input.queries : [input.moment]).map((q) => q.trim()).filter(Boolean).slice(0, 4);
  return {
    id,
    role: input.role,
    ...(input.place ? { place: input.place } : {}),
    ...(input.after_line !== undefined ? { afterLine: input.after_line } : {}),
    ...(input.on_line !== undefined ? { onLine: input.on_line } : {}),
    ...(input.on_word ? { onWord: input.on_word } : {}),
    ...(input.at !== undefined ? { at: input.at } : {}),
    ...(input.offset ? { offset: input.offset } : {}),
    ...(line ? { anchorText: line.text } : {}),
    moment: input.moment,
    queries,
    ...(input.kinds?.length ? { kinds: input.kinds } : {}),
    ...(input.hold ? { hold: input.hold } : {}),
    ...(input.position ? { position: input.position } : {}),
    ...(input.size ? { size: input.size } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    ...(input.mute !== undefined ? { mute: input.mute } : {}),
    ...(input.label?.trim() ? { label: input.label.trim() } : {}),
    candidates: [],
  };
}

interface Scored {
  r: MemeResult;
  score: number;
  why: string[];
}

const textOf = (r: MemeResult) => [r.title, r.quote, r.description?.slice(0, 220), r.emotions?.length ? `Mood: ${r.emotions.join(', ')}.` : ''].filter(Boolean).join('. ');

/** How well a result says what the beat needs, 0..1. */
async function fits(beat: Beat, pool: MemeResult[]): Promise<number[]> {
  const words = (r: MemeResult) => {
    const own = [r.title, r.quote, ...r.tags.slice(0, 12)].filter(Boolean).join(' ');
    return Math.max(...beat.queries.map((q) => (tokens(q).length ? overlap(q, own) : 0)), 0);
  };
  const lexical = pool.map(words);
  const vectors = await embed([[beat.moment, ...beat.queries].join('. '), ...pool.map(textOf)]).catch((e: Error) => {
    log(`ranking without meaning: ${e.message}`);
    return null;
  });
  if (!vectors) return lexical;
  // gte-small packs related and unrelated text into roughly 0.74-0.88, so stretch that range.
  return pool.map((_, i) => 0.65 * Math.min(1, Math.max(0, (cosine(vectors[0]!, vectors[i + 1]!) - 0.74) / 0.14)) + 0.35 * lexical[i]!);
}

/** One scale for every source, so a great pack sound can beat a mediocre index entry and the other way round. */
function judge(r: MemeResult, fit: number, beat: Beat, plan: MemePlan, project: string): Scored {
  const why: string[] = [];
  let score = fit;
  if (r.source === 'index' && confirmedPick(r.id)) {
    score += 0.25;
    why.push('confirmed in an earlier edit');
  } else if (r.source === 'index') score += r.confidence === 'high' ? 0.18 : 0.05;
  else if (r.source === 'packs') score += 0.12;
  if (r.quote) why.push(`says "${r.quote.slice(0, 60)}"`);

  const { ideal, max } = holdFor(beat.role, plan.style, beat.place);
  if (r.duration) {
    if (r.duration <= Math.max(max, ideal * 2)) score += 0.08;
    else if (r.duration > 20) score -= 0.08;
  }
  if (beat.role === 'overlay') {
    if (r.transparent) {
      score += 0.12;
      why.push('transparent');
    } else if (r.greenScreen) why.push('green screen, will be keyed');
    else if (r.kind === 'image' && settings.cutout) why.push('picture, background will be removed');
    else score -= 0.15;
  }
  const lang = plan.audience.language;
  if (lang && r.language) {
    if (r.language === lang) {
      score += 0.08;
      why.push(`in the video's language (${lang})`);
    } else score -= 0.12;
  }
  const used = recentUses(r.id, project);
  if (used) {
    score -= Math.min(0.3, 0.12 * used);
    why.push(`already used in ${used} recent project(s)`);
  }
  return { r, score, why };
}

function playable(r: MemeResult, beat: Beat): boolean {
  if (beat.role !== 'overlay' || beat.kinds?.length) return true;
  return r.kind !== 'clip' || !!r.greenScreen;
}

async function poolFor(beat: Beat, plan: MemePlan, sources: SourceName[] | undefined, errors: Set<string>): Promise<MemeResult[]> {
  const kinds = beat.kinds ?? kindsFor(beat.role, beat.place ? 'balanced' : plan.style);
  const commercial = plan.purpose === 'commercial';
  const allowed = commercial ? CLEARABLE.filter((s) => !sources?.length || sources.includes(s)) : sources;
  const byId = new Map<string, MemeResult>();
  for (const query of beat.queries) {
    const out = await searchMemes({ query, kinds, sources: allowed, region: plan.audience.region, limit: 12, safe: settings.safe });
    for (const e of out.errors) errors.add(`${e.source}: ${e.error}`);
    for (const r of out.results) {
      if (byId.has(r.id) || !playable(r, beat)) continue;
      if (commercial && !isCleared(rightsLabel(r))) continue;
      // Rejecting the pinned video of a meme leaves its other videos.
      if (r.pageUrl && !r.recipe?.search && isRejected(r.id, r.pageUrl)) continue;
      byId.set(r.id, r);
    }
  }
  return [...byId.values()].slice(0, POOL);
}

/** Find candidates for every beat in one go, rank them on one scale and save them to the plan. */
export async function castBeats(o: CastOptions): Promise<{ plan: MemePlan; image?: Buffer; rows: string[]; cast: Beat[]; errors: string[] }> {
  const plan = loadPlan(o.dir);
  const project = resolve(o.dir);
  const per = Math.min(5, Math.max(1, o.perBeat ?? 3));
  if (o.remove?.length) plan.beats = plan.beats.filter((b) => !o.remove!.includes(b.id));

  // Check every beat before searching, so one typo doesn't leave a half-written plan.
  const taken = new Set(plan.beats.map((b) => b.id));
  const cast = o.beats.map((input) => {
    let id = input.id?.trim();
    if (id && !/^[a-z0-9][a-z0-9-]{0,30}$/i.test(id)) throw new Error(`Beat id "${id}" must be letters, digits and dashes.`);
    for (let i = plan.beats.length + 1; !id || (!input.id && taken.has(id)); i++) id = `b${i}`;
    taken.add(id);
    return toBeat(input, plan, id);
  });
  // Look at the plan as it will be, so two beats can swap places in one call.
  const after = [...plan.beats.filter((b) => !cast.some((c) => c.id === b.id)), ...cast];
  for (const place of PLACES) {
    const both = after.filter((b) => b.place === place).map((b) => b.id);
    if (both.length > 1) throw new Error(`${both.join(' and ')} would both be the ${place}. Keep one: remove the other, or give it a line.`);
  }

  // Same joke, other timing: keep the clip that was already picked and looked at.
  const kept = new Set<Beat>();
  const errors = new Set<string>();
  for (const beat of cast) {
    const old = plan.beats.find((b) => b.id === beat.id);
    if (!old?.asset || o.sources?.length || o.perBeat) continue;
    if (old.role !== beat.role || old.moment !== beat.moment || String(old.queries) !== String(beat.queries) || String(old.kinds) !== String(beat.kinds)) continue;
    // What is baked into the file stays; pick_memes changes that.
    Object.assign(beat, { candidates: old.candidates, picked: old.picked, asset: old.asset }, old.label ? { label: old.label } : {}, old.labelAt ? { labelAt: old.labelAt } : {}, old.cutout !== undefined ? { cutout: old.cutout } : {});
    if (!old.label) delete beat.label;
    kept.add(beat);
    if (beat.place !== old.place) errors.add(`${beat.id} keeps the ${old.asset.duration}s it was cut to for ${old.place ? `the ${old.place}` : 'its line'}. To cut it for its new place, pick the same clip again (its choice, url or file).`);
  }

  const pools = await mapLimit(cast, 3, async (beat) => {
    if (kept.has(beat)) return [] as Scored[];
    if (!(beat.kinds ?? kindsFor(beat.role, beat.place ? 'balanced' : plan.style)).length) return [] as Scored[];
    const pool = await poolFor(beat, plan, o.sources, errors);
    const fit = await fits(beat, pool);
    return pool.map((r, i) => judge(r, fit[i]!, beat, plan, project)).sort((a, b) => b.score - a.score);
  });

  // The same meme twice in one video is only funny on purpose: later beats prefer something else.
  const taking = new Map<string, string>(plan.beats.filter((b) => b.asset && !cast.some((c) => c.id === b.id)).map((b) => [b.asset!.id, b.id]));
  const shortlists = pools.map((scored, i) => {
    for (const s of scored) {
      const other = taking.get(s.r.id);
      if (!other) continue;
      s.score -= 0.3;
      s.why.push(`also a pick for ${other}`);
    }
    scored.sort((a, b) => b.score - a.score);
    const titles = new Set<string>();
    const list = scored.filter((s) => {
      // "Sus (bubble sticker)" and "Sus (classic sticker)" are one idea; offer it once.
      // A picture of the dog and a sticker of its words are two.
      const name = tokens(s.r.title.replace(/\([^)]*\)/g, ' ')).sort().join(' ') || tokens(s.r.title).sort().join(' ') || s.r.id;
      const key = `${name}|${s.r.kind === 'image'}`;
      return titles.has(key) ? false : (titles.add(key), true);
    }).slice(0, per);
    if (list[0]) taking.set(list[0].r.id, cast[i]!.id);
    return list;
  });

  // Recipes name a meme, not a video. Look the video up now, while a wrong one is still cheap.
  const resolved = new Map<string, Candidate['resolved']>();
  const recipes = [...new Map(shortlists.flat().filter((s) => s.r.recipe && s.r.source === 'index').map((s) => [s.r.id, s.r])).values()];
  await mapLimit(recipes, 4, async (r) => {
    try {
      const v = await resolveRecipe(r.id, r.recipe!, { title: r.title, quote: r.quote, tags: r.tags, kind: r.kind });
      resolved.set(r.id, { url: v.url, title: v.title, weak: v.via !== 'confirmed' && v.via !== 'pinned' && !!v.title && weakTitle(r, v.title) });
    } catch (e) {
      errors.add(`${r.id}: ${(e as Error).message.slice(0, 160)}`);
    }
  });

  cast.forEach((beat, i) => {
    if (!kept.has(beat)) beat.candidates = shortlists[i]!
      .map((s) => {
        const v = resolved.get(s.r.id) ?? (s.r.recipe?.url ? { url: s.r.recipe.url, title: s.r.title, weak: false } : undefined);
        const why = [...s.why, ...(v?.weak ? [`finds "${v.title?.slice(0, 70)}", which may be the wrong video`] : [])];
        return { s, v, why, score: s.score - (v?.weak ? 0.15 : 0) - (s.r.source === 'index' && s.r.recipe && !v ? 0.3 : 0) };
      })
      .sort((a, b) => b.score - a.score)
      .map(({ s, v, why, score }, k) => ({
        key: 'ABCDE'[k]!,
        id: s.r.id,
        title: s.r.title,
        kind: s.r.kind,
        source: s.r.source,
        ...(s.r.quote ? { quote: s.r.quote } : {}),
        ...(s.r.language ? { language: s.r.language } : {}),
        ...(s.r.duration ? { duration: Math.round(s.r.duration * 10) / 10 } : {}),
        score: Math.round(score * 100) / 100,
        why,
        rights: rightsLabel(s.r),
        ...(s.r.attribution ? { attribution: s.r.attribution } : {}),
        ...(v ? { resolved: v } : {}),
      }));
    const at = plan.beats.findIndex((b) => b.id === beat.id);
    if (at >= 0) plan.beats[at] = beat;
    else plan.beats.push(beat);
  });
  savePlan(o.dir, plan);

  const rows = cast.filter((b) => b.candidates.length && !kept.has(b));
  const cells: Cell[][] = await Promise.all(rows.map((b) => Promise.all(b.candidates.map(picture))));
  const image = rows.length ? await sheet(cells, { w: 240, h: 136 }).catch(() => undefined) : undefined;
  return { plan, image, rows: rows.map((b) => b.id), cast, errors: [...errors] };
}

async function picture(c: Candidate): Promise<Cell> {
  const r = await getMeme(c.id);
  if (c.kind === 'sfx') {
    const file = r?.media[0]?.url;
    return file?.startsWith('file:') ? { wave: localPath(file) } : null;
  }
  const video = /(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})/.exec(c.resolved?.url ?? '')?.[1];
  if (video) return { src: `https://i.ytimg.com/vi/${video}/hqdefault.jpg` };
  const local = r?.media.find((m) => m.url.startsWith('file:'));
  if (local) return { src: localPath(local.url), at: r?.duration ? r.duration / 2 : undefined };
  const url = r?.previewUrl ?? r?.media.find((m) => m.format === 'mp4' || m.format === 'gif')?.url;
  return url ? { src: localPath(url) } : null;
}

export function describeCast(o: { plan: MemePlan; cast: Beat[]; rows: string[]; errors: string[]; hasImage: boolean }): string {
  const out: string[] = [];
  // The words around the anchor, not the end of a long line.
  const quote = (b: Beat) => {
    const text = b.anchorText!;
    if (b.afterLine) return text.slice(-50);
    const i = b.onWord ? Math.max(0, text.toLowerCase().indexOf(b.onWord.toLowerCase())) : 0;
    return text.slice(Math.max(0, i - 20), i + 40);
  };
  for (const b of o.cast) {
    const anchor = b.place ? `the ${b.place} of the video` : b.at !== undefined ? `at ${clock(b.at)}` : b.afterLine ? `after line ${b.afterLine}` : `on line ${b.onLine}${b.onWord ? `, on "${b.onWord}"` : ''}`;
    out.push(`${b.id} · ${b.role} · ${anchor}${b.anchorText ? ` ("${quote(b)}")` : ''}`);
    if (b.asset) {
      out.push(`  Moved. Keeps "${b.asset.title}"${b.asset.confirmed ? ', confirmed' : ''}.`);
      continue;
    }
    if (b.role === 'zoom') out.push('  Uses the video itself. Nothing to pick.');
    else if (!b.candidates.length) out.push('  Nothing found. Try other words for the moment, a different role, or drop this beat.');
    for (const c of b.candidates) out.push(`  ${c.key}  ${c.title} · ${c.id}${c.duration ? ` · ${c.duration}s` : ''}${c.language ? ` · ${c.language}` : ''} · ${c.rights} · score ${c.score}${c.why.length ? `\n     ${c.why.join('; ')}` : ''}`);
  }
  const m = momentsOf(o.plan);
  const b = budget(o.plan.video.canvas.duration, o.plan.style);
  out.push('', `The plan now has ${m} meme moment(s); ${o.plan.style} style suits ${b.min === b.max ? b.max : `${b.min} to ${b.max}`} at this length.${m > b.max ? ' Cut the weakest ones.' : ''}${o.plan.beats.some((x) => x.place) ? ' The opening and the ending do not count.' : ''}`);
  if (o.hasImage) out.push(`Image: one row per beat (${o.rows.join(', ')}), candidates left to right in the order of their letters. Sounds from packs show a waveform; grey means no picture.`);
  for (const e of o.errors) out.push(`Note: ${e}`);
  return out.join('\n');
}
