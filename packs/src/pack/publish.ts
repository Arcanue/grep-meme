import { existsSync, readFileSync } from 'node:fs';
import { link, mkdtemp, rm, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { settings } from '../config.ts';
import { run } from '../media/bin.ts';
import { log } from '../util.ts';
import { archivePack, validatePack } from './builder.ts';
import { ghAssetName } from './hosts.ts';
import { RegistrySchema, type Pack, type PackSource, type Registry, type RegistryPack } from './schema.ts';

export interface PublishOptions {
  dir: string;
  /** Hugging Face dataset repo, e.g. "my-org/grep-meme-starter". */
  hf?: string;
  /** GitHub repo for a release fallback, e.g. "owner/repo". */
  github?: string;
  /** Release tag / HF tag. Default: pack-<name>-v<version> on GitHub, v<version> on HF. */
  tag?: string;
  /** Also upload a .tar.gz of the whole pack (archive source). Default true for GitHub. */
  archive?: boolean;
  /** Registry file to add/update the entry in. */
  registry?: string;
  recommended?: boolean;
  private?: boolean;
  dryRun?: boolean;
  onProgress?: (m: string) => void;
}

export interface PublishResult {
  pack: string;
  version: string;
  sources: PackSource[];
  registry_entry: RegistryPack;
  registry_file?: string;
  dry_run: boolean;
  steps: string[];
}

function packFiles(pack: Pack): string[] {
  const out = ['pack.json'];
  for (const it of pack.items) out.push(...it.files.map((f) => f.path), ...(it.thumb ? [it.thumb.path] : []));
  return out;
}

/** Hugging Face dataset card with license metadata and the takedown pointer. */
export function datasetCard(pack: Pack): string {
  const hfLicense = /^(CC0-1\.0|CC-BY-4\.0|CC-BY-SA-4\.0|MIT|Apache-2\.0|CC-BY-NC-4\.0)$/i.test(pack.license) ? pack.license.toLowerCase() : 'other';
  const kinds = [...new Set(pack.items.map((i) => i.kind))];
  return `---
license: ${hfLicense}
pretty_name: ${JSON.stringify(pack.title)}
tags:
  - memes
  - grep-meme-pack
  - video-editing
${kinds.map((k) => `  - ${k}`).join('\n')}
language:
${(pack.languages.length ? pack.languages : ['en']).map((l) => `  - ${l}`).join('\n')}
---

# ${pack.title}

${pack.description}

- **Pack:** \`${pack.name}\` v${pack.version} — ${pack.items.length} items (${kinds.join(', ')})
- **License:** ${pack.license}${pack.license === 'unknown' ? ' (not stated)' : ''}
- **Rights status:** ${pack.rights}
${pack.attribution ? `- **Attribution:** ${pack.attribution}\n` : ''}
This is a [grep-meme](https://github.com/cyvenus/grep-meme) media pack. Install it with:

\`\`\`
npx grep-meme-packs install ${pack.name}
\`\`\`

Files are listed with SHA-256 hashes in \`pack.json\`; the client verifies every download.

## Takedown

If you hold rights to anything in this pack and want it removed, follow
[TAKEDOWN.md](https://github.com/cyvenus/grep-meme/blob/main/packs/TAKEDOWN.md). Removed items are
added to the client blocklist, so they disappear from every installed copy and mirror.
`;
}

async function hfPublish(pack: Pack, dir: string, repo: string, tag: string, o: PublishOptions, steps: string[]): Promise<PackSource> {
  const src: PackSource = { type: 'hf', repo, revision: tag, path: '' };
  const files = packFiles(pack);
  steps.push(`hf: create dataset ${repo} (if missing), upload ${files.length} files + README.md, tag ${tag}`);
  if (o.dryRun) return src;
  if (!settings.hfToken) throw new Error('Set HF_TOKEN (a write token from https://huggingface.co/settings/tokens) to publish to Hugging Face.');
  let hub: typeof import('@huggingface/hub');
  try {
    hub = await import('@huggingface/hub');
  } catch {
    throw new Error('Publishing to Hugging Face needs the optional dependency @huggingface/hub (npm i @huggingface/hub).');
  }
  const credentials = { accessToken: settings.hfToken };
  const hubUrl = settings.hfEndpoint;
  const repoId = { type: 'dataset' as const, name: repo };
  if (!(await hub.repoExists({ repo: repoId, hubUrl, ...credentials }))) {
    o.onProgress?.(`creating dataset ${repo}`);
    await hub.createRepo({ repo: repoId, hubUrl, ...credentials, ...(o.private ? { visibility: 'private' as const } : {}) });
  }
  o.onProgress?.(`uploading ${files.length} files to ${repo}`);
  await hub.uploadFiles({
    repo: repoId,
    hubUrl,
    ...credentials,
    commitTitle: `${pack.name} v${pack.version}`,
    files: [
      { path: 'README.md', content: new Blob([datasetCard(pack)]) },
      ...files.map((rel) => ({ path: rel, content: pathToFileURL(join(dir, ...rel.split("/"))) })),
    ],
  });
  // Tag the commit so the registry can pin an immutable revision.
  const res = await fetch(`${hubUrl}/api/datasets/${repo}/tag/main`, {
    method: 'POST',
    headers: { authorization: `Bearer ${settings.hfToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ tag, message: `${pack.name} v${pack.version}` }),
  });
  if (!res.ok && res.status !== 409) throw new Error(`HF tag ${tag} failed: HTTP ${res.status} ${await res.text().catch(() => '')}`);
  return src;
}

async function ghPublish(pack: Pack, dir: string, repo: string, tag: string, o: PublishOptions, steps: string[]): Promise<PackSource[]> {
  const files = packFiles(pack);
  const out: PackSource[] = [{ type: 'github-release', repo, tag }];
  steps.push(`github: create release ${repo}#${tag}, upload ${files.length} assets (paths flattened with "__")${o.archive !== false ? ' + .tar.gz' : ''}`);
  if (o.dryRun) {
    if (o.archive !== false) out.push({ type: 'archive', url: `https://github.com/${repo}/releases/download/${tag}/${pack.name}-${pack.version}.tar.gz` });
    return out;
  }
  const stage = await mkdtemp(join(tmpdir(), 'gmp-gh-'));
  try {
    const assets: string[] = [];
    for (const rel of files) {
      const dest = join(stage, ghAssetName(rel));
      await link(join(dir, ...rel.split('/')), dest).catch(() => copyFile(join(dir, ...rel.split('/')), dest));
      assets.push(dest);
    }
    if (o.archive !== false) {
      const a = await archivePack(dir, join(stage, `${pack.name}-${pack.version}.tar.gz`));
      assets.push(a.path);
      out.push({ type: 'archive', url: `https://github.com/${repo}/releases/download/${tag}/${pack.name}-${pack.version}.tar.gz`, sha256: a.sha256, bytes: a.bytes });
    }
    const notes = `grep-meme pack \`${pack.name}\` v${pack.version} (${pack.items.length} items, license ${pack.license}, rights ${pack.rights}).\n\nInstall: \`npx grep-meme-packs install ${pack.name}\``;
    const exists = (await run('gh', ['release', 'view', tag, '--repo', repo], { timeoutMs: 60_000 })).code === 0;
    if (!exists) {
      const c = await run('gh', ['release', 'create', tag, '--repo', repo, '--title', `${pack.title} v${pack.version}`, '--notes', notes], { timeoutMs: 120_000 });
      if (c.code !== 0) throw new Error(`gh release create failed: ${c.stderr.slice(-400)}`);
    }
    // Upload in batches to keep argv short.
    for (let i = 0; i < assets.length; i += 50) {
      o.onProgress?.(`uploading assets ${i + 1}-${Math.min(i + 50, assets.length)}/${assets.length}`);
      const u = await run('gh', ['release', 'upload', tag, '--repo', repo, '--clobber', ...assets.slice(i, i + 50)], { timeoutMs: 60 * 60_000 });
      if (u.code !== 0) throw new Error(`gh release upload failed: ${u.stderr.slice(-400)}`);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return out;
}

/** Build the registry entry for a pack folder + its hosting sources. */
export function registryEntry(pack: Pack, packSha: string, bytes: number, sources: PackSource[], recommended = false): RegistryPack {
  if (isLocalOnly(pack)) throw new Error(`${pack.name} is a local-only pack (third-party media); it can't be listed in a registry.`);
  return {
    name: pack.name,
    version: pack.version,
    title: pack.title,
    description: pack.description,
    license: pack.license,
    rights: pack.rights,
    kinds: [...new Set(pack.items.map((i) => i.kind))].sort(),
    languages: pack.languages,
    regions: pack.regions,
    items: pack.items.length,
    bytes,
    pack_sha256: packSha,
    sources,
    ...(pack.homepage ? { homepage: pack.homepage } : {}),
    nsfw: pack.nsfw,
    recommended,
  };
}

/** Insert or replace an entry in a registry.json file. */
export async function upsertRegistry(file: string, entry: RegistryPack): Promise<void> {
  const reg: Registry = existsSync(file) ? RegistrySchema.parse(JSON.parse(readFileSync(file, 'utf8'))) : { format: 1, packs: [] };
  const i = reg.packs.findIndex((p) => p.name === entry.name);
  if (i >= 0) reg.packs[i] = entry;
  else reg.packs.push(entry);
  reg.packs.sort((a, b) => Number(b.recommended) - Number(a.recommended) || a.name.localeCompare(b.name));
  reg.updated = new Date().toISOString().slice(0, 10);
  await writeFile(file, JSON.stringify({ $schema: './registry.schema.json', ...reg }, null, 2) + '\n');
}

/**
 * Publish a validated pack folder to Hugging Face (primary) and/or GitHub Releases (fallback), then
 * write its registry entry. With dryRun nothing leaves the machine.
 */
/** Packs built from third-party media for personal use (license LicenseRef-third-party-*, or name ending in -local). */
export function isLocalOnly(pack: { name: string; license: string }): boolean {
  return /^LicenseRef-third-party/i.test(pack.license) || /-local$/.test(pack.name);
}

export async function publishPack(o: PublishOptions): Promise<PublishResult> {
  const v = await validatePack(o.dir);
  if (!v.ok || !v.pack || !v.pack_sha256) throw new Error(`Pack is invalid — fix before publishing:\n  ${v.errors.join('\n  ')}`);
  if (!o.hf && !o.github) throw new Error('Choose at least one host: --hf <org/repo> and/or --github <owner/repo>');
  const pack = v.pack;
  if (isLocalOnly(pack)) throw new Error(`${pack.name} is a local-only pack (license ${pack.license}): it holds third-party media that must not be redistributed. Refusing to publish.`);
  if (v.warnings.length) log(`publishing with ${v.warnings.length} warning(s):\n  ${v.warnings.join('\n  ')}`);
  const steps: string[] = [];
  const sources: PackSource[] = [];
  if (o.hf) sources.push(await hfPublish(pack, o.dir, o.hf, o.tag ?? `v${pack.version}`, o, steps));
  if (o.github) sources.push(...(await ghPublish(pack, o.dir, o.github, o.tag ?? `pack-${pack.name}-v${pack.version}`, o, steps)));
  const entry = registryEntry(pack, v.pack_sha256, v.bytes, sources, o.recommended);
  if (o.registry) {
    steps.push(`registry: upsert ${pack.name}@${pack.version} into ${o.registry}`);
    if (!o.dryRun) await upsertRegistry(o.registry, entry);
  }
  return { pack: pack.name, version: pack.version, sources, registry_entry: entry, ...(o.registry ? { registry_file: o.registry } : {}), dry_run: !!o.dryRun, steps };
}
