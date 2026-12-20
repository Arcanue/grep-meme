/**
 * Build meme sound-effect packs from FSD50K (Freesound clips, per-clip CC licenses), hosted on
 * Hugging Face as individual files — no sign-up. Only CC0 and CC-BY clips are used (NC and
 * Sampling+ are skipped). Each clip: leading silence trimmed, loudness-normalised, ≤10 s, MP3.
 *
 *   node scripts/import/fsd50k.ts [--only pack-name] [--limit N] [--no-install]
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { SRC_ROOT, ccToSpdx, download, exists, ff, firstSentence, log, mapLimit, packDir, probeDuration, slug, writePackSources } from './lib.ts';

const HF = 'https://huggingface.co/datasets/Fhrozen/FSD50k/resolve/main';
const RAW = join(SRC_ROOT, '_raw', 'fsd50k');

/** label → [cap, emotions, extra tags]. Order = assignment priority. */
type Spec = Record<string, [number, string[], string[]?]>;
const PACKS: { name: string; title: string; description: string; labels: Spec }[] = [
  {
    name: 'meme-sfx-reactions',
    title: 'Meme SFX: human reactions',
    description: 'Laughs, giggles, screams, gasps, sighs, crying, burps, farts, coughs, sneezes and other human reaction sounds for comedic timing. From FSD50K (Freesound), CC0 / CC-BY.',
    labels: {
      Laughter: [700, ['funny', 'happy'], ['laugh', 'lol']],
      Giggle: [151, ['funny', 'happy'], ['laugh', 'giggle']],
      Chuckle_and_chortle: [96, ['funny', 'amused'], ['laugh']],
      Screaming: [326, ['scared', 'shocked', 'dramatic'], ['scream']],
      Yell: [183, ['angry', 'shocked'], ['yell']],
      Shout: [300, ['angry', 'hype'], ['shout']],
      Crying_and_sobbing: [115, ['sad'], ['cry', 'sob']],
      Sigh: [114, ['bored', 'disappointed', 'tired'], ['sigh']],
      Gasp: [98, ['shocked', 'surprised'], ['gasp']],
      Burping_and_eructation: [276, ['gross', 'funny'], ['burp']],
      Fart: [450, ['gross', 'funny'], ['fart']],
      Cough: [250, ['awkward'], ['cough']],
      Sneeze: [107, ['funny'], ['sneeze']],
      Whispering: [150, ['suspicious', 'secretive'], ['whisper']],
      Chewing_and_mastication: [150, ['funny'], ['eating', 'chewing']],
      Finger_snapping: [168, ['confident'], ['snap']],
      Speech_synthesizer: [104, ['robotic', 'funny'], ['robot voice', 'tts']],
      Breathing: [120, ['tense', 'tired'], ['breath']],
    },
  },
  {
    name: 'meme-sfx-crowd',
    title: 'Meme SFX: crowds, applause & cheers',
    description: 'Applause, cheering, clapping, crowds and chatter for wins, entrances, mic drops and fake audiences. From FSD50K (Freesound), CC0 / CC-BY.',
    labels: {
      Applause: [437, ['proud', 'celebration'], ['applause', 'clap']],
      Cheering: [275, ['hype', 'celebration'], ['cheer', 'crowd']],
      Clapping: [400, ['proud'], ['clap']],
      Crowd: [386, ['hype'], ['crowd']],
      Chatter: [150, ['neutral'], ['chatter', 'background']],
      Child_speech_and_kid_speaking: [100, ['cute'], ['kids']],
    },
  },
  {
    name: 'meme-sfx-impacts',
    title: 'Meme SFX: booms, hits & whooshes',
    description: 'Booms, explosions, slams, thuds, crashes, shattering glass, knocks, gunshots and whooshes for punchlines, cuts and transitions. From FSD50K (Freesound), CC0 / CC-BY.',
    labels: {
      Boom: [154, ['dramatic'], ['boom', 'impact']],
      Explosion: [450, ['dramatic', 'shocked'], ['explosion', 'boom']],
      Slam: [400, ['angry', 'dramatic'], ['slam', 'impact']],
      Thump_and_thud: [400, ['funny'], ['thud', 'impact', 'fall']],
      Crash_cymbal: [200, ['dramatic'], ['crash', 'cymbal']],
      Shatter: [400, ['shocked'], ['glass break', 'shatter']],
      Crack: [152, ['tense'], ['crack']],
      Knock: [300, ['suspense'], ['knock', 'door']],
      Gunshot_and_gunfire: [200, ['dramatic'], ['gunshot']],
      Whoosh_and_swoosh_and_swish: [347, ['energetic'], ['whoosh', 'transition', 'swoosh']],
      Crushing: [120, ['dramatic'], ['crush']],
      Fireworks: [150, ['celebration'], ['fireworks']],
      Thunder: [120, ['dramatic', 'scary'], ['thunder']],
      Splash_and_splatter: [150, ['funny'], ['splash']],
    },
  },
  {
    name: 'meme-sfx-cartoon',
    title: 'Meme SFX: cartoon, music stings & desi percussion',
    description: 'Squeaks, gongs, cowbells, bike bells, horns, rattles, glockenspiel, xylophone, chimes, harmonica, trumpet, tabla and snare hits for cartoon comedy and musical stings. From FSD50K (Freesound), CC0 / CC-BY.',
    labels: {
      Squeak: [400, ['goofy'], ['squeak', 'cartoon']],
      Gong: [254, ['dramatic'], ['gong']],
      Cowbell: [212, ['funny'], ['cowbell']],
      Bicycle_bell: [119, ['playful'], ['bell', 'ding']],
      'Vehicle_horn_and_car_horn_and_honking': [160, ['annoyed', 'funny'], ['horn', 'honk']],
      'Rattle_(instrument)': [200, ['playful'], ['rattle']],
      Glockenspiel: [142, ['playful', 'happy'], ['glockenspiel', 'sting']],
      Marimba_and_xylophone: [191, ['playful'], ['xylophone', 'sting']],
      Chime: [190, ['magical'], ['chime', 'sparkle']],
      Harmonica: [150, ['sad', 'funny'], ['harmonica']],
      Trumpet: [200, ['triumphant', 'funny'], ['trumpet', 'brass']],
      Tabla: [48, ['desi', 'hype'], ['tabla', 'desi', 'indian', 'percussion']],
      Snare_drum: [150, ['dramatic'], ['snare', 'drum roll']],
      Tambourine: [120, ['happy'], ['tambourine']],
      'Scratching_(performance_technique)': [200, ['dramatic'], ['record scratch', 'scratch']],
    },
  },
  {
    name: 'meme-sfx-alerts',
    title: 'Meme SFX: alarms, bells, phones & UI',
    description: 'Alarms, doorbells, ringtones, phones, sirens, buzzers, bells, camera shutters, coins, typing and ticking clocks for notifications, deadlines and chaos. From FSD50K (Freesound), CC0 / CC-BY.',
    labels: {
      Alarm: [300, ['panic', 'urgent'], ['alarm']],
      Doorbell: [123, ['surprised'], ['doorbell']],
      Ringtone: [147, ['notification'], ['ringtone', 'phone']],
      Telephone: [150, ['notification'], ['phone']],
      Siren: [116, ['panic'], ['siren', 'police']],
      Buzz: [131, ['wrong', 'annoyed'], ['buzz', 'buzzer']],
      Bell: [150, ['notification'], ['bell', 'ding']],
      Camera: [200, ['caught'], ['camera', 'shutter']],
      'Coin_(dropping)': [300, ['money', 'greedy'], ['coin', 'money', 'cha-ching']],
      Typing: [100, ['busy'], ['typing', 'keyboard']],
      'Tick-tock': [130, ['impatient', 'suspense'], ['tick tock', 'clock', 'waiting']],
      Toilet_flush: [100, ['funny', 'fail'], ['toilet flush', 'flush']],
    },
  },
  {
    name: 'meme-sfx-animals',
    title: 'Meme SFX: animal sounds',
    description: 'Dogs, cats, roosters, crows, frogs, crickets, growls, gulls and farm animals for reaction gags. From FSD50K (Freesound), CC0 / CC-BY.',
    labels: {
      Bark: [246, ['funny'], ['dog', 'bark']],
      Dog: [200, ['funny'], ['dog']],
      Meow: [201, ['cute'], ['cat', 'meow']],
      Cat: [120, ['cute'], ['cat']],
      Purr: [98, ['cute', 'calm'], ['cat', 'purr']],
      Chicken_and_rooster: [110, ['funny'], ['rooster', 'chicken']],
      Crow: [94, ['ominous'], ['crow']],
      Frog: [82, ['funny'], ['frog']],
      Cricket: [223, ['awkward'], ['crickets', 'awkward silence']],
      Growling: [105, ['angry'], ['growl']],
      Gull_and_seagull: [85, ['funny'], ['seagull']],
      Livestock_and_farm_animals_and_working_animals: [150, ['funny'], ['farm animals']],
    },
  },
];

