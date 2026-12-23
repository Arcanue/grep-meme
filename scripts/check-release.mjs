#!/usr/bin/env node
/**
 * Release guard: the plugins' .mcp.json launch `npx -y <pkg>@<version>`, so a marketplace commit that
 * points at a version not yet on npm breaks every install ("MCP server failed to connect"). This
 * happened with 0.1.0. Checks, for each plugin:
 *   - src/config.ts VERSION equals package.json;
 *   - the .mcp.json pin is an exact version, not newer than package.json or plugin.json. It may be behind: it
 *     moves to a new version only after that is on npm. plugin.json may be ahead: new skill text or a new
 *     author name needs a new plugin version only;
 *   - <pkg>@<pin> is on npm (skip with --offline).
 *
 * Usage: node scripts/check-release.mjs [--offline]
 * Exit code 1 on any failure.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const offline = process.argv.includes('--offline');
const PLUGINS = [
  { dir: 'hybrid', server: 'grep-meme' },
  { dir: 'packs', server: 'grep-meme-packs' },
];

const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
};
let failed = 0;
const fail = (msg) => {
  failed++;
  console.error(`✘ ${msg}`);
};

for (const { dir, server } of PLUGINS) {
  const pkg = readJson(`${dir}/package.json`);
  const plugin = readJson(`${dir}/.claude-plugin/plugin.json`);
  const mcp = readJson(`${dir}/.mcp.json`);
  const cfg = readFileSync(join(ROOT, dir, 'src/config.ts'), 'utf8');
  const codeVersion = /export const VERSION = '([^']+)'/.exec(cfg)?.[1];

  const args = mcp.mcpServers?.[server]?.args ?? [];
  const pin = args.map((a) => new RegExp(`^${pkg.name.replace(/[-/]/g, '\\$&')}@(.+)$`).exec(a)?.[1]).find(Boolean);

  if (codeVersion !== pkg.version) fail(`${dir}: src/config.ts VERSION ${codeVersion} ≠ package.json ${pkg.version}`);
  if (mcp.mcpServers?.[server]?.command === 'npx') {
    if (!pin || !/^\d+\.\d+\.\d+$/.test(pin)) fail(`${dir}: .mcp.json runs npx but does not name an exact version of ${pkg.name}`);
    else if (newer(pin, pkg.version)) fail(`${dir}: .mcp.json starts ${pkg.name}@${pin}, which is newer than package.json ${pkg.version}`);
    else if (newer(pin, plugin.version)) fail(`${dir}: .mcp.json starts ${pkg.name}@${pin}, which is newer than plugin.json ${plugin.version}`);
  }

  const want = pin ?? pkg.version;
  if (offline) {
    console.log(`· ${pkg.name}@${want}: versions consistent (npm check skipped)`);
    continue;
  }
  try {
    const { status } = await fetch(`https://registry.npmjs.org/${pkg.name}/${want}`, { signal: AbortSignal.timeout(20_000) });
    if (status === 200) console.log(`✔ ${pkg.name}@${want} is on npm`);
    else if (status === 404) fail(`${pkg.name}@${want} is not on npm. Publish it before merging the marketplace change.`);
    else fail(`npm answered ${status} for ${pkg.name}@${want}: check again`);
  } catch (e) {
    fail(`could not ask npm about ${pkg.name}@${want}: ${e.message}`);
  }
}

if (failed) {
  console.error(`\n${failed} release check(s) failed.`);
  process.exit(1);
}
