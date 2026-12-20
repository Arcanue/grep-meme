/**
 * Original CC0 phrase stickers: Hinglish / Hindi / English meme phrases rendered as animated
 * transparent stickers (VP9-alpha WebM + PNG). Text only, generated from scratch — no third-party art.
 * Phrases are short common expressions (not quotes from any work).
 *
 *   node scripts/import/phrase-stickers.ts [--limit N] [--no-install]
 */
import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { finish } from './fsd50k.ts';
import { exists, ff, log, mapLimit, packDir, slug, writePackSources } from './lib.ts';

const pexec = promisify(execFile);
const { values: o } = parseArgs({ options: { limit: { type: 'string' }, 'no-install': { type: 'boolean' } }, strict: false });

/** [text, language, emotions, meaning/usage] */
type P = [string, 'hi' | 'en', string[], string];
const PHRASES: P[] = [
  // Hinglish (Roman)
  ['Arre bhai bhai bhai', 'hi', ['shocked', 'funny'], 'escalating disbelief at something wild'],
  ['Bhai kya kar raha hai tu?', 'hi', ['confused', 'shocked'], 'what are you even doing, bro'],
  ['Kya baat hai!', 'hi', ['impressed', 'happy'], 'wow, brilliant'],
  ['Wah bhai wah', 'hi', ['impressed', 'sarcastic'], 'bravo (often sarcastic)'],
  ['Moye moye', 'hi', ['sad', 'fail'], 'sad-funny fail moment'],
  ['Scene kya hai?', 'hi', ['curious'], "what's the plan / situation"],
  ['Kuch bhi', 'hi', ['annoyed', 'sarcastic'], 'nonsense, whatever'],
  ['Bas kar bhai', 'hi', ['annoyed'], 'stop it, bro'],
  ['Rulaayega kya?', 'hi', ['emotional', 'funny'], 'are you going to make me cry'],
  ['Mast hai!', 'hi', ['happy'], "it's great"],
  ['Ekdum jhakaas', 'hi', ['happy', 'confident'], 'totally awesome'],
  ['Jugaad lagao', 'hi', ['clever'], 'find a hacky workaround'],
  ['Jugaad successful', 'hi', ['proud', 'clever'], 'the hack worked'],
  ['Chal nikal', 'hi', ['annoyed', 'dismissive'], 'get lost'],
  ['Tension mat le', 'hi', ['calm'], "don't stress"],
  ['Sab theek hai', 'hi', ['coping'], 'everything is fine'],
  ['Kya scene hai bhai', 'hi', ['curious'], "what's going on, bro"],
  ['Paisa hi paisa', 'hi', ['money', 'happy'], 'money everywhere'],
  ['Ye kya ho gaya?', 'hi', ['shocked'], 'what just happened'],
  ['Kaand ho gaya', 'hi', ['shocked', 'fail'], 'disaster happened'],
  ['Game over', 'en', ['fail'], 'it is over'],
  ['Khatam, tata, bye bye', 'hi', ['fail', 'funny'], "it's finished, goodbye"],
  ['Ho gaya kaam', 'hi', ['proud'], 'job done'],
  ['Pakka?', 'hi', ['suspicious'], 'are you sure?'],
  ['Sach mein?', 'hi', ['surprised'], 'really?'],
  ['Matlab kuch bhi?', 'hi', ['annoyed', 'confused'], 'seriously, anything goes?'],
  ['Bhai sahab!', 'hi', ['shocked'], 'oh my goodness'],
  ['Oye hoye', 'hi', ['flirty', 'happy'], 'ooh la la'],
  ['Kya mast scene hai', 'hi', ['happy'], 'what a great situation'],
  ['Dimag kharab', 'hi', ['angry'], 'losing my mind'],
  ['Dimag ka dahi', 'hi', ['frustrated'], 'my brain is curd (fried)'],
  ['Bhai ne bola karne ka', 'hi', ['confident'], "bro said do it, so we do it"],
  ['Full power', 'hi', ['hype'], 'maximum energy'],
  ['Shaandaar', 'hi', ['impressed'], 'splendid'],
  ['Zabardast', 'hi', ['impressed', 'hype'], 'awesome'],
  ['Kamaal hai', 'hi', ['impressed'], 'amazing'],
  ['Bakwaas', 'hi', ['annoyed'], 'rubbish'],
  ['Chup kar', 'hi', ['annoyed'], 'shut up'],
  ['Thoda adjust kar lo', 'hi', ['calm', 'funny'], 'just adjust a little'],
  ['Chalta hai', 'hi', ['calm', 'coping'], "it's fine, it works"],
  ['Ab kya karein?', 'hi', ['confused'], 'now what do we do'],
  ['Kya hi kar sakte hain', 'hi', ['coping', 'sad'], "what can you even do"],
  ['Bhai mood off hai', 'hi', ['sad'], "bro, I'm in a bad mood"],
  ['Party kab hai?', 'hi', ['celebration'], "when's the party"],
  ['Treat de', 'hi', ['celebration', 'greedy'], 'give a treat'],
  ['Bhai OP', 'hi', ['hype', 'impressed'], 'bro is overpowered'],
  ['Next level', 'en', ['impressed'], 'beyond expectations'],
  ['Bhai pagal hai kya?', 'hi', ['shocked', 'annoyed'], 'bro, are you crazy?'],
  ['Kaun hai ye log?', 'hi', ['confused', 'shocked'], 'who are these people'],
  ['Kahan se aate hain ye log', 'hi', ['shocked', 'funny'], 'where do these people come from'],
  ['Hum toh doob gaye', 'hi', ['fail', 'sad'], "we're sunk"],
  ['Lag gaye', 'hi', ['fail'], "we're doomed"],
  ['Waah kya idea hai', 'hi', ['impressed', 'sarcastic'], 'what an idea'],
  ['Aag laga di', 'hi', ['hype'], 'set it on fire (killed it)'],
  ['Mic drop', 'en', ['confident'], 'said it perfectly'],
  ['Sorry bhai', 'hi', ['apologetic'], 'sorry, bro'],
  ['Bhai please', 'hi', ['pleading'], 'please, bro'],
  ['Haan bhai', 'hi', ['agree'], 'yes bro'],
  ['Nahi bhai', 'hi', ['disagree'], 'no bro'],
  ['Bilkul nahi', 'hi', ['disagree', 'angry'], 'absolutely not'],
  ['Bilkul sahi', 'hi', ['agree'], 'absolutely right'],
  ['Kya logic hai', 'hi', ['confused', 'sarcastic'], 'what logic is this'],
  ['Phir se?', 'hi', ['annoyed', 'tired'], 'again?'],
  ['Monday phir aa gaya', 'hi', ['tired', 'sad'], "Monday's back"],
  ['Office wala dukh', 'hi', ['tired', 'sad'], 'office pain'],
  ['Deadline aa gayi', 'hi', ['panic'], 'deadline is here'],
  ['Code chal gaya!', 'hi', ['proud', 'happy'], 'the code ran'],
  ['Bug kahan se aaya?', 'hi', ['confused', 'frustrated'], 'where did this bug come from'],
  ['Production mein test', 'hi', ['panic', 'funny'], 'testing in production'],
  ['Mere machine pe chal raha tha', 'hi', ['coping', 'funny'], 'it works on my machine'],
  ['Chai break', 'hi', ['calm', 'happy'], 'tea break'],
  ['Chai pe charcha', 'hi', ['calm'], 'discussion over tea'],
  ['Ghar pe sab theek?', 'hi', ['concerned', 'funny'], 'everything okay at home?'],
  ['Mummy ko bataunga', 'hi', ['funny', 'threat'], "I'll tell mom"],
  ['Beta tumse na ho payega', 'hi', ['dismissive', 'funny'], "kid, you can't do it"],
  ['Aaj nahi', 'hi', ['tired'], 'not today'],
  ['Kal se pakka', 'hi', ['coping', 'funny'], 'definitely from tomorrow'],
  ['Bhai kuch toh gadbad hai', 'hi', ['suspicious'], 'something is fishy'],
  ['Gazab', 'hi', ['impressed'], 'incredible'],
  ['Ek number', 'hi', ['impressed', 'happy'], 'top class'],
  ['Bawaal', 'hi', ['hype', 'shocked'], 'chaos / mind-blowing'],
  ['Faltu', 'hi', ['dismissive'], 'useless'],
  ['Paisa vasool', 'hi', ['happy', 'money'], 'worth every penny'],
  ['Dil se', 'hi', ['love'], 'from the heart'],
  ['Pyaar ho gaya', 'hi', ['love'], 'fell in love'],
  ['Dil toot gaya', 'hi', ['sad'], 'heartbroken'],
  ['Ab maza aayega', 'hi', ['hype', 'excited'], "now it'll be fun"],
  ['Picture abhi baaki hai', 'hi', ['confident', 'suspense'], "it's not over yet"],
  ['Kya plan hai?', 'hi', ['curious'], "what's the plan"],
  ['Tu ruk', 'hi', ['angry', 'threat'], 'you wait'],
  ['Ruko zara', 'hi', ['suspense'], 'wait a moment'],
  ['Sabar karo', 'hi', ['calm'], 'be patient'],
  ['Bhai ne kar dikhaya', 'hi', ['proud', 'hype'], 'bro did it'],
  ['Galat baat', 'hi', ['disapprove'], 'not cool'],
  ['Bahut hard', 'hi', ['impressed', 'hype'], 'very cool'],
  ['Hila dala', 'hi', ['shocked', 'hype'], 'shook everything'],
  ['Sharam karo', 'hi', ['disapprove'], 'have some shame'],
  ['Le lo maze', 'hi', ['funny', 'sarcastic'], 'enjoy it (sarcastic)'],
  ['Gaya kaam se', 'hi', ['fail'], "he's done for"],
  ['Abe yaar', 'hi', ['frustrated'], 'oh man'],
  ['Hadd hai', 'hi', ['annoyed'], 'this is the limit'],
  ['Pura system hila diya', 'hi', ['hype', 'shocked'], 'shook the whole system'],
  ['Majak chal raha hai?', 'hi', ['angry', 'confused'], 'is this a joke?'],
  ['Bhai tu mahaan hai', 'hi', ['impressed', 'sarcastic'], "bro, you're great"],
  ['Kya hi bolun', 'hi', ['speechless'], 'what can I say'],
  ['No cap, bhai', 'hi', ['confident'], "for real, bro"],
  // Hindi (Devanagari)
  ['अरे भाई!', 'hi', ['shocked'], 'oh brother!'],
  ['क्या बात है!', 'hi', ['impressed'], 'wow!'],
  ['वाह!', 'hi', ['impressed'], 'wow'],
  ['बस करो', 'hi', ['annoyed'], 'stop it'],
  ['जुगाड़', 'hi', ['clever'], 'hacky workaround'],
  ['खतम', 'hi', ['fail'], 'finished'],
  ['सब ठीक है', 'hi', ['coping'], 'all is fine'],
  ['कमाल है', 'hi', ['impressed'], 'amazing'],
  ['बवाल', 'hi', ['hype'], 'chaos'],
  ['ज़बरदस्त', 'hi', ['impressed', 'hype'], 'awesome'],
  ['क्या?!', 'hi', ['shocked'], 'what?!'],
  ['हैं?', 'hi', ['confused'], 'huh?'],
  ['चलो', 'hi', ['excited'], "let's go"],
  ['शाबाश', 'hi', ['proud'], 'well done'],
  ['धमाका', 'hi', ['hype'], 'blast'],
  ['पैसा', 'hi', ['money'], 'money'],
  ['मज़ा आ गया', 'hi', ['happy'], 'that was fun'],
  ['भाई साहब', 'hi', ['shocked'], 'oh my'],
  ['हे भगवान', 'hi', ['shocked', 'panic'], 'oh god'],
  ['रुको ज़रा', 'hi', ['suspense'], 'wait a sec'],
  // English
  ['Bruh', 'en', ['annoyed', 'funny'], 'disbelief / unimpressed'],
  ['Bruh moment', 'en', ['funny', 'fail'], 'a silly moment'],
  ['Sheesh', 'en', ['impressed', 'hype'], 'wow, impressive'],
  ['No way', 'en', ['shocked'], 'disbelief'],
  ['Wait, what?', 'en', ['confused', 'shocked'], 'confusion'],
  ['Oh no', 'en', ['panic'], 'something bad happening'],
  ['Oh no no no', 'en', ['panic', 'funny'], 'escalating dread'],
  ['Let him cook', 'en', ['hype', 'confident'], 'let them continue'],
  ['He cooked', 'en', ['impressed'], 'they did great'],
  ['Not like this', 'en', ['sad', 'fail'], 'dramatic failure'],
  ['Skill issue', 'en', ['sarcastic', 'funny'], 'your fault'],
  ['W', 'en', ['celebration'], 'win'],
  ['L', 'en', ['fail'], 'loss'],
  ['Big W', 'en', ['celebration', 'hype'], 'big win'],
  ['Massive L', 'en', ['fail', 'funny'], 'big loss'],
  ['GG', 'en', ['celebration'], 'good game'],
  ['Ratio', 'en', ['sarcastic'], 'outnumbered'],
  ['Plot twist', 'en', ['shocked', 'suspense'], 'unexpected turn'],
  ['Meanwhile...', 'en', ['neutral'], 'cut to something else'],
  ['Later that day...', 'en', ['neutral', 'funny'], 'time skip'],
  ['3 hours later', 'en', ['tired', 'funny'], 'time skip'],
  ['To be continued', 'en', ['suspense', 'funny'], 'cliffhanger'],
  ['The end', 'en', ['neutral'], 'ending'],
  ['Nailed it', 'en', ['proud', 'sarcastic'], 'did great (or failed)'],
  ['Mission failed', 'en', ['fail'], 'failure'],
  ['Mission passed', 'en', ['proud'], 'success'],
  ['Respect +', 'en', ['impressed'], 'gaining respect'],
  ['Emotional damage', 'en', ['funny', 'sad'], 'that hurt'],
  ['It works!', 'en', ['proud', 'happy'], 'success'],
  ['Why?', 'en', ['confused', 'frustrated'], 'questioning'],
  ['Who asked?', 'en', ['dismissive', 'sarcastic'], 'nobody asked'],
  ['Calm down', 'en', ['calm'], 'relax'],
  ['Trust me', 'en', ['confident', 'suspicious'], 'believe me'],
  ['Sus', 'en', ['suspicious'], 'suspicious'],
  ['Kinda sus', 'en', ['suspicious', 'funny'], 'somewhat suspicious'],
  ['Wow', 'en', ['impressed', 'surprised'], 'wow'],
  ['OMG', 'en', ['shocked'], 'oh my god'],
  ['LOL', 'en', ['funny'], 'laughing'],
  ['LMAO', 'en', ['funny'], 'laughing hard'],
  ['Cringe', 'en', ['awkward'], 'embarrassing'],
  ['Awkward...', 'en', ['awkward'], 'awkward moment'],
  ['Yikes', 'en', ['awkward', 'shocked'], 'uh oh'],
  ['Oof', 'en', ['fail', 'sad'], 'that hurt'],
  ['Facts', 'en', ['agree'], 'true'],
  ['Same', 'en', ['agree', 'relatable'], 'relatable'],
  ['Mood', 'en', ['relatable'], 'relatable feeling'],
  ['Vibes', 'en', ['happy', 'calm'], 'good feeling'],
  ['Hype!', 'en', ['hype'], 'excitement'],
  ['Let\'s go!', 'en', ['hype', 'celebration'], 'excitement'],
  ['Ez', 'en', ['confident'], 'easy'],
  ['Too easy', 'en', ['confident'], 'easy win'],
  ['I\'m done', 'en', ['tired', 'frustrated'], 'giving up'],
  ['Send help', 'en', ['panic', 'funny'], 'overwhelmed'],
  ['This is fine', 'en', ['coping'], 'pretending all is fine'],
  ['Error 404', 'en', ['confused', 'fail'], 'not found / brain empty'],
  ['Loading...', 'en', ['thinking', 'funny'], 'still thinking'],
  ['Brain.exe stopped', 'en', ['confused', 'funny'], 'brain crashed'],
  ['Ctrl + Z', 'en', ['regret'], 'undo that'],
  ['It\'s a feature', 'en', ['coping', 'funny'], 'bug disguised as feature'],
  ['Ship it', 'en', ['confident', 'hype'], 'release it'],
  ['Works on my machine', 'en', ['coping', 'funny'], 'not my problem'],
  ['Deploy on Friday', 'en', ['panic', 'funny'], 'risky move'],
  ['Merge conflict', 'en', ['frustrated'], 'git pain'],
  ['Refactor time', 'en', ['determined'], 'cleaning code'],
  ['Hello world', 'en', ['happy'], 'first program'],
  ['Subscribe', 'en', ['cta'], 'call to action'],
  ['Like & share', 'en', ['cta'], 'call to action'],
  ['Link in bio', 'en', ['cta'], 'call to action'],
  ['Wait for it...', 'en', ['suspense'], 'build-up'],
  ['Boom!', 'en', ['hype'], 'impact moment'],
  ['Pow!', 'en', ['hype', 'funny'], 'comic impact'],
  ['Bonk', 'en', ['funny'], 'bonk'],
  ['Yeet', 'en', ['hype', 'funny'], 'throw it'],
  ['Stonks', 'en', ['money', 'funny'], 'profit'],
  ['Not stonks', 'en', ['money', 'fail'], 'loss'],
  ['Big brain', 'en', ['clever'], 'smart move'],
  ['Galaxy brain', 'en', ['clever', 'sarcastic'], 'over-smart'],
  ['Main character', 'en', ['confident'], 'protagonist energy'],
  ['NPC', 'en', ['funny'], 'background character'],
  ['Side quest', 'en', ['funny'], 'distraction'],
  ['Level up', 'en', ['proud'], 'improvement'],
  ['Achievement unlocked', 'en', ['proud'], 'success'],
  ['Critical hit', 'en', ['hype'], 'big impact'],
  ['Respawning...', 'en', ['fail', 'funny'], 'trying again'],
  ['You died', 'en', ['fail'], 'game over'],
  ['New record', 'en', ['proud'], 'best ever'],
  ['Speedrun', 'en', ['hype'], 'very fast'],
  ['Any% glitch', 'en', ['funny'], 'shortcut exploit'],
];

