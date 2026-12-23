import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { ensureDir, paths, settings } from '../config.ts';
import { download, log } from '../util.ts';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(cmd: string, args: string[], opts: { timeoutMs?: number; input?: Buffer; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}) });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timer: NodeJS.Timeout | undefined;
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`${cmd} timed out after ${opts.timeoutMs}ms`));
      }, opts.timeoutMs);
    }
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
    if (opts.input) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

/** Like run() but returns raw stdout bytes. */
export function runBuffer(cmd: string, args: string[], timeoutMs = 60_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error(`${cmd} timed out after ${timeoutMs}ms`));
      else if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${cmd} exited ${code}: ${Buffer.concat(err).toString().slice(-500)}`));
    });
  });
}

export function which(name: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  const dirs = (process.env.PATH ?? '').split(delimiter);
  // Common install locations that GUI-launched agents may not have on PATH.
  if (process.platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  if (process.platform === 'linux') dirs.push('/usr/local/bin', '/usr/bin', join(process.env.HOME ?? '', '.local/bin'));
  for (const d of dirs) {
    for (const ext of exts) {
      const p = join(d, name + ext);
      if (d && existsSync(p)) return p;
    }
  }
  return undefined;
}

export function findFfmpeg(): { ffmpeg?: string; ffprobe?: string } {
  const ffmpeg = settings.ffmpeg ?? which('ffmpeg');
  const ffprobe = settings.ffmpeg ? settings.ffmpeg.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1') : which('ffprobe');
  return { ffmpeg, ffprobe: ffprobe && existsSync(ffprobe) ? ffprobe : undefined };
}

export const FFMPEG_HINT =
  process.platform === 'darwin'
    ? 'Install it with: brew install ffmpeg'
    : process.platform === 'win32'
      ? 'Install it with: winget install Gyan.FFmpeg'
      : 'Install it with your package manager: sudo apt install ffmpeg (Debian/Ubuntu), sudo pacman -S ffmpeg (Arch), sudo dnf install ffmpeg (Fedora, RPM Fusion)';

export function requireFfmpeg(): { ffmpeg: string; ffprobe: string } {
  const { ffmpeg, ffprobe } = findFfmpeg();
  if (!ffmpeg || !ffprobe) throw new Error(`ffmpeg/ffprobe not found. ${FFMPEG_HINT} (or set GREP_MEME_FFMPEG=/path/to/ffmpeg)`);
  return { ffmpeg, ffprobe };
}

/** True on musl-based Linux (Alpine…), where the glibc yt-dlp build cannot start. */
function isMusl(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
    return !header?.glibcVersionRuntime;
  } catch {
    return false;
  }
}

function ytdlpAsset(): string {
  if (process.platform === 'darwin') return 'yt-dlp_macos';
  if (process.platform === 'win32') return 'yt-dlp.exe';
  const arm = process.arch === 'arm64';
  if (isMusl()) return arm ? 'yt-dlp_musllinux_aarch64' : 'yt-dlp_musllinux';
  return arm ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
}

const YTDLP_HINT =
  process.platform === 'darwin'
    ? 'brew install yt-dlp'
    : process.platform === 'win32'
      ? 'winget install yt-dlp.yt-dlp'
      : 'sudo pacman -S yt-dlp (Arch), sudo apt install yt-dlp (Debian/Ubuntu, may be old), or pipx install yt-dlp';

/**
 * The standalone Linux/macOS yt-dlp builds are PyInstaller one-file executables: each run unpacks
 * itself into $TMPDIR and executes from there, which fails when /tmp is mounted noexec. Our own
 * downloaded copy therefore gets a private temp dir inside GREP_MEME_HOME.
 */
function ytdlpEnv(bin: string): NodeJS.ProcessEnv | undefined {
  if (process.platform === 'win32' || !bin.startsWith(paths.bin)) return undefined;
  const dir = ensureDir(join(paths.home, 'tmp'));
  sweep(dir, () => true);
  return { TMPDIR: dir };
}

const sweptDirs = new Set<string>();
/** Remove what a killed download or conversion left in a folder, once per run. No job lasts an hour. */
export function sweep(dir: string, scratch: (name: string) => boolean): void {
  if (sweptDirs.has(dir) || !existsSync(dir)) return;
  sweptDirs.add(dir);
  for (const name of readdirSync(dir).filter(scratch)) {
    try {
      if (Date.now() - statSync(join(dir, name)).mtimeMs > 3600_000) rmSync(join(dir, name), { recursive: true, force: true });
    } catch {}
  }
}

/** Why our copy of yt-dlp can't run here, or undefined when it can. */
async function whyBroken(bin: string): Promise<string | undefined> {
  const r = await run(bin, ['--version'], { timeoutMs: 60_000, env: ytdlpEnv(bin) }).catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
  return r.code === 0 ? undefined : (r.stderr || `exit ${r.code}`).trim().split('\n').at(-1);
}

let ytdlpPromise: Promise<string> | undefined;
/** Set when the official build doesn't run here: downloading it again for every search would not help. */
let unusable: string | undefined;

/**
 * Locate yt-dlp: GREP_MEME_YTDLP → PATH → ~/.grep-meme/bin → auto-download the official standalone
 * binary from GitHub releases (one-time, ~35 MB). A downloaded binary is smoke-tested before use.
 */
export function findYtdlp(autoInstall = true): Promise<string> {
  ytdlpPromise ??= (async () => {
    if (settings.ytdlp) return settings.ytdlp;
    const onPath = which('yt-dlp');
    if (onPath) return onPath;
    const local = join(paths.bin, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
    // Before 0.3.0, Alpine got a build that can't start there.
    if (existsSync(local) && !(isMusl() && (await whyBroken(local)))) return local;
    if (unusable) throw new Error(unusable);
    if (!autoInstall) throw new Error('yt-dlp not found');
    ensureDir(paths.bin);
    const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytdlpAsset()}`;
    log(`yt-dlp not found; downloading ${url} → ${local}`);
    await download(url, local, 300_000);
    if (process.platform !== 'win32') chmodSync(local, 0o755);
    const broken = await whyBroken(local);
    if (broken) {
      rmSync(local, { force: true });
      throw new Error((unusable = `the downloaded ${ytdlpAsset()} would not run (${broken})`));
    }
    return local;
  })().catch((e) => {
    ytdlpPromise = undefined;
    throw new Error(`yt-dlp unavailable (${(e as Error).message}). Install it (${YTDLP_HINT}) or set GREP_MEME_YTDLP=/path/to/yt-dlp.`);
  });
  return ytdlpPromise;
}

/** Base args for every yt-dlp call. */
export function ytdlpBaseArgs(): string[] {
  const args = ['--no-warnings', '--no-playlist', '--no-progress', '--ignore-config', '--no-mtime'];
  const { ffmpeg } = findFfmpeg();
  if (ffmpeg) args.push('--ffmpeg-location', ffmpeg);
  return args;
}

/** Run yt-dlp (found or auto-installed) with the base args prepended. */
export async function runYtdlp(args: string[], timeoutMs: number): Promise<RunResult> {
  const bin = await findYtdlp();
  return run(bin, [...ytdlpBaseArgs(), ...args], { timeoutMs, env: ytdlpEnv(bin) });
}
