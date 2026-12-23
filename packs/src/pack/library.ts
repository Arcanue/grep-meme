import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { ensureDir, paths } from '../config.ts';
import { run } from '../media/bin.ts';
import { compareVersions, download, humanBytes, isUrl, log, mapLimit, sha256, sha256File } from '../util.ts';
import { describeSource, fetchFile, readFromSources, withMirrors } from './hosts.ts';
import { blocklist, loadRegistry, refreshBlocklist } from './remote.ts';
import { PackSchema, formatIssues, type Pack, type PackFile, type PackItem, type PackSource, type RegistryPack } from './schema.ts';

export interface InstallMeta {
  name: string;
  version: string;
  installed_at: string;
  mode: 'full' | 'lazy';
  pack_sha256: string;
  /** Where files came from (and where lazy items are fetched from later). */
  sources: PackSource[];
  /** How it was requested: a registry name, hf:…, a URL or a path. */
  spec: string;
  from_registry: boolean;
}

export interface InstalledPack {
  name: string;
  dir: string;
  pack: Pack;
  meta: InstallMeta;
}

const META = '.install.json';
const PACK = 'pack.json';

// ---------------------------------------------------------------- reading the library

let cache: Map<string, InstalledPack> | undefined;
let generation = 0;

let signature = '';
let checkedAt = 0;

/**
 * What the library looks like on disk: pack folders plus the mtimes of their pack.json/.install.json.
 * Another process (the CLI, a second Claude session) may install or remove packs while the MCP server
 * runs; comparing this cheaply keeps the server's view in step instead of serving a stale catalog.
 */
function diskSignature(): string {
  if (!existsSync(paths.library)) return '';
  const parts: string[] = [];
  for (const name of readdirSync(paths.library).sort()) {
    if (name.startsWith('.')) continue;
    for (const f of [PACK, META]) {
      try {
        parts.push(`${name}/${f}@${statSync(join(paths.library, name, f)).mtimeMs}`);
      } catch {}
    }
  }
  return parts.join('|');
}

/** Drop the cached view when the library changed on disk (checked at most once a second). */
function revalidate(): void {
  const now = Date.now();
  if (now - checkedAt < 1000) return;
  checkedAt = now;
  const sig = diskSignature();
  if (sig !== signature) {
    if (cache) invalidate();
    signature = sig;
  }
}

/** Bumped on every install/remove (here or in another process) so search indexes know to rebuild. */
export function libraryGeneration(): number {
  revalidate();
  return generation;
}

function invalidate(): void {
  cache = undefined;
  checkedAt = 0;
  generation++;
}

