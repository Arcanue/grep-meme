import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('MCP server: tools list + offline index search over stdio', { timeout: 60_000 }, async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, 'src', 'cli.ts'), 'mcp'],
    env: {
      ...(process.env as Record<string, string>),
      GREP_MEME_HOME: mkdtempSync(join(tmpdir(), 'gm-mcp-')),
      GREP_MEME_SEMANTIC: '0',
      GREP_MEME_QUIET: '1',
      KLIPY_API_KEY: '${KLIPY_API_KEY}', // unexpanded placeholder must be treated as "not set"
    },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'grep-meme-test', version: '0.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['add_meme_to_index', 'cast_memes', 'fetch_meme', 'find_moment', 'get_meme', 'list_sources', 'pick_memes', 'place_memes', 'prepare_meme', 'preview_meme', 'read_video', 'search_memes', 'trending_memes']);
    assert.ok(client.getInstructions()?.includes('read_video'));

    const res = await client.callTool({ name: 'search_memes', arguments: { query: 'utha le re baba', sources: ['index'], limit: 3 } });
    const body = JSON.parse((res.content as { text: string }[])[0]!.text);
    assert.equal(body.results[0].id, 'index:hera-pheri-utha-le-re-baba');
    assert.equal(body.results[0].language, 'hi');

    const got = await client.callTool({ name: 'get_meme', arguments: { id: 'index:vine-boom' } });
    const meme = JSON.parse((got.content as { text: string }[])[0]!.text);
    assert.equal(meme.kind, 'sfx');
    assert.ok(meme.recipe.search);

    const src = await client.callTool({ name: 'list_sources', arguments: {} });
    const status = JSON.parse((src.content as { text: string }[])[0]!.text);
    const klipy = status.sources.find((s: { name: string }) => s.name === 'klipy');
    assert.equal(klipy.enabled, false);
    assert.ok(status.index_entries >= 100);

    const bad = await client.callTool({ name: 'get_meme', arguments: { id: 'nope:123' } });
    assert.equal(bad.isError, true);
  } finally {
    await client.close();
  }
});
