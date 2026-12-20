/** Emit JSON Schemas for pack.json, registry.json and blocklist.json from the zod definitions. */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { BlocklistSchema, PackSchema, RegistrySchema } from '../src/pack/schema.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const emit = (schema: z.ZodType, file: string, title: string) => {
  const js = { ...z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }), title };
  writeFileSync(join(ROOT, file), JSON.stringify(js, null, 2) + '\n');
  console.error(`wrote ${file}`);
};
emit(PackSchema, 'schema/pack.schema.json', 'grep-meme media pack (pack.json)');
emit(RegistrySchema, 'registry/registry.schema.json', 'grep-meme pack registry');
emit(BlocklistSchema, 'registry/blocklist.schema.json', 'grep-meme takedown blocklist');
