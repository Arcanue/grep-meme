/**
 * The 100 most-used meme templates from Imgflip's public get_memes endpoint (no sign-up) as a
 * LOCAL-ONLY template pack. Template images belong to their rights holders: rights "unverified",
 * never added to the registry, never published.
 *
 *   node scripts/import/imgflip.ts [--no-install]
 */
import { mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { finish } from './fsd50k.ts';
import { download, exists, getJson, log, mapLimit, packDir, slug, writePackSources } from './lib.ts';

interface Meme { id: string; name: string; url: string; width: number; height: number; box_count: number; captions: number }
const { values: o } = parseArgs({ options: { 'no-install': { type: 'boolean' } }, strict: false });

const res = await getJson<{ success: boolean; data: { memes: Meme[] } }>('https://api.imgflip.com/get_memes');
const memes = res.data.memes;
const dir = packDir('meme-templates-local');
mkdirSync(join(dir, 'media', 'images'), { recursive: true });
const items: Record<string, Record<string, unknown>> = {};
await mapLimit(memes, 6, async (m, i) => {
  const id = slug(m.name, 56);
  const out = join(dir, 'media', 'images', `${id}${extname(new URL(m.url).pathname) || '.jpg'}`);
  try {
    if (!exists(out)) await download(m.url, out);
  } catch (e) {
    log(`skip ${m.name}: ${(e as Error).message}`);
    return;
  }
  items[id] = {
    title: m.name,
    kind: 'image',
    description: `"${m.name}" meme template (${m.box_count} text box${m.box_count === 1 ? '' : 'es'}, ${m.width}×${m.height}). Blank template: add your own captions on top.`,
    tags: ['meme template', 'template', 'blank meme', ...m.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2)],
    ...(i < 40 ? { featured: i + 1 } : {}),
    rights: 'unverified',
    origin: { type: 'viral', name: m.name },
  };
});
writePackSources(dir, {
  name: 'meme-templates-local',
  version: '1.0.0',
  title: 'Popular meme templates (local cache)',
  description: 'The 100 most-captioned blank meme templates (Drake, Distracted Boyfriend, Two Buttons, This Is Fine, Surprised Pikachu …), downloaded locally. Third-party images: personal/fair-use editing only. NOT for redistribution — never publish this pack.',
  license: 'LicenseRef-third-party-unverified',
  rights: 'unverified',
  attribution: 'Template images belong to their respective rights holders; list from imgflip.com.',
  homepage: 'https://imgflip.com/memetemplates',
}, items);
log(`meme-templates-local: ${Object.keys(items).length} items`);
if (!o['no-install']) await finish(dir);
