import { spawn } from 'node:child_process';
import { chmodSync, existsSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { ensureDir, paths, settings } from '../config.ts';
import { download, log } from '../util.ts';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(cmd: string, args: string[], opts: { timeoutMs?: number; input?: Buffer } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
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
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${cmd} exited ${code}: ${Buffer.concat(err).toString().slice(-500)}`));
    });
  });
}

function which(name: string): string | undefined {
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
      : 'Install it with your package manager, e.g.: sudo apt install ffmpeg';

export function requireFfmpeg(): { ffmpeg: string; ffprobe: string } {
  const { ffmpeg, ffprobe } = findFfmpeg();
  if (!ffmpeg || !ffprobe) throw new Error(`ffmpeg/ffprobe not found. ${FFMPEG_HINT} (or set GREP_MEME_FFMPEG=/path/to/ffmpeg)`);
  return { ffmpeg, ffprobe };
}

function ytdlpAsset(): string {
  if (process.platform === 'darwin') return 'yt-dlp_macos';
  if (process.platform === 'win32') return 'yt-dlp.exe';
  return process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
}

let ytdlpPromise: Promise<string> | undefined;

/**
 * Locate yt-dlp: GREP_MEME_YTDLP → PATH → ~/.grep-meme/bin → auto-download the official standalone
 * binary from GitHub releases (one-time, ~35 MB).
 */
export function findYtdlp(autoInstall = true): Promise<string> {
  ytdlpPromise ??= (async () => {
    if (settings.ytdlp) return settings.ytdlp;
    const onPath = which('yt-dlp');
    if (onPath) return onPath;
    const local = join(paths.bin, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
    if (existsSync(local)) return local;
    if (!autoInstall) throw new Error('yt-dlp not found');
    ensureDir(paths.bin);
    const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytdlpAsset()}`;
    log(`yt-dlp not found; downloading ${url} → ${local}`);
    await download(url, local, 300_000);
    if (process.platform !== 'win32') chmodSync(local, 0o755);
    return local;
  })().catch((e) => {
    ytdlpPromise = undefined;
    throw new Error(
      `yt-dlp unavailable (${(e as Error).message}). Install it (brew install yt-dlp / pipx install yt-dlp) or set GREP_MEME_YTDLP.`,
    );
  });
  return ytdlpPromise;
}

/** Base args for every yt-dlp call. */
export function ytdlpBaseArgs(): string[] {
  const args = ['--no-warnings', '--no-playlist', '--no-progress', '--ignore-config'];
  const { ffmpeg } = findFfmpeg();
  if (ffmpeg) args.push('--ffmpeg-location', ffmpeg);
  return args;
}
