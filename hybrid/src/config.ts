import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { SOURCES, type SourceName } from './types.ts';

export const VERSION = '0.3.0';
export const USER_AGENT = `grep-meme/${VERSION} (+https://github.com/cyvenus/grep-meme)`;

/**
 * Read an env var, ignoring values that are empty or still contain an unexpanded `${VAR}`
 * placeholder (Claude Code passes `${GIPHY_API_KEY}` through literally when the var is unset).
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

/** Package root (works from src/*.ts in dev and dist/cli.js when built). */
export const PKG_ROOT = (() => {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'index'))) return dir;
    dir = dirname(dir);
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
})();

export const HOME = resolve(env('GREP_MEME_HOME') ?? join(homedir(), '.grep-meme'));

export const paths = {
  home: HOME,
  bundledIndex: join(PKG_ROOT, 'index'),
  userIndex: join(HOME, 'index'),
  cache: join(HOME, 'cache'),
  media: join(HOME, 'cache', 'media'),
  bin: join(HOME, 'bin'),
  models: join(HOME, 'models'),
  resultStore: join(HOME, 'cache', 'results.json'),
  resolved: join(HOME, 'cache', 'resolved.json'),
  state: join(HOME, 'state.json'),
  memory: join(HOME, 'memory.json'),
  /** Media packs installed by the grep-meme-packs plugin; searched here too. */
  packs: resolve(env('GREP_MEME_PACKS_DIR') ?? join(HOME, 'packs')),
};

export function ensureDir(p: string): string {
  mkdirSync(p, { recursive: true });
  return p;
}

/** API keys: GREP_MEME_*_KEY (set by the Claude Code plugin's userConfig prompt) win over plain env vars. */
export const keys = {
  klipy: env('GREP_MEME_KLIPY_KEY') ?? env('KLIPY_API_KEY'),
  giphy: env('GREP_MEME_GIPHY_KEY') ?? env('GIPHY_API_KEY'),
  tenor: env('GREP_MEME_TENOR_KEY') ?? env('TENOR_API_KEY'),
  freesound: env('GREP_MEME_FREESOUND_KEY') ?? env('FREESOUND_API_KEY'),
};

/** A positive number from an env var, or the default (e.g. GREP_MEME_TIMEOUT_MS=8s used to give NaN). */
function positive(v: string | undefined, def: number): number {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) && n > 0 ? n : def;
}

function parseSources(): Set<SourceName> | undefined {
  const v = env('GREP_MEME_SOURCES');
  if (!v) return undefined;
  const set = new Set<SourceName>();
  for (const s of v.split(',').map((x) => x.trim().toLowerCase())) {
    if ((SOURCES as readonly string[]).includes(s)) set.add(s as SourceName);
  }
  return set;
}

export const settings = {
  /** Explicit allow-list of sources (GREP_MEME_SOURCES=index,youtube,klipy). Undefined = all available. */
  sources: parseSources(),
  semantic: flag('GREP_MEME_SEMANTIC', true),
  /** Warm the embedding model in the background when the MCP server starts. */
  warm: flag('GREP_MEME_WARM', true),
  safe: flag('GREP_MEME_SAFE', true),
  embeddingModel: env('GREP_MEME_EMBED_MODEL') ?? 'Xenova/gte-small',
  extraIndexDirs: (env('GREP_MEME_INDEX_DIRS') ?? '').split(/[,:;]/).map((s) => s.trim()).filter(Boolean),
  ytdlp: env('GREP_MEME_YTDLP'),
  ffmpeg: env('GREP_MEME_FFMPEG'),
  /** Region for live sources when a search doesn't name one (ISO 3166 alpha-2). Unset = no particular country. */
  region: env('GREP_MEME_REGION')?.toLowerCase(),
  /** Offline speech recognition, used to read a video that comes without a transcript. */
  asr: flag('GREP_MEME_ASR', true),
  asrModel: env('GREP_MEME_ASR_MODEL') ?? 'onnx-community/whisper-base_timestamped',
  /** Take the background off still pictures on this machine (downloads a model of about 45 MB on first use). */
  cutout: flag('GREP_MEME_CUTOUT', true),
  cutoutModel: env('GREP_MEME_CUTOUT_MODEL') ?? 'onnx-community/ormbg-ONNX',
  cutoutDtype: env('GREP_MEME_CUTOUT_DTYPE') ?? 'uint8',
  timeoutMs: positive(env('GREP_MEME_TIMEOUT_MS'), 8000),
};

interface State {
  customerId: string;
}

/** Small persisted state (stable anonymous customer id that some APIs ask for). */
export function state(): State {
  try {
    return JSON.parse(readFileSync(paths.state, 'utf8')) as State;
  } catch {
    const s: State = { customerId: randomUUID() };
    ensureDir(HOME);
    writeFileSync(paths.state, JSON.stringify(s, null, 2));
    return s;
  }
}