interface Meta {
  title: string;
  description: string;
  tags: string[];
  license: string;
  uploader: string;
}

const { values: o } = parseArgs({ options: { only: { type: 'string' }, limit: { type: 'string' }, 'no-install': { type: 'boolean' }, concurrency: { type: 'string' } }, strict: false });
const CONC = Number(o.concurrency ?? 8);

function loadIndex(): { id: string; split: 'dev' | 'eval'; labels: string[]; meta: Meta }[] {
  const out: { id: string; split: 'dev' | 'eval'; labels: string[]; meta: Meta }[] = [];
  for (const split of ['dev', 'eval'] as const) {
    const meta = JSON.parse(readFileSync(join(RAW, `${split}_clips_info_FSD50K.json`), 'utf8')) as Record<string, Meta>;
    const csv = readFileSync(join(RAW, `${split}.csv`), 'utf8').split('\n').slice(1);
    for (const line of csv) {
      const m = /^(\d+),"([^"]*)"/.exec(line);
      if (!m) continue;
      const md = meta[m[1]!];
      if (!md || !ccToSpdx(md.license) || /-NC|SAMPLING/i.test(ccToSpdx(md.license)!) || /sampling/i.test(md.license)) continue;
      out.push({ id: m[1]!, split, labels: m[2]!.split(','), meta: md });
    }
  }
  return out;
}

