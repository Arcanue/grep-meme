import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { cli: 'src/cli.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  clean: true,
  splitting: false,
  // Heavy / optional deps stay external and are loaded lazily.
  external: ['@huggingface/transformers', '@huggingface/hub'],
  banner: { js: '#!/usr/bin/env node' },
});
