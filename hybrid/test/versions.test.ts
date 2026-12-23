// The version is written in several files. These tests fail when they drift apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSION } from '../src/config.ts';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const json = (file: string) => JSON.parse(read(file));
const parts = (version: string) => version.split('.').map(Number);
const newer = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i]! > y[i]!;
};

test('the server reports the version it is published as', () => {
  const { version } = json('package.json');
  assert.equal(VERSION, version, 'src/config.ts and package.json');
  assert.equal(json('package-lock.json').version, version, 'package-lock.json and package.json');
});

test('the plugin and the README start the same server, and it is not newer than this one', () => {
  const pinned = read('.mcp.json').match(/grep-meme@(\d+\.\d+\.\d+)/)?.[1];
  assert.ok(pinned, '.mcp.json names an exact version');
  const documented = [...read('README.md').matchAll(/grep-meme@(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
  assert.ok(documented.length > 0);
  for (const version of documented) assert.equal(version, pinned, 'README.md and .mcp.json');
  // .mcp.json moves to a new version only after it is on npm, so it may be behind but never ahead.
  assert.ok(!newer(pinned, VERSION), `.mcp.json starts ${pinned}, but this is ${VERSION}`);
  const plugin = json('.claude-plugin/plugin.json').version;
  assert.ok(!newer(pinned, plugin), `the plugin is ${plugin}, but it starts ${pinned}`);
  // The plugin may be ahead of the server: new skill text or a new author name needs a new plugin version only.
});
