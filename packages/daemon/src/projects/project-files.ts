import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  type BigIntStats,
  constants,
  lstatSync,
  fstatSync,
  closeSync,
  fchmodSync,
  fsync,
  open as openFd,
  read,
  writeFile,
  readdirSync,
  renameSync,
  unlinkSync,
  rmdirSync,
  mkdirSync,
} from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { platform } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  RpcError,
  projectWideSectionIds,
  type DesignLinks,
  type ProjectDesign,
  type ProjectFile,
  type ProjectView,
} from '@sessionhub/protocol';
import { promisify } from 'node:util';
import { fileIdentity, pinDirectory, type PinnedDirectory } from './project-directory.ts';
import { stepWaits } from './step-waits.ts';
import { isBelow, leadsToOtherShare } from '../fs/folders.ts';

const LIMIT = 16 * 1024 * 1024;
const FILES_PER_PASS = 32;
type VerifiedCopy = { digest: string; stamp: string };

function stamp(info: BigIntStats) {
  return [info.dev, info.ino, info.mode, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(
    '/',
  );
}

function pathStamp(path: string, info: BigIntStats, id = fileIdentity(path, info)) {
  return `${id}/${stamp(info)}`;
}

function matchesStamp(path: string, info: BigIntStats, expected: string | undefined) {
  return info.isFile() && info.nlink === 1n && pathStamp(path, info) === expected;
}

const exportsInCurrent = new Set([
  'plan.md',
  'design.md',
  'decisions.md',
  'index.json',
  'references',
]);

function safeId(id: string): string {
  if (typeof id !== 'string' || !/^[\w-]{1,120}$/.test(id))
    throw new RpcError('Invalid project or file ID.', 'invalid');
  return id;
}

function reference(file: ProjectFile): string {
  if (!Number.isSafeInteger(file.version) || file.version < 1)
    throw new RpcError('Invalid file version.', 'invalid');
  return `${safeId(file.id)}-v${file.version}`;
}

function blob(file: ProjectFile): string {
  if (!/^[a-f0-9]{64}$/.test(file.digest)) throw new Error('Invalid snapshot digest.');
  return `${reference(file)}-${file.digest}`;
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function entry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (!missing(error)) throw error;
    return null;
  }
}

const directories = new AsyncLocalStorage<{
  check: () => void;
  pins: Map<string, PinnedDirectory>;
}>();

function pinned(dir: string) {
  const scope = directories.getStore();
  if (!scope) return;
  const pin = scope.pins.get(dir);
  if (!pin) throw new Error('Unpinned project file directory.');
  return pin;
}

function directoryChain(path: string) {
  const chain = [path];
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) chain.push(dir);
  return chain.reverse();
}

function inDirectoryTree<T>(path: string, run: (dir: string) => Promise<T>): Promise<T> {
  const chain = directoryChain(path);
  function descend(dir: string, index: number): Promise<T> {
    const next = chain[index];
    if (!next) return run(dir);
    return inDirectory(join(dir, basename(next)), (child) => descend(child, index + 1));
  }
  return inDirectory(chain[0]!, (dir) => descend(dir, 1));
}

// On Linux an open directory pins the parent even if a link replaces its name mid-copy.
async function inDirectory<T>(path: string, run: (dir: string) => Promise<T>): Promise<T> {
  const initial = await lstat(path, { bigint: true });
  if (!initial.isDirectory()) throw new Error('Unsafe project file directory.');
  if (platform() !== 'linux') {
    const parent = directories.getStore();
    const check = () => {
      parent?.check();
      const now = lstatSync(path, { bigint: true });
      if (!now.isDirectory() || now.dev !== initial.dev || now.ino !== initial.ino)
        throw new Error('Project file directory changed.');
    };
    const pins = new Map(parent?.pins);
    const base = parent && pinned(dirname(path));
    const pin = pinDirectory(
      path,
      initial,
      base?.kind === 'posix' ? { fd: base.fd, name: basename(path) } : undefined,
    );
    try {
      pins.set(path, pin);
      check();
      const result = await directories.run({ check, pins }, run, path);
      check();
      return result;
    } finally {
      pin.close();
    }
  }
  const handle = await open(path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    return await run(`/proc/self/fd/${handle.fd}`);
  } finally {
    await handle.close();
  }
}

