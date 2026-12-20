/**
 * Animated emoji sticker pack from Google's Noto Animated Emoji (fonts.gstatic.com, no sign-up).
 * Each emoji → 256px VP9-alpha WebM sticker + PNG still.
 *
 * Licensing: Google publishes these for reuse (stated as CC BY 4.0 on the Noto animated emoji
 * page), but we could not confirm the statement from a fetched source, so items are marked
 * rights: unverified and the pack is for local use until confirmed.
 *
 *   node scripts/import/noto-emoji.ts [--limit N] [--no-install]
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { finish } from './fsd50k.ts';
import { download, exists, ff, getJson, log, mapLimit, packDir, writePackSources } from './lib.ts';

interface Icon { name: string; codepoint: string; categories: string[]; tags: string[]; popularity: number }

const { values: o } = parseArgs({ options: { limit: { type: 'string' }, 'no-install': { type: 'boolean' } }, strict: false });

const EMO: [RegExp, string[]][] = [
  [/joy|rofl|laugh|grin|lol/, ['funny', 'happy']],
  [/smile|happy|beam|blush|relieved|star-struck/, ['happy']],
  [/cry|sob|sad|disappoint|pensive|frown|broken/, ['sad']],
  [/angry|rage|steam|cursing|pout|mad/, ['angry']],
  [/scream|fear|shock|exploding|mind-blown|astonished|flushed|gasp|open-mouth|hushed/, ['shocked']],
  [/skull|dead|x-eyes|dizzy|melting/, ['dead', 'funny']],
  [/think|monocle|raised-eyebrow|suspicious|side-eye|zipper/, ['suspicious', 'thinking']],
  [/heart|love|kiss|smitten|hug/, ['love']],
  [/party|tada|confetti|celebrat|fire|100|clap|muscle|raised-hands/, ['celebration', 'hype']],
  [/cool|sunglasses|smirk|wink/, ['confident']],
  [/sweat|grimac|awkward|upside|neutral|expressionless|no-mouth|dotted/, ['awkward']],
  [/sleep|yawn|tired|weary|zzz/, ['bored', 'tired']],
  [/vomit|nausea|sick|sneez|mask|thermometer/, ['gross']],
  [/money|dollar|rich/, ['money']],
];

const human = (t: string) => t.replace(/^:|:$/g, '').replace(/-/g, ' ');

async function main(): Promise<void> {
  const api = await getJson<{ icons: Icon[] }>('https://googlefonts.github.io/noto-emoji-animation/data/api.json');
  const icons = o.limit ? api.icons.slice(0, Number(o.limit)) : api.icons;
  const dir = packDir('noto-animated-emoji');
  mkdirSync(join(dir, 'media', 'stickers'), { recursive: true });
  log(`noto-animated-emoji: ${icons.length} emoji → ${dir}`);
  const items: Record<string, Record<string, unknown>> = {};
  let done = 0;
  const ranked = [...api.icons].sort((a, b) => b.popularity - a.popularity).map((i) => i.codepoint);
  await mapLimit(icons, 8, async (ic) => {
    const rank = ranked.indexOf(ic.codepoint);
    const name = human(ic.tags[0] ?? ic.name);
    const id = `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${ic.codepoint.replace(/_/g, '-')}`.replace(/^-+/, '');
    const webm = join(dir, 'media', 'stickers', `${id}.webm`);
    const png = join(dir, 'media', 'stickers', `${id}.png`);
    if (!exists(webm) || !exists(png)) {
      const gif = join(dir, '.tmp', `${ic.codepoint}.gif`);
      try {
        await download(`https://fonts.gstatic.com/s/e/notoemoji/latest/${ic.codepoint}/512.gif`, gif);
        await ff(['-c:v', 'gif', '-i', gif, '-vf', 'scale=256:256:flags=lanczos', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '34', '-auto-alt-ref', '0', '-an', webm]);
        await ff(['-c:v', 'gif', '-i', gif, '-vf', 'scale=256:256:flags=lanczos', '-frames:v', '1', png]);
      } catch (e) {
        log(`  skip ${ic.codepoint}: ${(e as Error).message.slice(0, 100)}`);
        rmSync(webm, { force: true });
        rmSync(png, { force: true });
        return;
      } finally {
        rmSync(gif, { force: true });
      }
    }
    const char = String.fromCodePoint(...ic.codepoint.split('_').map((h) => parseInt(h, 16)));
    const key = ic.tags.join(' ');
    const emotions = [...new Set(EMO.filter(([re]) => re.test(key)).flatMap(([, e]) => e))];
    items[id] = {
      title: `${char} ${name} (animated emoji)`,
      kind: 'sticker',
      description: `Animated ${name} emoji ${char} as a transparent sticker (looping, 256px VP9-alpha WebM + PNG still). Noto Animated Emoji.`,
      aliases: [char, ...ic.tags.map(human)],
      tags: [...new Set(['emoji', 'animated emoji', ...ic.categories.map((c) => c.toLowerCase()), ...ic.tags.map(human)])],
      emotions: emotions.length ? emotions : undefined,
      ...(rank < 30 ? { featured: rank + 1 } : {}),
      origin: { type: 'creator', creator: 'Google (Noto Emoji)', url: 'https://googlefonts.github.io/noto-emoji-animation/' },
    };
    if (++done % 100 === 0) log(`  ${done}/${icons.length}`);
  });
  rmSync(join(dir, '.tmp'), { recursive: true, force: true });
  for (const v of Object.values(items)) if (v.emotions === undefined) delete v.emotions;
  writePackSources(dir, {
    name: 'noto-animated-emoji',
    version: '1.0.0',
    title: 'Animated emoji stickers (Noto)',
    description: 'Every Noto Animated Emoji (😂 💀 🤯 🔥 🥹 …) as a transparent looping sticker: 256px VP9-alpha WebM plus a PNG still. Good for reaction pop-ins over talking-head and screen-recording edits.',
    license: 'CC-BY-4.0',
    rights: 'unverified',
    attribution: 'Noto Animated Emoji © Google. Licensed for reuse per googlefonts.github.io/noto-emoji-animation (license not independently confirmed by grep-meme — local use until confirmed).',
    homepage: 'https://googlefonts.github.io/noto-emoji-animation/',
  }, items);
  log(`noto-animated-emoji: ${Object.keys(items).length} items written`);
  if (!o['no-install']) await finish(dir);
}

await main();
