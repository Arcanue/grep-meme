#!/usr/bin/env node
/**
 * Release guard: the plugins' .mcp.json launch `npx -y <pkg>@<version>`, so a marketplace commit that
 * points at a version not yet on npm breaks every install ("MCP server failed to connect"). This
 * happened with 0.1.0. Checks, for each plugin:
 *   - src/config.ts VERSION equals package.json;
 *   - the .mcp.json pin is an exact version, and pin <= plugin.json <= package.json. The pin and the plugin
 *     may be behind: they move to a new version only after it is on npm;
 *   - `npm view <pkg>@<pin>` finds the published version (skip with --offline).
 *
 * Usage: node scripts/check-release.mjs [--offline]
 * Exit code 1 on any failure.
 */
import { execFileSync } from 'node:child_process';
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
  if (newer(plugin.version, pkg.version)) fail(`${dir}: plugin.json ${plugin.version} is newer than package.json ${pkg.version}`);
  if (mcp.mcpServers?.[server]?.command === 'npx') {
    if (!pin || !/^\d+\.\d+\.\d+$/.test(pin)) fail(`${dir}: .mcp.json runs npx but does not name an exact version of ${pkg.name}`);
    else if (newer(pin, plugin.version)) fail(`${dir}: .mcp.json starts ${pkg.name}@${pin}, which is newer than plugin.json ${plugin.version}`);
  }

  const want = pin ?? pkg.version;
  if (offline) {
    console.log(`· ${pkg.name}@${want}: versions consistent (npm check skipped)`);
    continue;
  }
  try {
    const got = execFileSync('npm', ['view', `${pkg.name}@${want}`, 'version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    if (got !== want) fail(`${pkg.name}@${want} is not published on npm (npm view returned "${got || 'nothing'}"). Publish it before merging the marketplace change.`);
    else console.log(`✔ ${pkg.name}@${want} is on npm`);
  } catch (e) {
    fail(`${pkg.name}@${want} is not on npm (${String(e.stderr || e.message).trim().split('\n')[0]}). Publish it before merging the marketplace change.`);
  }
}

if (failed) {
  console.error(`\n${failed} release check(s) failed.`);
  process.exit(1);
}
