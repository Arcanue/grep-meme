import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync } from 'node:fs';

export const VERSION = '0.1.1';
export const USER_AGENT = `grep-meme-packs/${VERSION} (+https://github.com/arcanue/grep-meme)`;

/** Canonical remote registry + blocklist (raw GitHub). Mirrors can be added with GREP_MEME_PACKS_REGISTRY. */
export const DEFAULT_REGISTRY_URL = 'https://raw.githubusercontent.com/arcanue/grep-meme/main/packs/registry/registry.json';
export const DEFAULT_BLOCKLIST_URL = 'https://raw.githubusercontent.com/arcanue/grep-meme/main/packs/registry/blocklist.json';

/**
 * Read an env var, ignoring values that are empty or still contain an unexpanded `${VAR}`
 * placeholder (Claude Code passes `${VAR}` through literally when the var is unset).
 */
export function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  if (!v || /\$\{[^}]*\}/.test(v)) return undefined;
  return v;
}

function flag(name: string, def: boolean): boolean {
  const v = env(name);
  if (v === undefined) return def;
  return !/^(0|false|no|off)$/i.test(v);
}

const list = (v: string | undefined) => (v ?? '').split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);

/** Package root (works from src/*.ts in dev and dist/cli.js when built). */
export const PKG_ROOT = (() => {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'registry'))) return dir;
    dir = dirname(dir);
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
})();

/** Shared with the `grep-meme` (hybrid) plugin so models and caches are reused. */
export const HOME = resolve(env('GREP_MEME_HOME') ?? join(homedir(), '.grep-meme'));

export const paths = {
  home: HOME,
  /** Installed packs: <library>/<pack-name>/{pack.json, media/, thumbs/, .install.json} */
  library: resolve(env('GREP_MEME_PACKS_DIR') ?? join(HOME, 'packs')),
  cache: join(HOME, 'cache', 'packs'),
  models: join(HOME, 'models'),
  bundledRegistry: join(PKG_ROOT, 'registry', 'registry.json'),
  bundledBlocklist: join(PKG_ROOT, 'registry', 'blocklist.json'),
};

export function ensureDir(p: string): string {
  mkdirSync(p, { recursive: true });
  return p;
}

/** Rights levels a pack/item can declare, from least to most cleared. */
export const RIGHTS = ['unverified', 'creator-contributed', 'open-license', 'original', 'public-domain'] as const;
export type Rights = (typeof RIGHTS)[number];

/** A positive number from an env var, or the default (a value like "8s" used to give NaN). */
function positive(v: string | undefined, def: number): number {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) && n > 0 ? n : def;
}

export const settings = {
  /**
   * Registries to read, in priority order. Each is a URL or local path to a registry.json.
   * Default: the remote canonical registry, then the copy bundled with this package (offline fallback).
   */
  registries: list(env('GREP_MEME_PACKS_REGISTRY')).length ? list(env('GREP_MEME_PACKS_REGISTRY')) : [DEFAULT_REGISTRY_URL],
  blocklists: list(env('GREP_MEME_PACKS_BLOCKLIST')).length ? list(env('GREP_MEME_PACKS_BLOCKLIST')) : [DEFAULT_BLOCKLIST_URL],
  /** Extra mirror base URLs tried for every pack (`{base}/{pack}/{version}/{path}`). */
  mirrors: list(env('GREP_MEME_PACKS_MIRRORS')),
  /** Never touch the network (registry/blocklist from bundle/cache, installs from local dirs only). */
  offline: flag('GREP_MEME_PACKS_OFFLINE', false),
  semantic: flag('GREP_MEME_SEMANTIC', true),
  warm: flag('GREP_MEME_WARM', true),
  safe: flag('GREP_MEME_SAFE', true),
  /**
   * Hide items whose rights are below this level. Default "unverified" = show everything (each
   * result still carries its rights/license so the agent can tell the user). Set to e.g.
   * "creator-contributed" for commercial work.
   */
  minRights: ((): Rights => {
    const v = env('GREP_MEME_PACKS_MIN_RIGHTS') as Rights | undefined;
    return v && (RIGHTS as readonly string[]).includes(v) ? v : 'unverified';
  })(),
  embeddingModel: env('GREP_MEME_EMBED_MODEL') ?? 'Xenova/all-MiniLM-L6-v2',
  ffmpeg: env('GREP_MEME_FFMPEG'),
  hfEndpoint: (env('HF_ENDPOINT') ?? 'https://huggingface.co').replace(/\/+$/, ''),
  hfToken: env('HF_TOKEN') ?? env('GREP_MEME_HF_TOKEN'),
  timeoutMs: positive(env('GREP_MEME_TIMEOUT_MS'), 15_000),
  /** How long cached registry/blocklist copies stay fresh (ms); 0 asks every time. */
  registryTtlMs: Number(env('GREP_MEME_PACKS_REGISTRY_TTL_MS')) === 0 && env('GREP_MEME_PACKS_REGISTRY_TTL_MS') ? 0 : positive(env('GREP_MEME_PACKS_REGISTRY_TTL_MS'), 6 * 3600_000),
};

export function rightsRank(r: Rights | undefined): number {
  return RIGHTS.indexOf(r ?? 'unverified');
}
