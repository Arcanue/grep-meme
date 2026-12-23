import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Retrieval-quality eval for the curated index. Semantic part downloads a ~34 MB model once
// (cached in GREP_MEME_TEST_HOME or a temp dir); set GREP_MEME_SEMANTIC=0 to run keyword-only.
process.env.GREP_MEME_HOME = process.env.GREP_MEME_TEST_HOME ?? mkdtempSync(join(tmpdir(), 'grep-meme-eval-'));
process.env.GREP_MEME_QUIET = '1';

const { getLocalSearch } = await import('../src/search/local.ts');
const { settings } = await import('../src/config.ts');

/** "Vibe" queries an editor/agent would type → acceptable index ids. */
export const EVAL: [string, string[]][] = [
  ['something is fishy', ['cid-kuch-toh-gadbad-hai']],
  ['awkward silence after a bad joke', ['crickets', 'ba-dum-tss']],
  ['leaving the conversation', ['ight-imma-head-out']],
  ['the same bug again', ['ah-shit-here-we-go-again']],
  ['scam too good to be true', ['hera-pheri-25-din-mein-paisa-double']],
  ['who did this', ['rasode-mein-kaun-tha']],
  ['calm down', ['welcome-control-uday-control']],
  ['i refuse to give up', ['pushpa-jhukega-nahi', 'wanted-commitment']],
  ['epic fail ending', ['directed-by-robert-b-weide', 'coffin-dance', 'mission-failed']],
  ['time skip', ['spongebob-few-moments-later']],
  ['dramatic reveal', ['dun-dun-dun', 'dramatic-chipmunk', 'indian-serial-dramatic-zoom']],
  ['hypocrisy', ['shark-tank-doglapan']],
  ['sad backstory', ['naruto-sadness-and-sorrow', 'sad-violin']],
  ['hero arrives to save the day', ['shaktimaan-theme', 'john-cena-intro']],
  ["let's get to work", ['jesse-we-need-to-cook']],
  ['celebrate a win', ['crab-rave', 'leonardo-dicaprio-cheers', 'airhorn', 'tunak-tunak-tun']],
  ['confused', ['huh-cat', 'confused-travolta', 'aayein-confused-sfx', 'kehna-kya-chahte-ho']],
  ['revenge', ['gangs-of-wasseypur-keh-ke-lenge', 'gangs-of-wasseypur-sabka-badla-lega-faizal']],
  ['shocked face', ['jethalal-shocked-reaction', 'steve-harvey-shocked', 'are-baap-re-sfx']],
  ['wait for it', ['ruko-zara-sabar-karo']],
  // still pictures
  ['pretending everything is fine during an outage', ['this-is-fine', 'hide-the-pain-harold', 'wojak-hiding-tears-behind-a-mask']],
  ['coding without a clue', ['dog-at-the-computer-i-have-no-idea-what-im-doing', 'chemistry-dog-i-dont-know-what-im-doing']],
  ['astonished by the obvious result', ['surprised-pikachu']],
  ['build takes forever', ['mr-bean-waiting', 'waiting-skeleton']],
  ['number goes up for no reason', ['stonks']],
  ['excited fans of a new framework', ['two-soyjaks-pointing', 'distracted-boyfriend']],
  ['burned out developer at night', ['doomer-wojak', 'withered-wojak']],
  ['complaining about cloud computing', ['old-man-yells-at-cloud']],
  // direct quotes / names (keyword strength)
  ['kuch toh gadbad', ['cid-kuch-toh-gadbad-hai']],
  ['utha le re baba', ['hera-pheri-utha-le-re-baba']],
  ['vine boom', ['vine-boom']],
  ['pushpa', ['pushpa-jhukega-nahi', 'pushpa-flower-nahi-fire-hai']],
];

async function evaluate(mode: 'hybrid' | 'keyword' | 'semantic') {
  const s = getLocalSearch();
  let mrr = 0;
  let hit3 = 0;
  const misses: string[] = [];
  for (const [q, want] of EVAL) {
    const ranked = await s.rank(q, mode);
    const r = ranked.findIndex((x) => want.includes(x.id));
    if (r >= 0) mrr += 1 / (r + 1);
    if (r >= 0 && r < 3) hit3++;
    else misses.push(`${q} → got ${ranked.slice(0, 3).map((x) => x.id).join(', ')}`);
  }
  return { mrr: mrr / EVAL.length, hit3, misses };
}

test('hybrid search retrieves the right meme for vibe queries', { skip: !settings.semantic && 'semantic disabled', timeout: 600_000 }, async () => {
  const r = await evaluate('hybrid');
  console.log(`hybrid: MRR ${r.mrr.toFixed(3)}, hit@3 ${r.hit3}/${EVAL.length}`, r.misses);
  assert.ok(r.mrr >= 0.85, `MRR ${r.mrr}`);
  assert.ok(r.hit3 >= EVAL.length - 2, `hit@3 ${r.hit3}`);
});

test('live results that share a word do not push the right meme out of the list', { skip: !settings.semantic && 'semantic disabled', timeout: 600_000 }, async () => {
  const { mergeResults } = await import('../src/engine.ts');
  const missing: string[] = [];
  for (const [q, want] of EVAL) {
    const word = q.split(' ').at(-1)!;
    const live = ['youtube', 'myinstants'].map((source) => Array.from({ length: 8 }, (_, i) => ({ id: `${source}:${i}`, source, kind: 'clip', title: `${word} compilation ${i}`, tags: [], media: [] }) as never));
    const shown = mergeResults(await getLocalSearch().search({ query: q, limit: 12 } as never, 'hybrid'), live, 12, q).map((r) => r.id.replace('index:', ''));
    if (!shown.some((id) => want.includes(id))) missing.push(q);
  }
  assert.ok(missing.length <= 1, missing.join(', '));
});

test('the index is not sure of anything in a script its model cannot read', { skip: !settings.semantic && 'semantic disabled', timeout: 600_000 }, async () => {
  for (const q of ['고양이 밈', 'кот танцует', '猫 跳舞', 'قطة ترقص']) assert.deepEqual((await getLocalSearch().rank(q)).filter((r) => r.confident), [], q);
});

test('keyword search nails direct quotes', async () => {
  const s = getLocalSearch();
  for (const [q, want] of EVAL.slice(-4)) {
    const top = (await s.rank(q, 'keyword'))[0]?.id;
    assert.ok(top && want.includes(top), `${q} → ${top}`);
  }
});
