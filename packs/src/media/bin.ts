import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { settings } from '../config.ts';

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