const STYLES = [
  { name: 'classic', fill: '#ffffff', stroke: '#000000', bg: '', motion: 'pulse' },
  { name: 'bubble', fill: '#111111', stroke: '', bg: '#ffd23f', motion: 'spin-in' },
  { name: 'shout', fill: '#ff3b30', stroke: '#ffffff', bg: '', motion: 'shake' },
] as const;

const DEVA = "'Kohinoor Devanagari', 'Devanagari Sangam MN', 'Noto Sans Devanagari', sans-serif";
const LATIN = "'Helvetica Neue', Helvetica, Arial, sans-serif";
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function wrap(text: string, max: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > max) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

function svg(text: string, style: (typeof STYLES)[number]): string {
  const W = 512;
  const H = 512;
  const deva = /[ऀ-ॿ]/.test(text);
  const lines = wrap(text, deva ? 10 : 12);
  const longest = Math.max(...lines.map((l) => l.length));
  const size = Math.min(150, Math.floor((W * 0.86) / Math.max(1, longest * (deva ? 0.62 : 0.58))), Math.floor((H * 0.7) / lines.length / 1.15));
  const lh = size * 1.15;
  const y0 = H / 2 - ((lines.length - 1) * lh) / 2;
  const font = deva ? DEVA : LATIN;
  const t = lines
    .map((l, i) => `<text x="${W / 2}" y="${y0 + i * lh}" text-anchor="middle" dominant-baseline="central" font-family="${font}" font-weight="900" font-size="${size}" fill="${style.fill}"${style.stroke ? ` stroke="${style.stroke}" stroke-width="${Math.max(6, size / 9)}" paint-order="stroke" stroke-linejoin="round"` : ''}>${esc(l)}</text>`)
    .join('');
  const boxW = Math.min(W - 16, longest * size * (deva ? 0.62 : 0.6) + size * 0.9);
  const boxH = lines.length * lh + size * 0.6;
  const bubble = style.bg ? `<rect x="${(W - boxW) / 2}" y="${(H - boxH) / 2}" width="${boxW}" height="${boxH}" rx="${size * 0.35}" fill="${style.bg}" stroke="#111" stroke-width="8"/>` : '';
  const rot = style.name === 'bubble' ? -6 : style.name === 'shout' ? 4 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><g transform="rotate(${rot} ${W / 2} ${H / 2})">${bubble}${t}</g></svg>`;
}

async function render(textPng: string, out: string, motion: string, d = 2): Promise<void> {
  const fg =
    motion === 'pulse'
      ? `scale=w='iw*(0.92+0.08*sin(2*PI*1.5*t))':h=-1:eval=frame`
      : motion === 'spin-in'
        ? `rotate=a='-0.35*exp(-t*3)*cos(2*PI*2*t)':c=none:ow=rotw(0.4):oh=roth(0.4),fade=t=in:st=0:d=0.25:alpha=1`
        : 'null';
  const x = motion === 'shake' ? `(W-w)/2+10*sin(2*PI*15*t)` : '(W-w)/2';
  await ff([
    '-f', 'lavfi', '-i', `color=c=black@0.0:s=512x512:d=${d}:r=30,format=yuva420p`,
    '-loop', '1', '-t', String(d), '-framerate', '30', '-i', textPng,
    '-filter_complex', `[1:v]format=rgba,${fg}[t];[0:v][t]overlay=x='${x}':y='(H-h)/2':eval=frame:format=auto,format=yuva420p[v]`,
    '-map', '[v]', '-t', String(d), '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '32', '-auto-alt-ref', '0', '-row-mt', '1', out,
  ]);
}

async function main(): Promise<void> {
  const dir = packDir('desi-phrase-stickers');
  const media = join(dir, 'media', 'stickers');
  const tmp = join(dir, '.tmp');
  mkdirSync(media, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  const jobs = PHRASES.flatMap((p) => STYLES.map((s) => ({ p, s })));
  const sel = o.limit ? jobs.slice(0, Number(o.limit)) : jobs;
  log(`desi-phrase-stickers: ${sel.length} stickers → ${dir}`);
  const items: Record<string, Record<string, unknown>> = {};
  const seen = new Map<string, number>();
  let n = 0;
  await mapLimit(sel, 6, async ({ p: [text, lang, emotions, meaning], s }) => {
    const base = /[ऀ-ॿ]/.test(text) ? `hindi-${slug(meaning, 30)}` : slug(text, 40);
    const k = `${base}-${s.name}`;
    const c = (seen.get(k) ?? 0) + 1;
    seen.set(k, c);
    const id = c > 1 ? `${k}-${c}` : k;
    const webm = join(media, `${id}.webm`);
    const png = join(media, `${id}.png`);
    if (!exists(webm) || !exists(png)) {
      const sv = join(tmp, `${id}.svg`);
      writeFileSync(sv, svg(text, s));
      await pexec('rsvg-convert', ['-o', png, sv]);
      await render(png, webm, s.motion);
    }
    items[id] = {
      title: `${text} (${s.name} sticker)`,
      kind: 'sticker',
      quote: text,
      description: `Animated transparent text sticker "${text}"${lang === 'hi' ? ` (Hindi/Hinglish: ${meaning})` : ` (${meaning})`}. ${s.name === 'classic' ? 'White meme text with black outline, gentle pulse' : s.name === 'bubble' ? 'Yellow speech-bubble card that springs in' : 'Red shouting text with a shake'}; 512px VP9-alpha WebM + PNG.`,
      tags: ['text sticker', 'caption', s.name, ...meaning.split(/[^a-z]+/i).filter((w) => w.length > 3).map((w) => w.toLowerCase()), ...(lang === 'hi' ? ['hinglish', 'hindi', 'desi'] : [])],
      emotions,
      language: lang,
      region: lang === 'hi' ? 'IN' : 'GLOBAL',
    };
    if (++n % 100 === 0) log(`  ${n}/${sel.length}`);
  });
  rmSync(tmp, { recursive: true, force: true });
  writePackSources(dir, {
    name: 'desi-phrase-stickers',
    version: '1.0.0',
    title: 'Desi + English phrase stickers',
    description: 'Animated transparent text stickers for Hinglish, Hindi and English meme phrases ("Arre bhai bhai bhai", "Moye moye", "Jugaad successful", "Bruh", "Let him cook", "Skill issue" …) in three styles: classic outline, speech bubble and shout. Made from scratch for grep-meme.',
    license: 'CC0-1.0',
    rights: 'original',
    attribution: 'Original grep-meme work, CC0 — no attribution required.',
    languages: ['hi', 'en'],
    regions: ['IN', 'GLOBAL'],
  }, items);
  log(`desi-phrase-stickers: ${Object.keys(items).length} items`);
  if (!o['no-install']) await finish(dir);
}

await main();