const human = (l: string) => l.replace(/_\(.*?\)/g, '').replace(/_and_/g, ' / ').replace(/_/g, ' ').toLowerCase();

async function main(): Promise<void> {
  const all = loadIndex();
  log(`FSD50K: ${all.length} CC0/CC-BY clips`);
  const used = new Set<string>();
  for (const pack of PACKS) {
    // Select: for each label in priority order, clips whose labels include it, up to the cap.
    const chosen: { clip: (typeof all)[number]; label: string }[] = [];
    for (const [label, [cap]] of Object.entries(pack.labels)) {
      if (!cap) continue;
      let n = 0;
      for (const c of all) {
        if (n >= cap) break;
        if (used.has(c.id) || !c.labels.includes(label)) continue;
        used.add(c.id);
        chosen.push({ clip: c, label });
        n++;
      }
    }
    if (o.only && o.only !== pack.name) continue; // after selection, so --only picks the same clips as a full run
    const sel = o.limit ? chosen.slice(0, Number(o.limit)) : chosen;
    const dir = packDir(pack.name);
    log(`${pack.name}: ${sel.length} clips → ${dir}`);
    mkdirSync(join(dir, 'media', 'sfx'), { recursive: true });
    const items: Record<string, Record<string, unknown>> = {};
    let done = 0;
    let skipped = 0;
    await mapLimit(sel, CONC, async ({ clip, label }) => {
      const title0 = clip.meta.title.replace(/\.(wav|mp3|aiff?|flac|ogg|m4a)$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
      const id = `${slug(title0, 50)}-${clip.id}`;
      const out = join(dir, 'media', 'sfx', `${id}.mp3`);
      if (!exists(out)) {
        const wav = join(dir, '.tmp', `${clip.id}.wav`);
        try {
          await download(`${HF}/clips/${clip.split}/${clip.id}.wav`, wav);
          const d = await probeDuration(wav);
          if (!d || d < 0.15 || d > 30) {
            skipped++;
            return;
          }
          const keep = Math.min(d, 10);
          const af = ['silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.03', 'loudnorm=I=-16:TP=-1.5:LRA=11', ...(d > 10 ? [`afade=t=out:st=${(keep - 0.4).toFixed(2)}:d=0.4`] : [])].join(',');
          await ff(['-i', wav, '-t', String(keep), '-af', af, '-ar', '44100', '-c:a', 'libmp3lame', '-q:a', '4', out]);
        } catch (e) {
          skipped++;
          log(`  skip ${clip.id}: ${(e as Error).message.slice(0, 120)}`);
          return;
        } finally {
          rmSync(wav, { force: true });
        }
      }
      const od = await probeDuration(out);
      if (!od || od < 0.1) {
        rmSync(out, { force: true });
        skipped++;
        return;
      }
      const [, emotions, extra = []] = pack.labels[label]!;
      const spdx = ccToSpdx(clip.meta.license)!;
      const desc = firstSentence(clip.meta.description || '', 220);
      const labels = clip.labels.filter((l) => !/^(Human_voice|Music|Musical_instrument|Animal|Domestic_sounds|Vehicle|Mechanisms|Tools|Liquid|Water|Wild_animals)$/i.test(l)).slice(0, 4).map(human);
      items[id] = {
        title: title0.length > 2 ? title0.slice(0, 140) : `${human(label)} ${clip.id}`,
        kind: 'sfx',
        description: `${human(label)[0]!.toUpperCase()}${human(label).slice(1)} sound effect${labels.length > 1 ? ` (${labels.join(', ')})` : ''}.${desc && desc.length > 15 ? ' ' + desc : ''}`.slice(0, 780),
        tags: [...new Set([...extra, human(label), ...clip.meta.tags.map((t) => t.toLowerCase())].map((t) => t.slice(0, 40).trim()))].slice(0, 20),
        emotions,
        license: spdx,
        rights: 'open-license',
        attribution: `"${title0.slice(0, 100)}" by ${clip.meta.uploader} (freesound.org/s/${clip.id}) — ${spdx}`,
        origin: { type: 'creator', creator: clip.meta.uploader, url: `https://freesound.org/s/${clip.id}/` },
      };
      if (++done % 200 === 0) log(`  ${pack.name}: ${done}/${sel.length}`);
    });
    rmSync(join(dir, '.tmp'), { recursive: true, force: true });
    writePackSources(dir, {
      name: pack.name,
      version: '1.0.0',
      title: pack.title,
      description: pack.description,
      license: 'LicenseRef-CC0-or-CC-BY-per-item',
      rights: 'open-license',
      attribution: 'Sounds from FSD50K (Fonseca et al., 2021), originally from Freesound.org. Each item lists its author and license (CC0 or CC-BY); credit CC-BY items.',
      homepage: 'https://zenodo.org/records/4060432',
    }, items);
    log(`${pack.name}: ${Object.keys(items).length} items written (${skipped} skipped)`);
    if (!o['no-install']) await finish(dir);
  }
}

export async function finish(dir: string): Promise<void> {
  const { buildPack } = await import('../../src/pack/builder.ts');
  const { installPack } = await import('../../src/pack/library.ts');
  const r = await buildPack({ dir, detectGreen: false, onProgress: () => {} });
  log(`built ${r.pack.name}: ${r.pack.items.length} items${r.warnings.length ? `, ${r.warnings.length} warnings (e.g. ${r.warnings[0]})` : ''}`);
  const i = await installPack(dir, { force: true, onProgress: (m) => log(m) });
  log(`installed ${i.name}@${i.version}: ${i.items} items → ${i.dir}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