async function ensure(path: string): Promise<void> {
  try {
    const parent = pinned(dirname(path));
    if (parent) {
      directories.getStore()!.check();
      if (parent.kind === 'posix') parent.api.mkdir(parent.fd, basename(path));
      else mkdirSync(path, { mode: 0o700 });
    } else await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

function setVerifiedMode(path: string, expected: BigIntStats, id: string, mode: number) {
  const parent = pinned(dirname(path));
  if (!parent) throw new Error('Unpinned project file directory.');
  if (parent.kind === 'windows')
    return parent.api.setReadOnly(parent.handle, basename(path), expected, id, mode === 0o400);
  const fd = parent.api.source(parent.fd, basename(path));
  try {
    const info = fstatSync(fd, { bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      fileIdentity(path, info) !== id ||
      (mode === 0o600 && stamp(info) !== stamp(expected))
    )
      throw new Error('Project file changed during replacement.');
    fchmodSync(fd, mode);
  } finally {
    closeSync(fd);
  }
}

async function move(from: string, to: string) {
  const check = directories.getStore()?.check;
  if (!check) return rename(from, to);
  check();
  const source = pinned(dirname(from));
  const target = pinned(dirname(to));
  if (platform() !== 'win32' && source?.kind === 'posix' && target?.kind === 'posix') {
    source.api.rename(source.fd, basename(from), target.fd, basename(to));
    return;
  }
  const old = platform() === 'win32' && lstatSync(to, { throwIfNoEntry: false, bigint: true });
  if (!old || !old.isFile() || old.nlink !== 1n || old.mode & 0o222n) return renameSync(from, to);
  // Windows requires a writable destination with no open handles during replacement.
  const id = fileIdentity(to, old);
  setVerifiedMode(to, old, id, 0o600);
  try {
    check();
    const now = lstatSync(to, { bigint: true });
    if (!now.isFile() || now.nlink !== 1n || fileIdentity(to, now) !== id)
      throw new Error('Project file changed during replacement.');
    renameSync(from, to);
  } catch (error) {
    try {
      setVerifiedMode(to, old, id, 0o400);
    } catch (restoreError) {
      throw new AggregateError(
        [error, restoreError],
        'Could not replace the project file or restore its read-only mode.',
        { cause: restoreError },
      );
    }
    throw error;
  }
}

async function discard(path: string, directory = false) {
  const parent = pinned(dirname(path));
  if (!parent) return directory ? rmdir(path) : unlink(path);
  if (parent.kind === 'posix') {
    parent.api.unlink(parent.fd, basename(path), directory);
    return;
  }
  directories.getStore()!.check();
  if (directory) rmdirSync(path);
  else unlinkSync(path);
}

async function directoryMode(dir: string, mode: number) {
  if (platform() === 'win32') return;
  const pin = pinned(dir);
  if (!pin) return chmod(dir, mode);
  if (pin.kind === 'posix') fchmodSync(pin.fd, mode);
}

async function inExport(path: string, run: (dir: string) => Promise<unknown>): Promise<void> {
  await ensure(path);
  await inDirectory(path, async (dir) => {
    await directoryMode(dir, 0o700);
    try {
      await run(dir);
    } finally {
      await directoryMode(dir, 0o500);
    }
  });
}

const openDescriptor = promisify(openFd);
const readDescriptor = promisify(read);

async function readPinned(dir: string, name: string, expected: BigIntStats, id: string) {
  const pin = pinned(dir);
  if (pin?.kind === 'windows') return pin.api.readFile(pin.handle, name, expected, id);
  const fd = pin
    ? pin.api.source(pin.fd, name)
    : await openDescriptor(
        join(dir, name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
  try {
    const check = () => {
      if (stamp(fstatSync(fd, { bigint: true })) !== stamp(expected))
        throw new Error('Project file changed.');
    };
    check();
    const bytes = Buffer.alloc(Number(expected.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await readDescriptor(fd, bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('Incomplete project file read.');
      offset += bytesRead;
    }
    check();
    return bytes;
  } finally {
    closeSync(fd);
  }
}

async function readChecked(path: string, info: BigIntStats) {
  const id = fileIdentity(path, info);
  const bytes = await readPinned(dirname(path), basename(path), info, id);
  const verified = pathStamp(path, info, id);
  if (pathStamp(path, await lstat(path, { bigint: true })) !== verified)
    throw new Error('Project file changed during verification.');
  return { bytes, verified };
}

async function sourceBytes(path: string, roots: string[] | null): Promise<Buffer> {
  const invalid = new RpcError(
    'Select a regular file in an allowed folder without links.',
    'invalid',
  );
  if (typeof path !== 'string' || !isAbsolute(path) || path.split(/[\\/]/).includes('..'))
    throw invalid;
  const full = resolve(path);
  if (
    roots &&
    (!roots.some((root) => isAbsolute(root) && isBelow(root, full)) ||
      leadsToOtherShare(full, roots))
  )
    throw invalid;
  try {
    return await inDirectoryTree(dirname(full), async (dir) => {
      const input = join(dir, basename(full));
      const before = await lstat(input, { bigint: true });
      if (!before.isFile() || before.nlink !== 1n) throw invalid;
      if (before.size > LIMIT)
        throw new RpcError('Project files may be at most 16 MiB.', 'invalid');
      return (await readChecked(input, before)).bytes;
    });
  } catch (error) {
    if (error instanceof RpcError) throw error;
    throw invalid;
  }
}

async function verifiedStamp(path: string, bytes: Buffer) {
  const before = await lstat(path, { bigint: true });
  if (
    !before.isFile() ||
    before.nlink !== 1n ||
    before.size !== BigInt(bytes.length) ||
    (platform() === 'win32' ? (before.mode & 0o222n) !== 0n : (before.mode & 0o777n) !== 0o400n)
  )
    return;
  const data = await readChecked(path, before);
  return data.bytes.equals(bytes) ? data.verified : undefined;
}

const write = promisify(writeFile);
const flush = promisify(fsync);

async function createTemp(dir: string, name: string) {
  const pin = pinned(dir);
  if (!pin) {
    const handle = await open(join(dir, name), 'wx', 0o600);
    return {
      writeFile: async (data: Buffer) => {
        await handle.writeFile(data);
        await handle.chmod(0o400);
        await handle.sync();
      },
      close: () => handle.close(),
    };
  }
  directories.getStore()!.check();
  if (pin.kind === 'windows') {
    const handle = pin.api.create(pin.handle, name);
    return {
      writeFile: (data: Buffer) => pin.api.write(handle, data),
      close: () => pin.api.close(handle),
    };
  }
  const fd = pin.api.create(pin.fd, name);
  return {
    writeFile: async (data: Buffer) => {
      await write(fd, data);
      fchmodSync(fd, 0o400);
      await flush(fd);
    },
    close: () => closeSync(fd),
  };
}

async function recoverEntry(project: string, path: string) {
  const saved = join(project, 'recovered-' + randomUUID());
  await ensure(saved);
  await inDirectory(saved, (destination) => move(path, join(destination, basename(path))));
}

async function replace(staging: string, target: string, bytes: Buffer, recoveryRoot?: string) {
  const existing = await entry(target);
  if (existing?.isFile()) {
    const current = await verifiedStamp(target, bytes).catch((error: NodeJS.ErrnoException) => {
      if (recoveryRoot && error.code === 'EACCES') return undefined;
      throw error;
    });
    if (current) return current;
  }
  const name = `.${randomUUID()}.tmp`;
  const temp = join(staging, name);
  const handle = await createTemp(staging, name);
  let published = false;
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    directories.getStore()?.check();
    if (!(await verifiedStamp(temp, bytes)))
      throw new Error('Could not verify the saved project file.');
    if (recoveryRoot && existing?.isDirectory()) await recoverEntry(recoveryRoot, target);
    await move(temp, target);
    published = true;
    const saved = await verifiedStamp(target, bytes);
    if (!saved) throw new Error('Project file changed during verification.');
    return saved;
  } catch (error) {
    if (!published) await discard(temp);
    throw error;
  }
}

async function readBlob(dir: string, file: ProjectFile): Promise<Buffer> {
  const path = join(dir, blob(file));
  const info = await lstat(path, { bigint: true }).catch(() => null);
  if (
    info?.isFile() &&
    info.nlink === 1n &&
    info.size <= LIMIT &&
    info.size === BigInt(file.size)
  ) {
    const data = await readChecked(path, info).catch(() => null);
    if (data && digest(data.bytes) === file.digest) return data.bytes;
  }
  throw new RpcError(`File ${reference(file)} is unavailable.`, 'unavailable');
}

async function erase(path: string): Promise<void> {
  const info = await entry(path);
  if (!info) return;
  if (!info.isDirectory()) return discard(path);
  await inDirectory(path, async (dir) => {
    await directoryMode(dir, 0o700);
    for (const name of await readdir(dir)) await erase(join(dir, name));
  });
  await discard(path, true);
}

/** Serialize mutations per project, including publication in the project log. */
export class ProjectFiles {
  private readonly stateDir: string;
  private readonly cursor = new Map<string, number>();
  private readonly documentStamps = new Map<string, Map<string, string>>();
  private readonly verified = new Map<string, Map<string, VerifiedCopy>>();

  constructor(stateDir: string) {
    this.stateDir = resolve(stateDir);
  }

  directory(projectId: string): string {
    return join(this.stateDir, 'project-files', safeId(projectId), 'current');
  }

  searchDirectory(projectId: string) {
    const path = this.directory(projectId);
    try {
      const references = join(path, 'references');
      for (const dir of directoryChain(references)) if (!lstatSync(dir).isDirectory()) return;
      const verified = this.verified.get(projectId);
      if (!verified || readdirSync(path).some((name) => !exportsInCurrent.has(name))) return;
      const entries = readdirSync(references);
      if (entries.length !== verified.size) return;
      for (const name of entries) {
        const file = join(references, name);
        const info = lstatSync(file, { bigint: true });
        if (!matchesStamp(file, info, verified.get(name)?.stamp)) return;
      }
      const stamps = this.documentStamps.get(projectId);
      for (const name of exportsInCurrent) {
        if (name === 'references') continue;
        const file = join(path, name);
        const info = lstatSync(file, { bigint: true });
        if (!matchesStamp(file, info, stamps?.get(name))) return;
      }
      return path;
    } catch {
      return undefined;
    }
  }

  private async storage<T>(
    projectId: string,
    create: boolean,
    run: (project: string, blobs: string) => Promise<T>,
  ): Promise<T> {
    return inDirectoryTree(this.stateDir, async (state) => {
      const root = join(state, 'project-files');
      if (create) await ensure(root);
      return inDirectory(root, async (base) => {
        const project = join(base, safeId(projectId));
        if (create) await ensure(project);
        return inDirectory(project, async (dir) => {
          const blobs = join(dir, 'blobs');
          if (create) await ensure(blobs);
          return inDirectory(blobs, (store) => run(dir, store));
        });
      });
    });
  }

  /** Pass null for the roots only for a file the owner selected in the picker. */
  async snapshot(
    projectId: string,
    path: string,
    roots: string[] | null,
    metadata: Omit<ProjectFile, 'name' | 'size' | 'digest'>,
  ): Promise<ProjectFile> {
    if (roots === null && metadata.sessionId !== null)
      throw new RpcError('A session can share files only from its workspace.', 'invalid');
    const bytes = await sourceBytes(path, roots);
    const file = { ...metadata, name: basename(path), size: bytes.length, digest: digest(bytes) };
    await this.storage(projectId, true, (_, dir) => replace(dir, join(dir, blob(file)), bytes));
    return file;
  }

  /** Reports unavailable if the canonical copy is missing or fails verification. */
  async read(projectId: string, file: ProjectFile): Promise<Buffer> {
    try {
      return await this.storage(projectId, false, (_, dir) => readBlob(dir, file));
    } catch {
      throw new RpcError(`File ${reference(file)} is unavailable.`, 'unavailable');
    }
  }

  async restoreReference(projectId: string, file: ProjectFile, bytes: Buffer) {
    if (bytes.length !== file.size || digest(bytes) !== file.digest)
      throw new RpcError('Invalid snapshot.', 'unavailable');
    const name = reference(file);
    await this.storage(projectId, false, (project, blobs) =>
      inExport(join(project, 'current'), (current) =>
        inExport(join(current, 'references'), (refs) =>
          replace(blobs, join(refs, name), bytes, project),
        ),
      ),
    );
    return join(this.directory(projectId), 'references', name);
  }

  /** Supply every published version, including history, after a failed publish or restart. */
  async prune(projectId: string, published: ProjectFile[]): Promise<void> {
    const kept = new Set(published.map(blob));
    try {
      await this.storage(projectId, false, async (_, dir) => {
        for (const name of await readdir(dir)) {
          if (!kept.has(name)) await discard(join(dir, name));
        }
      });
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }

  private batch(projectId: string, files: ProjectFile[]): ProjectFile[] {
    if (files.length <= FILES_PER_PASS) return files;
    const last = files.length - 1;
    let next = this.cursor.get(projectId) ?? 0;
    const batch = [files[last]!];
    for (let i = 1; i < FILES_PER_PASS; i++) batch.push(files[next++ % last]!);
    this.cursor.set(projectId, next % last);
    return batch;
  }

  /** Returns false while any published reference still awaits verification. */
  async sync(projectId: string, view: ProjectView, design: ProjectDesign): Promise<boolean> {
    let remaining = FILES_PER_PASS;
    this.documentStamps.delete(projectId);
    const stamps = new Map<string, string>();
    let failure: unknown;
    await this.storage(projectId, true, (project, blobs) =>
      inExport(join(project, 'current'), async (current) => {
        const setAside = async (dir: string, name: string) => {
          if (remaining-- <= 0) return;
          await recoverEntry(project, join(dir, name));
        };
        for (const name of await readdir(current))
          if (!exportsInCurrent.has(name)) await setAside(current, name);
        const writeDocument = async (name: string, text: string) => {
          const path = join(current, name);
          stamps.set(name, await replace(blobs, path, Buffer.from(text), project));
        };
        for (const [name, text] of Object.entries(documents(view, design)))
          await writeDocument(name, text);
        const verified = this.verified.get(projectId) ?? new Map<string, VerifiedCopy>();
        this.verified.set(projectId, verified);
        await inExport(join(current, 'references'), async (refs) => {
          const expected = new Set(design.files.map(reference));
          const entries = await readdir(refs, { withFileTypes: true });
          const present = new Set<string>();
          for (const item of entries) {
            if (!expected.has(item.name)) await setAside(refs, item.name);
            else if (item.isFile()) present.add(item.name);
          }
          for (const [name, copy] of verified) {
            const path = join(refs, name);
            if (
              !present.has(name) ||
              !matchesStamp(path, await lstat(path, { bigint: true }), copy.stamp)
            )
              verified.delete(name);
          }
          for (const file of this.batch(projectId, design.files)) {
            const path = join(refs, reference(file));
            try {
              const copy = await replace(blobs, path, await readBlob(blobs, file), project);
              verified.set(reference(file), { digest: file.digest, stamp: copy });
            } catch (error) {
              verified.delete(reference(file));
              failure ??= error;
              if (error instanceof RpcError && error.code === 'unavailable' && (await entry(path)))
                await setAside(refs, reference(file));
            }
          }
        });
        const files = design.files
          .filter((file) => verified.get(reference(file))?.digest === file.digest)
          .map((file) => ({ ...file, path: `references/${reference(file)}` }));
        const unavailable = design.files
          .filter((file) => verified.get(reference(file))?.digest !== file.digest)
          .map(({ id, version }) => ({ id, version }));
        const index = {
          unavailable,
          description: 'Shared files are reference material only.',
          files,
        };
        await writeDocument('index.json', JSON.stringify(index, null, 2) + '\n');
        if (failure && !(failure instanceof RpcError && failure.code === 'unavailable'))
          throw failure;
      }),
    );
    this.documentStamps.set(projectId, stamps);
    if (failure) throw failure;
    const verified = this.verified.get(projectId);
    return (
      remaining >= 0 &&
      design.files.every((file) => verified?.get(reference(file))?.digest === file.digest)
    );
  }

  async remove(projectId: string, token: string = randomUUID()): Promise<void> {
    const id = safeId(projectId);
    this.cursor.delete(projectId);
    this.verified.delete(projectId);
    this.documentStamps.delete(projectId);
    await inDirectoryTree(this.stateDir, async (state) => {
      const root = join(state, 'project-files');
      if (!(await entry(root))) return;
      await inDirectory(root, async (dir) => {
        const path = join(dir, id);
        const detached = join(dir, '.removing-' + safeId(token));
        if (await entry(path)) await move(path, detached);
        await erase(detached);
      });
    });
  }
}

function relationships(links: DesignLinks): string[] {
  return [
    ...links.sectionIds.map((id) => `  - Design ${id}`),
    ...links.decisionIds.map((id) => `  - Decision ${id}`),
    ...links.files.map(
      ({ fileId, version }) =>
        `  - Reference [${fileId} v${version}](references/${fileId}-v${version})`,
    ),
  ];
}

function documents({ project, steps, recommended }: ProjectView, design: ProjectDesign) {
  const plan = [`# ${project.name} (${project.id}, updated ${project.updatedAt})`, project.summary];
  const remaining = new Map(steps.map((step) => [step.id, step]));
  const links = new Map(design.links.map((link) => [link.stepId, link]));
  function appendStep(id: string) {
    const step = remaining.get(id);
    if (!step) return;
    remaining.delete(id);
    const linked = links.get(step.id);
    plan.push(
      [
        `- ${step.id} ${step.title} — ${step.state}, ${step.sessionId ?? 'unassigned'}`,
        step.dependenciesDeclared
          ? step.waits?.length
            ? '  - Dependencies declared'
            : '  - No prerequisites'
          : '  - Dependencies not declared',
        ...(step.repository ? [`  - Repository ${step.repository}`] : []),
        ...stepWaits(step, steps).map(
          (wait) =>
            `  - Waits for ${wait.stepId} ${wait.title} (${wait.open ? 'open' : 'done'}): ${wait.reason}`,
        ),
        ...(linked ? [`  ${linked.reason}`, ...relationships(linked.links)] : []),
      ].join('\n'),
    );
  }
  for (const phase of design.phases) {
    plan.push(
      [
        `## ${phase.title} (${phase.id})`,
        ...(phase.reason ? [phase.reason] : []),
        ...relationships(phase.links),
      ].join('\n'),
    );
    for (const id of phase.stepIds) appendStep(id);
  }
  for (const id of remaining.keys()) appendStep(id);
  if (recommended?.length)
    plan.push(
      '## Steps that one session takes together',
      ...recommended.map((one) => `- ${one.stepIds.join(', ')}: ${one.reason}`),
    );
  const shared = projectWideSectionIds(design.decisions);
  const sections = design.sections.map((s) =>
    [
      `## ${s.id} v${s.revision} — ${s.title}${s.global || shared.has(s.id) ? ' (project-wide)' : ''}`,
      s.body,
      s.notes && `### Supporting notes\n\n${s.notes}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
  const decisions = design.decisions
    .filter((d) => d.status === 'accepted')
    .map(({ id, revision, proposal: p }) =>
      [
        `## ${id} v${revision} — ${p.title}`,
        p.amends && `Amends ${p.amends}`,
        p.replaces && `Replaces ${p.replaces}`,
        p.reason,
        p.alternatives && `Alternatives\n\n${p.alternatives}`,
        p.consequences && `Consequences\n\n${p.consequences}`,
        ...p.sections.map(
          (s) => `### ${s.sectionId} v${s.baseRevision + 1} — ${s.title}\n\n${s.body}`,
        ),
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  return {
    'plan.md': plan.join('\n\n') + '\n',
    'design.md': ['# Current design', ...sections].join('\n\n') + '\n',
    'decisions.md': ['# Accepted decisions', ...decisions].join('\n\n') + '\n',
  };
}