/** Is the program that made a folder still running? `undefined` when the folder doesn't say who made it. */
function ownerAlive(pid: string | undefined): boolean | undefined {
  if (!pid || !/^\d+$/.test(pid)) return undefined;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

let swept = false;
/**
 * Remove staging dirs left by installs that crashed or were killed. A big pack can take hours, so age alone
 * says nothing: the folder of a running program stays, and one that doesn't name its program stays for a day.
 */
function sweepStaleTemp(): void {
  if (swept || !existsSync(paths.library)) return;
  swept = true;
  for (const name of readdirSync(paths.library)) {
    if (!name.startsWith('.tmp-')) continue;
    const dir = join(paths.library, name);
    const alive = ownerAlive(/^\.tmp-(\d+)-/.exec(name)?.[1]);
    try {
      if (alive === false || (alive === undefined && Date.now() - statSync(dir).mtimeMs > 24 * 3600_000)) rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

export function listInstalled(): InstalledPack[] {
  revalidate();
  sweepStaleTemp();
  if (cache) return [...cache.values()];
  signature = diskSignature();
  const out = new Map<string, InstalledPack>();
  if (existsSync(paths.library)) {
    for (const name of readdirSync(paths.library).sort()) {
      if (name.startsWith('.')) continue;
      const dir = join(paths.library, name);
      try {
        if (!statSync(dir).isDirectory() || !existsSync(join(dir, PACK))) continue;
        const r = PackSchema.safeParse(JSON.parse(readFileSync(join(dir, PACK), 'utf8')));
        if (!r.success) {
          log(`skipping ${dir}: invalid pack.json (${formatIssues(r.error).slice(0, 3).join('; ')})`);
          continue;
        }
        let meta: InstallMeta;
        try {
          meta = JSON.parse(readFileSync(join(dir, META), 'utf8')) as InstallMeta;
        } catch {
          // A pack folder dropped in by hand: treat as a full local install.
          meta = { name, version: r.data.version, installed_at: '', mode: 'full', pack_sha256: '', sources: [{ type: 'dir', path: dir }], spec: dir, from_registry: false };
        }
        out.set(r.data.name, { name: r.data.name, dir, pack: r.data, meta });
      } catch (e) {
        log(`skipping ${dir}: ${(e as Error).message}`);
      }
    }
  }
  cache = out;
  return [...out.values()];
}

export function getInstalled(name: string): InstalledPack | undefined {
  listInstalled();
  return cache!.get(name);
}

export function filePath(p: InstalledPack, rel: string): string {
  return join(p.dir, ...rel.split('/'));
}

export function itemFiles(item: PackItem): string[] {
  return item.files.map((f) => f.sha256);
}

export function isDownloaded(p: InstalledPack, item: PackItem): boolean {
  return item.files.every((f) => existsSync(filePath(p, f.path)));
}

// ---------------------------------------------------------------- resolving an install spec

interface Resolved {
  spec: string;
  sources: PackSource[];
  expectedSha?: string;
  registry?: RegistryPack;
  /** A local archive file to unpack. */
  localArchive?: string;
}

const ARCHIVE_RE = /\.(tar\.gz|tgz|tar)$/i;

export async function resolveSpec(spec: string): Promise<Resolved> {
  const s = spec.trim();
  // hf:org/repo[@revision][/sub/path]
  let m = /^hf:([\w.-]+\/[\w.-]+)(?:@([^/]+))?(?:\/(.+))?$/.exec(s);
  if (m) return { spec: s, sources: [{ type: 'hf', repo: m[1]!, revision: m[2] ?? 'main', path: m[3] ?? '' }] };
  // gh:owner/repo#tag
  m = /^gh:([\w.-]+\/[\w.-]+)#(.+)$/.exec(s);
  if (m) return { spec: s, sources: [{ type: 'github-release', repo: m[1]!, tag: m[2]! }] };
  if (isUrl(s)) {
    if (ARCHIVE_RE.test(new URL(s).pathname)) return { spec: s, sources: [{ type: 'archive', url: s }] };
    const base = s.replace(/\/pack\.json$/i, '').replace(/\/+$/, '') + '/';
    return { spec: s, sources: [{ type: 'http', base }] };
  }
  const local = resolve(s);
  if (existsSync(local) && (s.includes('/') || s.includes('\\') || s.startsWith('.') || ARCHIVE_RE.test(s))) {
    if (statSync(local).isDirectory()) {
      if (!existsSync(join(local, PACK))) throw new Error(`${local} has no pack.json (build one with: grep-meme-packs build ${s})`);
      return { spec: local, sources: [{ type: 'dir', path: local }] };
    }
    if (ARCHIVE_RE.test(local)) return { spec: local, sources: [], localArchive: local };
    throw new Error(`${local} is neither a pack folder nor a .tar.gz/.tgz/.tar archive`);
  }
  // Registry name, optionally name@version.
  const [name, version] = s.split('@');
  const reg = await loadRegistry();
  const entry = reg.packs.get(name!);
  if (!entry) {
    const known = [...reg.packs.keys()];
    throw new Error(`Unknown pack "${name}". ${known.length ? `Available: ${known.join(', ')}` : 'No registry reachable (offline?) — install from a path, URL or hf:org/repo instead.'}`);
  }
  if (version && version !== entry.version) throw new Error(`Registry has ${name}@${entry.version}, not ${version}. Install older versions by URL / hf:org/repo@revision.`);
  return { spec: s, sources: entry.sources, expectedSha: entry.pack_sha256, registry: entry };
}

async function extractArchive(archive: string, into: string): Promise<string> {
  await mkdir(into, { recursive: true });
  const r = await run('tar', ['-xf', archive, '-C', into], { timeoutMs: 30 * 60_000 });
  if (r.code !== 0) throw new Error(`tar failed: ${r.stderr.slice(-300)}`);
  // Archives may contain the pack at the root or inside a single top folder.
  if (existsSync(join(into, PACK))) return into;
  const subs = readdirSync(into).filter((n) => !n.startsWith('.') && statSync(join(into, n)).isDirectory());
  if (subs.length === 1 && existsSync(join(into, subs[0]!, PACK))) return join(into, subs[0]!);
  throw new Error('archive has no pack.json at its root (or in a single top-level folder)');
}

/** Turn archive sources into a local unpacked dir source (download → verify → extract). */
async function materializeArchive(r: Resolved, tmpRoot: string): Promise<PackSource | undefined> {
  if (r.localArchive) return { type: 'dir', path: await extractArchive(r.localArchive, join(tmpRoot, 'unpacked')) };
  const arch = r.sources.find((s) => s.type === 'archive');
  if (!arch || arch.type !== 'archive') return undefined;
  const file = join(tmpRoot, basename(new URL(arch.url).pathname) || 'pack.tar.gz');
  await download(arch.url, file, { sha256: arch.sha256 });
  return { type: 'dir', path: await extractArchive(file, join(tmpRoot, 'unpacked')) };
}

function parsePackBytes(data: Buffer, expectedSha?: string): Pack {
  if (expectedSha) {
    const got = sha256(data);
    if (got !== expectedSha) throw new Error(`pack.json sha256 mismatch: registry says ${expectedSha.slice(0, 12)}…, host served ${got.slice(0, 12)}…. Refusing to install (tampered or out-of-date mirror).`);
  }
  const r = PackSchema.safeParse(JSON.parse(data.toString('utf8')));
  if (!r.success) throw new Error(`Invalid pack.json:\n  ${formatIssues(r.error).slice(0, 15).join('\n  ')}`);
  return r.data;
}

// ---------------------------------------------------------------- install / update / remove

export interface InstallOptions {
  /** lazy = only pack.json + thumbnails now; media fetched per item on first use. */
  lazy?: boolean;
  /** Reinstall even when the same version is installed. */
  force?: boolean;
  /** Only download media for these item ids (implies lazy for the rest). */
  items?: string[];
  onProgress?: (msg: string) => void;
}

export interface InstallResult {
  name: string;
  version: string;
  previous?: string;
  mode: 'full' | 'lazy';
  items: number;
  downloaded_files: number;
  reused_files: number;
  downloaded_bytes: number;
  skipped_blocked: string[];
  source: string;
  dir: string;
  license: string;
  rights: string;
  status: 'installed' | 'updated' | 'unchanged';
}

async function linkOrCopy(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  try {
    await link(from, to);
  } catch {
    await copyFile(from, to);
  }
}

/**
 * Serialise the swap step of installs/removes of one pack, across processes too (an exclusive mkdir).
 * A lock whose program is gone, or that is older than 10 minutes, is left over from a crash.
 */
async function withPackLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const lock = join(paths.library, `.lock-${name}`);
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      await mkdir(lock);
      await writeFile(join(lock, 'pid'), String(process.pid)).catch(() => {});
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        const pid = existsSync(join(lock, 'pid')) ? readFileSync(join(lock, 'pid'), 'utf8') : undefined;
        if (ownerAlive(pid) === false || Date.now() - statSync(lock).mtimeMs > 600_000) {
          await rm(lock, { recursive: true, force: true });
          continue;
        }
      } catch {}
      if (Date.now() > deadline) throw new Error(`Another install/remove of "${name}" is in progress (lock ${lock}).`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

export async function installPack(spec: string, opts: InstallOptions = {}): Promise<InstallResult> {
  const progress = opts.onProgress ?? ((m: string) => log(m));
  await refreshBlocklist();
  const r = await resolveSpec(spec);
  ensureDir(paths.library);
  const tmpRoot = await mkdtemp(join(paths.library, `.tmp-${process.pid}-`));
  try {
    let sources = r.registry ? withMirrors(r.sources, r.registry.name, r.registry.version) : r.sources;
    let packBytes: Buffer;
    let usedSource: PackSource;
    const perFile = sources.filter((s) => s.type !== 'archive');
    try {
      if (!perFile.length) throw new Error('archive-only');
      ({ data: packBytes, source: usedSource } = await readFromSources(perFile, PACK));
      sources = perFile;
    } catch (e) {
      const dirSrc = await materializeArchive(r, tmpRoot);
      if (!dirSrc) throw e;
      ({ data: packBytes, source: usedSource } = await readFromSources([dirSrc], PACK));
      // Archive installs are always full: there is nothing to lazily fetch from afterwards.
      sources = [dirSrc];
      opts = { ...opts, lazy: false, items: undefined };
    }
    const pack = parsePackBytes(packBytes, r.expectedSha);
    if (r.registry && pack.name !== r.registry.name) throw new Error(`Registry entry "${r.registry.name}" serves a pack named "${pack.name}"`);
    if (r.registry && pack.version !== r.registry.version) throw new Error(`Registry says ${r.registry.name}@${r.registry.version} but host serves ${pack.version}`);
    const blockedPack = blocklist().pack(pack.name);
    if (blockedPack) throw new Error(`Pack "${pack.name}" is blocklisted (${blockedPack.reason}${blockedPack.ref ? `, ${blockedPack.ref}` : ''}).`);

    const prev = getInstalled(pack.name);
    if (prev && prev.pack.version === pack.version && !opts.force && prev.meta.pack_sha256 === sha256(packBytes)) {
      const wantFull = !opts.lazy && !opts.items;
      if (opts.items?.length && prev.meta.mode === 'lazy') {
        // Same version already installed lazily: just fetch the requested items' media.
        let files = 0;
        let bytes = 0;
        const blocked: string[] = [];
        for (const id of opts.items) {
          const it = prev.pack.items.find((i) => i.id === id);
          if (!it) throw new Error(`Pack ${prev.name} has no item "${id}"`);
          if (blocklist().item(prev.name, it.id, itemFiles(it))) {
            blocked.push(id);
            continue;
          }
          const missing = it.files.filter((f) => !existsSync(filePath(prev, f.path)));
          await ensureItemFiles(prev, it);
          files += missing.length;
          bytes += missing.reduce((n, f) => n + f.bytes, 0);
        }
        return summary(prev, 'unchanged', { files, reused: 0, bytes, blocked }, describeSource(usedSource), prev.pack.version);
      }
      if (!wantFull || prev.meta.mode === 'full') {
        return summary(prev, 'unchanged', { files: 0, reused: 0, bytes: 0, blocked: [] }, describeSource(usedSource), prev.pack.version);
      }
    }

    const stage = join(tmpRoot, 'stage');
    await mkdir(stage, { recursive: true });
    await writeFile(join(stage, PACK), packBytes);
    const mode: 'full' | 'lazy' = opts.lazy || opts.items ? 'lazy' : 'full';
    const want = opts.items ? new Set(opts.items) : undefined;
    const blocked: string[] = [];
    const jobs: { rel: string; sha: string; bytes: number }[] = [];
    for (const it of pack.items) {
      if (blocklist().item(pack.name, it.id, itemFiles(it))) {
        blocked.push(it.id);
        continue;
      }
      if (it.thumb) jobs.push({ rel: it.thumb.path, sha: it.thumb.sha256, bytes: it.thumb.bytes });
      if (mode === 'full' || want?.has(it.id)) for (const f of it.files) jobs.push({ rel: f.path, sha: f.sha256, bytes: f.bytes });
    }
    if (want) for (const id of want) if (!pack.items.some((i) => i.id === id)) throw new Error(`Pack ${pack.name} has no item "${id}"`);

    // Re-use identical files from the currently installed version (updates only fetch what changed).
    const prevFiles = new Map<string, string>();
    if (prev) {
      for (const it of prev.pack.items) {
        for (const f of [...it.files, ...(it.thumb ? [it.thumb] : [])]) {
          const p = filePath(prev, f.path);
          if (existsSync(p)) prevFiles.set(f.sha256, p);
        }
      }
    }
    // Lazy installs: carry over media the user already downloaded if it's unchanged in this version.
    if (mode === 'lazy') {
      const queued = new Set(jobs.map((j) => j.rel));
      for (const it of pack.items) {
        if (blocked.includes(it.id)) continue;
        for (const f of it.files) if (!queued.has(f.path) && prevFiles.has(f.sha256)) jobs.push({ rel: f.path, sha: f.sha256, bytes: f.bytes });
      }
    }
    let files = 0;
    let reused = 0;
    let bytes = 0;
    const total = jobs.reduce((s, j) => s + j.bytes, 0);
    progress(`installing ${pack.name}@${pack.version} (${mode}, ${jobs.length} files, ${humanBytes(total)}) from ${describeSource(usedSource)}`);
    await mapLimit(jobs, 4, async (j) => {
      const dest = join(stage, ...j.rel.split('/'));
      const old = prevFiles.get(j.sha);
      // Another program may replace this pack right now, and its files with it: then get a new copy.
      const whole = old !== undefined && statSync(old, { throwIfNoEntry: false })?.size === j.bytes;
      if (whole && (await linkOrCopy(old, dest).then(() => true, () => false))) {
        reused++;
        return;
      }
      await fetchFile(sources, j.rel, dest, j.sha);
      files++;
      bytes += j.bytes;
      if (files % 25 === 0) progress(`  ${files + reused}/${jobs.length} files`);
    });

    const meta: InstallMeta = {
      name: pack.name,
      version: pack.version,
      installed_at: new Date().toISOString(),
      mode,
      pack_sha256: sha256(packBytes),
      // Local unpacked archives vanish after install, so don't record them as a lazy source.
      sources: sources.filter((s) => !(s.type === 'dir' && s.path.startsWith(tmpRoot))),
      spec: r.spec,
      from_registry: !!r.registry,
    };
    // Keep the registry's full source list (incl. archives) so `update`/`verify --repair` can use mirrors.
    if (r.registry) meta.sources = r.registry.sources;
    await writeFile(join(stage, META), JSON.stringify(meta, null, 2));

    // Never swap a good pack for a damaged folder.
    const lost = [PACK, ...jobs.map((j) => j.rel)].find((rel) => !existsSync(join(stage, rel)));
    if (lost) throw new Error(`The install of "${pack.name}" lost ${lost} on the way, so nothing was changed. Try again.`);
    const dest = join(paths.library, pack.name);
    await withPackLock(pack.name, async () => {
      const trash = join(tmpRoot, 'old');
      const hadOld = existsSync(dest);
      if (hadOld) await rename(dest, trash);
      try {
        await rename(stage, dest);
      } catch (e) {
        // Put the previous version back rather than letting the finally below delete it.
        if (hadOld) await rename(trash, dest).catch(() => {});
        throw e;
      }
    });
    invalidate();
    const installed = getInstalled(pack.name)!;
    return summary(installed, prev ? 'updated' : 'installed', { files, reused, bytes, blocked }, describeSource(usedSource), prev?.pack.version);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
}

function summary(p: InstalledPack, status: InstallResult['status'], c: { files: number; reused: number; bytes: number; blocked: string[] }, source: string, previous?: string): InstallResult {
  return {
    name: p.name,
    version: p.pack.version,
    ...(previous && previous !== p.pack.version ? { previous } : {}),
    mode: p.meta.mode,
    items: p.pack.items.length,
    downloaded_files: c.files,
    reused_files: c.reused,
    downloaded_bytes: c.bytes,
    skipped_blocked: c.blocked,
    source,
    dir: p.dir,
    license: p.pack.license,
    rights: p.pack.rights,
    status,
  };
}

export async function removePack(name: string): Promise<{ removed: string; dir: string }> {
  const p = getInstalled(name);
  if (!p) throw new Error(`Pack "${name}" is not installed. Installed: ${listInstalled().map((x) => x.name).join(', ') || '(none)'}`);
  // Guard against ever deleting outside the library.
  if (resolve(dirname(p.dir)) !== resolve(paths.library)) throw new Error(`Refusing to delete ${p.dir}: outside ${paths.library}`);
  await withPackLock(p.name, () => rm(p.dir, { recursive: true, force: true }));
  invalidate();
  return { removed: name, dir: p.dir };
}

export interface UpdateInfo {
  name: string;
  installed: string;
  available?: string;
  action: 'updated' | 'up-to-date' | 'not-in-registry' | 'failed';
  error?: string;
}

/** Update registry-installed packs to the registry's latest version (keeps each pack's mode). */
export async function updatePacks(names?: string[], dryRun = false): Promise<UpdateInfo[]> {
  const reg = await loadRegistry(true);
  const targets = listInstalled().filter((p) => !names?.length || names.includes(p.name));
  if (names?.length) for (const n of names) if (!targets.some((t) => t.name === n)) throw new Error(`Pack "${n}" is not installed`);
  const out: UpdateInfo[] = [];
  for (const p of targets) {
    const e = reg.packs.get(p.name);
    if (!e || !p.meta.from_registry) {
      out.push({ name: p.name, installed: p.pack.version, action: 'not-in-registry' });
      continue;
    }
    if (compareVersions(e.version, p.pack.version) <= 0) {
      out.push({ name: p.name, installed: p.pack.version, available: e.version, action: 'up-to-date' });
      continue;
    }
    if (dryRun) {
      out.push({ name: p.name, installed: p.pack.version, available: e.version, action: 'updated' });
      continue;
    }
    try {
      await installPack(p.name, { lazy: p.meta.mode === 'lazy' });
      out.push({ name: p.name, installed: p.pack.version, available: e.version, action: 'updated' });
    } catch (err) {
      out.push({ name: p.name, installed: p.pack.version, available: e.version, action: 'failed', error: (err as Error).message });
    }
  }
  return out;
}

// ---------------------------------------------------------------- lazy fetch, verify, blocklist purge

function sourcesFor(p: InstalledPack): PackSource[] {
  return withMirrors(p.meta.sources.filter((s) => s.type !== 'archive'), p.name, p.pack.version);
}

/** Make sure an item's files are on disk (lazy installs), verifying hashes. Returns their paths. */
export async function ensureItemFiles(p: InstalledPack, item: PackItem, which?: (f: PackFile) => boolean): Promise<string[]> {
  // Takedowns from the remote/configured blocklists apply to lazy fetches too, not only the bundled list.
  await refreshBlocklist();
  const b = blocklist().item(p.name, item.id, itemFiles(item));
  if (b) throw new Error(`${p.name}/${item.id} is blocklisted (${b.reason}${b.ref ? `, ${b.ref}` : ''}) and can't be used.`);
  const files = item.files.filter(which ?? (() => true));
  const out: string[] = [];
  for (const f of files) {
    const dest = filePath(p, f.path);
    if (!existsSync(dest)) {
      // Removed by another process since we read the library: don't recreate an orphan folder.
      if (!existsSync(join(p.dir, PACK))) throw new Error(`Pack "${p.name}" is no longer installed.`);
      const srcs = sourcesFor(p);
      if (!srcs.length) throw new Error(`${p.name}/${item.id}: ${f.path} is missing and the pack has no per-file source to fetch it from. Reinstall the pack.`);
      log(`fetching ${p.name}/${f.path}`);
      await fetchFile(srcs, f.path, dest, f.sha256);
    }
    out.push(dest);
  }
  return out;
}

export interface VerifyReport {
  name: string;
  version: string;
  mode: 'full' | 'lazy';
  checked: number;
  ok: number;
  missing: string[];
  corrupt: string[];
  repaired: string[];
  purged_blocked: string[];
  healthy: boolean;
}

/** Re-hash every file on disk. `repair` re-fetches corrupt (and, for full installs, missing) files. */
export async function verifyPack(name: string, opts: { repair?: boolean } = {}): Promise<VerifyReport> {
  await refreshBlocklist();
  const p = getInstalled(name);
  if (!p) throw new Error(`Pack "${name}" is not installed`);
  const purged = await purgeBlocked(p);
  const rep: VerifyReport = { name, version: p.pack.version, mode: p.meta.mode, checked: 0, ok: 0, missing: [], corrupt: [], repaired: [], purged_blocked: purged, healthy: true };
  const raw = await readFile(join(p.dir, PACK));
  if (p.meta.pack_sha256 && sha256(raw) !== p.meta.pack_sha256) rep.corrupt.push(PACK);
  const all: { f: { path: string; sha256: string }; required: boolean }[] = [];
  for (const it of p.pack.items) {
    if (purged.includes(it.id)) continue;
    if (it.thumb) all.push({ f: it.thumb, required: true });
    for (const f of it.files) all.push({ f, required: p.meta.mode === 'full' });
  }
  await mapLimit(all, 4, async ({ f, required }) => {
    const path = filePath(p, f.path);
    if (!existsSync(path)) {
      if (required) rep.missing.push(f.path);
      return;
    }
    rep.checked++;
    if ((await sha256File(path)) === f.sha256) rep.ok++;
    else rep.corrupt.push(f.path);
  });
  if (opts.repair) {
    const srcs = sourcesFor(p);
    for (const rel of [...rep.corrupt.filter((x) => x !== PACK), ...rep.missing]) {
      const ent = all.find((a) => a.f.path === rel)!;
      try {
        await rm(filePath(p, rel), { force: true });
        await fetchFile(srcs, rel, filePath(p, rel), ent.f.sha256);
        rep.repaired.push(rel);
      } catch (e) {
        log(`repair ${rel} failed: ${(e as Error).message}`);
      }
    }
  }
  rep.healthy = rep.corrupt.filter((c) => !rep.repaired.includes(c)).length === 0 && rep.missing.filter((m) => !rep.repaired.includes(m)).length === 0;
  return rep;
}

/** Delete local files of items that are now on the blocklist. Returns purged item ids. */
export async function purgeBlocked(p: InstalledPack): Promise<string[]> {
  const out: string[] = [];
  const whole = blocklist().pack(p.name);
  for (const it of p.pack.items) {
    if (!whole && !blocklist().item(p.name, it.id, itemFiles(it))) continue;
    let any = false;
    for (const f of [...it.files, ...(it.thumb ? [it.thumb] : [])]) {
      const path = filePath(p, f.path);
      if (existsSync(path)) {
        await rm(path, { force: true });
        any = true;
      }
    }
    if (any) out.push(it.id);
  }
  if (out.length) log(`purged ${out.length} blocklisted item(s) from ${p.name}: ${out.join(', ')}`);
  return out;
}

export async function purgeAllBlocked(): Promise<number> {
  await refreshBlocklist();
  let n = 0;
  for (const p of listInstalled()) n += (await purgeBlocked(p)).length;
  return n;
}

export function librarySize(p: InstalledPack): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const it of p.pack.items) {
    for (const f of [...it.files, ...(it.thumb ? [it.thumb] : [])]) {
      const path = filePath(p, f.path);
      if (existsSync(path)) {
        files++;
        bytes += statSync(path).size;
      }
    }
  }
  return { files, bytes };
}

