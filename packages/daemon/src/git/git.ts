import { AsyncLocalStorage } from 'node:async_hooks';
import type { ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { DiffFile } from '@sessionhub/protocol';
import { shellQuote } from '@sessionhub/protocol/node';
import { makePrivateDir } from '../private-dir.ts';
import { matchFetchUrl } from '../hosts/links.ts';
import { pathFromGit, realPath } from '../fs/folders.ts';
import { readRegularFileAsync } from '../fs/regular-file.ts';
import { commandFor } from '../processes/command.ts';
import { spawnTree, stopTree } from '../processes/stop-tree.ts';

/**
 * Settings that keep the repository's own configuration from running commands: an agent
 * picks the folders, and their .git/config can name any program.
 */
const NO_REPO_COMMANDS = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'core.hooksPath=/dev/null',
];

/**
 * The environment of each git call. A partial clone fetches no missing object, because
 * that fetch runs with the repository's own transport settings. Replace refs do not
 * change what an object holds.
 */
function gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', ...extra };
}

/** The git processes that ran out of time and were killed. */
const timedOut = new WeakSet<ChildProcess>();

/** The error of a git call that ran out of time. */
export class GitTimeout extends Error {}

/** How long a git call may run before it is killed: a FIFO in the configuration blocks it. */
const GIT_TIMEOUT = 120_000;

const gitSignal = new AsyncLocalStorage<AbortSignal>();

/** Supplies the default abort signal for `runGit` calls within `work`. */
export function withGitSignal<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return gitSignal.run(signal, work);
}

/**
 * Throws when the signal of `withGitSignal` aborted. Call it before you keep an answer that came
 * from git: some functions give an empty answer, and no error, for a git call that was stopped.
 */
export function throwIfGitStopped(): void {
  gitSignal.getStore()?.throwIfAborted();
}

/**
 * Starts git. After `timeout` ms, git is killed with every helper that it started, such as
 * git-remote-https. A helper that outlives git is killed too, but not on Windows.
 */
function spawnGit(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeout = GIT_TIMEOUT,
  withInput = false,
): ChildProcess {
  const start = commandFor('git', args, { env });
  const child = spawnTree(start.command, start.args, {
    cwd,
    env,
    ...start.options,
    stdio: [withInput ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  const timer = setTimeout(() => {
    timedOut.add(child);
    stopTree(child);
  }, timeout);
  child.on('error', () => clearTimeout(timer));
  child.on('close', () => {
    clearTimeout(timer);
    stopTree(child);
  });
  return child;
}

/** Kills `child`, a git from `spawnGit`, when `signal` aborts before it ends. */
function stopOnAbort(child: ChildProcess, signal: AbortSignal | undefined): void {
  const stop = () => stopTree(child);
  signal?.addEventListener('abort', stop, { once: true });
  child.on('close', () => signal?.removeEventListener('abort', stop));
}

/**
 * Runs git and resolves with its output. Rejects when git fails, when its output is
 * longer than `maxBuffer` characters, or when the write of `input` fails, as it does
 * when git exits before it reads all of it. When `signal` aborts, it kills git and rejects.
 */
function runGit(
  args: string[],
  cwd: string,
  options: {
    env?: NodeJS.ProcessEnv;
    maxBuffer?: number;
    timeout?: number;
    input?: string;
    /** Exit codes other than 0 that count as success. */
    alsoSucceeds?: readonly number[];
    signal?: AbortSignal;
    /**
     * For NUL-separated output: keeps only the records that pass, as it reads them, so that
     * `maxBuffer` limits only the records that it keeps. Each kept record ends with a NUL.
     */
    keepRecord?: (record: string) => boolean;
  } = {},
): Promise<string> {
  const { env = gitEnv(), maxBuffer = 64 * 1024 * 1024, timeout, input } = options;
  const signal = options.signal ?? gitSignal.getStore();
  const keep = options.keepRecord;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error(`git ${args.join(' ')} was stopped`));
    const child = spawnGit(args, cwd, env, timeout, input !== undefined);
    let stdout = '';
    let pending = '';
    let stderr = '';
    let failure: Error | undefined;
    const stop = () => {
      failure ??= new Error(`git ${args.join(' ')} was stopped`);
      stopTree(child);
    };
    signal?.addEventListener('abort', stop, { once: true });
    child.on('close', () => signal?.removeEventListener('abort', stop));
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      if (keep) {
        const records = (pending + chunk).split('\0');
        pending = records.pop()!;
        for (const record of records) if (keep(record)) stdout += `${record}\0`;
      } else stdout += chunk;
      if (stdout.length > maxBuffer && !failure) {
        failure = new Error('git wrote more output than the limit');
        stopTree(child);
      }
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });
    if (input !== undefined) {
      child.stdin!.on('error', (error) => (failure ??= error));
      child.stdin!.end(input);
    }
    child.on('error', reject);
    child.on('close', (code) => {
      if (failure) reject(failure);
      else if (timedOut.has(child)) reject(new GitTimeout(`git ${args.join(' ')} timed out`));
      else if (code !== 0 && !options.alsoSucceeds?.includes(code ?? -1))
        reject(new Error(`git ${args.join(' ')} failed: ${stderr.trim()}`));
      else resolve(keep && pending && keep(pending) ? `${stdout}${pending}\0` : stdout);
    });
  });
}

/**
 * Runs git. After `timeout` ms it kills git and rejects with GitTimeout. When `signal`
 * aborts, it kills git and rejects.
 */
export async function git(
  cwd: string,
  args: string[],
  maxBuffer = 64 * 1024 * 1024,
  env: NodeJS.ProcessEnv = gitEnv(),
  timeout = GIT_TIMEOUT,
  signal?: AbortSignal,
): Promise<string> {
  return runGit([...NO_REPO_COMMANDS, ...args], cwd, { env, maxBuffer, timeout, signal });
}

/**
 * The configuration keys of `root` that match `pattern`, as [scope, key, value] in the
 * order git reads them. Empty when no key matches. Rejects when git exits with a code
 * other than 0 or 1, or times out.
 */
async function configEntries(
  root: string,
  pattern: string,
  timeout = GIT_TIMEOUT,
): Promise<string[][]> {
  // --get-regexp exits with 1 when no key matches.
  const out = await runGit(
    [...NO_REPO_COMMANDS, 'config', '--show-scope', '-z', '--get-regexp', pattern],
    root,
    { timeout, alsoSucceeds: [1] },
  );
  const fields = out.split('\0');
  const entries: string[][] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const line = fields[index + 1]!;
    const newline = line.indexOf('\n');
    entries.push([
      fields[index]!,
      newline === -1 ? line : line.slice(0, newline),
      newline === -1 ? '' : line.slice(newline + 1),
    ]);
  }
  return entries;
}

const TRUSTED_SCOPES = new Set(['system', 'global', 'command']);

/**
 * An environment that turns off each filter driver that the repository's own
 * configuration defines, so that a diff or a hash of the working tree runs none of its
 * programs. Filters of the user's global configuration, such as Git LFS, stay. Rejects
 * when git, as it lists the configuration, exits with a code other than 0 or 1, or
 * times out.
 */
export async function withoutRepoFilters(
  root: string,
  timeout = GIT_TIMEOUT,
): Promise<NodeJS.ProcessEnv> {
  const names = new Set(
    (await configEntries(root, '^filter\\.', timeout))
      .filter(([scope]) => !TRUSTED_SCOPES.has(scope!))
      .map(([, key]) => key!.slice('filter.'.length, key!.lastIndexOf('.'))),
  );
  const env = gitEnv();
  let count = Number(process.env.GIT_CONFIG_COUNT ?? 0) || 0;
  for (const name of names) {
    for (const [field, value] of [
      ['clean', ''],
      ['smudge', ''],
      ['process', ''],
      ['required', 'false'],
    ]) {
      env[`GIT_CONFIG_KEY_${count}`] = `filter.${name}.${field}`;
      env[`GIT_CONFIG_VALUE_${count}`] = value;
      count++;
    }
  }
  env.GIT_CONFIG_COUNT = String(count);
  return env;
}

/** The trimmed output of git, or null when git fails. */
export async function tryGit(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<string | null> {
  try {
    return (await git(cwd, args, undefined, env)).trim();
  } catch {
    return null;
  }
}

/**
 * The NUL-separated records of a `-z` output that `keep` passes, untrimmed, read as git
 * writes them. Rejects when git fails or after `timeout` ms.
 */
export async function gitRecords(
  cwd: string,
  args: string[],
  keep: (record: string) => boolean,
  timeout = GIT_TIMEOUT,
): Promise<string[]> {
  const output = await runGit([...NO_REPO_COMMANDS, ...args], cwd, {
    env: gitEnv(),
    timeout,
    keepRecord: keep,
  });
  return output.split('\0').filter(Boolean);
}

/** The NUL-separated entries of a `-z` output, untrimmed. Null when git fails. */
async function gitEntries(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<string[] | null> {
  try {
    return (await git(cwd, args, undefined, env)).split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/** The top folder of the git repository that holds `dir`, or null outside a repository. */
export async function repoRoot(dir: string): Promise<string | null> {
  try {
    // Only the newline that ends the output: a folder name can end with a space.
    const output = await git(dir, ['rev-parse', '--show-toplevel']);
    return pathFromGit(output.replace(/\r?\n$/, ''));
  } catch {
    return null;
  }
}

/**
 * `worktree` is the current checkout when it differs from `main`, or null otherwise.
 * For a git folder outside the checkout, `main` can be the git folder itself.
 * Null outside a repository.
 */
export async function repository(
  dir: string,
): Promise<{ main: string; worktree: string | null } | null> {
  const output = await tryGit(dir, [
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--git-common-dir',
  ]);
  const [top, common] = output?.split('\n').map((path) => pathFromGit(path)) ?? [];
  if (!top || !common) return null;
  // A bare repository has no ".git" folder: its common folder is the repository.
  const main = basename(common) === '.git' ? dirname(common) : common;
  return { main, worktree: top === main ? null : top };
}

/**
 * True when the top folder `dir` is a main checkout whose git folder is elsewhere, as after
 * `git init --separate-git-dir`. False for a linked worktree, a submodule, and a folder that
 * git cannot read.
 */
export async function isSeparateMainCheckout(dir: string): Promise<boolean> {
  const info = await checkoutInfo(dir);
  return !!info && !info.linked && !info.submodule;
}

async function checkoutInfo(dir: string) {
  const output = await tryGit(dir, [
    'rev-parse',
    '--path-format=absolute',
    '--git-dir',
    '--git-common-dir',
    '--show-superproject-working-tree',
  ]);
  const [gitDir, common, superproject] = output?.split('\n') ?? [];
  if (!gitDir || !common) return null;
  return { common: pathFromGit(common), linked: gitDir !== common, submodule: !!superproject };
}

/**
 * Repository paths for the sidebar and project, or null if the initial lookup fails.
 * When present, `submoduleGitDir` identifies a saved git folder the project can replace.
 */
export async function repositoryForGrouping(
  dir: string,
): Promise<{ main: string; worktree: string | null; submoduleGitDir?: string } | null> {
  const found = await repository(dir);
  if (!found?.worktree) return found;
  const info = await checkoutInfo(found.worktree);
  if (!info) return null;
  if (!info.linked) {
    const checkout = { main: found.worktree, worktree: null };
    return info.submodule && info.common === found.main
      ? { ...checkout, submoduleGitDir: info.common }
      : checkout;
  }
  if (info.common !== found.main) return found;
  const main = await repoRoot(info.common);
  if (!main) return found;
  const primary = await checkoutInfo(main);
  if (!primary?.submodule || primary.linked || primary.common !== info.common) return found;
  return { main, worktree: found.worktree, submoduleGitDir: info.common };
}

/** The default branch of the remote, such as `origin/main`, or a local main or master. */
export async function defaultBranch(root: string): Promise<string | null> {
  const remoteHead = await tryGit(root, [
    'symbolic-ref',
    '--quiet',
    '--short',
    'refs/remotes/origin/HEAD',
  ]);
  if (remoteHead) return remoteHead;
  for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
    // The full name, so that a tag called main is never taken for the branch.
    const ref = candidate.startsWith('origin/')
      ? `refs/remotes/${candidate}`
      : `refs/heads/${candidate}`;
    if (await tryGit(root, ['rev-parse', '--verify', '--quiet', ref])) return candidate;
  }
  return null;
}

/** The commit a diff starts from, and the branch it comes from. */
export interface Base {
  commit: string | null;
  /** Such as "origin/main". Null when the diff starts from HEAD. */
  ref: string | null;
  /**
   * What names the tip of that branch for git: a commit, or `ref`. Null when nothing
   * trustworthy has the tip, so no file counts as already on that branch.
   */
  tip: string | null;
  /** The mirror that holds `tip`, or null when `tip` is in the repository itself. */
  mirror: string | null;
}

/**
 * The commit the session's work starts from: the merge base of HEAD with `branch`, the
 * branch that its pull request merges into. The tip of `branch` comes first from the
 * mirror of `from.slug` in `from.mirrors`, or else from the refs of the repository.
 * Without either, the merge base with the default branch. On the base branch itself, that is HEAD, so the
 * diff shows the uncommitted work.
 */
export async function resolveBase(
  root: string,
  branch: string | null = null,
  from: { mirrors: string; slug: string } | null = null,
): Promise<Base> {
  // The refs of the repository are the agent's, so they never name the tip of a base
  // branch that the daemon fetches into a mirror.
  let trustRefs = true;
  if (branch && from) {
    trustRefs = false;
    const mirror = mirrorFor(from.mirrors, from.slug);
    const tip = mirror ? await mirroredTip(mirror, branch) : null;
    if (mirror && tip) {
      const commit = await git(
        root,
        ['merge-base', 'HEAD', tip],
        undefined,
        withObjects(join(mirror, 'objects')),
      ).then(
        (out) => out.trim(),
        () => null,
      );
      if (commit) return { commit, ref: `origin/${branch}`, tip, mirror };
    }
  }
  const candidates = branch ? [`origin/${branch}`, branch] : [];
  const fallback = await defaultBranch(root);
  if (fallback) candidates.push(fallback);
  for (const ref of candidates) {
    if (!(await tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))) continue;
    const commit = await tryGit(root, ['merge-base', 'HEAD', ref]);
    if (commit) return { commit, ref, tip: trustRefs ? ref : null, mirror: null };
  }
  return {
    commit: await tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    ref: null,
    tip: null,
    mirror: null,
  };
}

const DIFF_ARGS = [
  '--literal-pathspecs',
  'diff',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--submodule=short',
  '--ignore-submodules=dirty',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--find-renames',
];

export interface ChangedPath {
  path: string;
  oldPath: string | null;
  status: DiffFile['status'];
  /** The modes and object IDs on both sides. Git uses zero for an unstaged edit. */
  raw: string;
  unstagedGitlink?: boolean;
}

/** All tracked edits against the base. Restricting the paths here would lose rename sources. */
export function changedPaths(
  root: string,
  base: string,
  env: NodeJS.ProcessEnv,
): Promise<ChangedPath[]> {
  return rawChanges(root, [base], env);
}

/** The files that differ between the commits `from` and `to`. Empty when git fails. */
export function filesBetween(root: string, from: string, to: string): Promise<ChangedPath[]> {
  return rawChanges(root, [from, to]).catch(() => []);
}

async function rawChanges(
  root: string,
  revisions: string[],
  env?: NodeJS.ProcessEnv,
): Promise<ChangedPath[]> {
  const fields = (
    await git(
      root,
      [...DIFF_ARGS, '--raw', '--no-abbrev', '-z', ...revisions, '--'],
      undefined,
      env,
    )
  ).split('\0');
  const files: ChangedPath[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const raw = fields[i++]!;
    const kind = raw.slice(raw.lastIndexOf(' ') + 1)[0];
    const oldPath = kind === 'R' ? fields[i++]! : null;
    const path = fields[i++]!;
    const status =
      kind === 'R' ? 'renamed' : kind === 'D' ? 'deleted' : kind === 'A' ? 'added' : 'modified';
    const file: ChangedPath = { path, oldPath, status, raw };
    if (/^:\d{6} 160000 [0-9a-f]+ 0+ /.test(raw)) file.unstagedGitlink = true;
    files.push(file);
  }
  return files;
}

export type DiffCounts = Pick<DiffFile, 'additions' | 'deletions' | 'binary'>;

/** Counts for literal paths from changedPaths. Include both sides of each rename. */
export async function diffCounts(
  root: string,
  base: string,
  paths: string[],
  env: NodeJS.ProcessEnv,
): Promise<Map<string, DiffCounts>> {
  const fields = (
    await git(root, [...DIFF_ARGS, '--numstat', '-z', base, '--', ...paths], undefined, env)
  ).split('\0');
  const counts = new Map<string, DiffCounts>();
  for (let i = 0; i < fields.length - 1; i++) {
    const row = fields[i]!;
    const first = row.indexOf('\t');
    const second = row.indexOf('\t', first + 1);
    // A rename has two NUL-delimited paths after an empty name.
    let path = row.slice(second + 1);
    if (!path) {
      i += 2;
      path = fields[i]!;
    }
    const binary = row.startsWith('-');
    counts.set(path, {
      binary,
      additions: binary ? 0 : Number(row.slice(0, first)),
      deletions: binary ? 0 : Number(row.slice(first + 1, second)),
    });
  }
  return counts;
}

/** The most text of one file's diff that the Changes view shows. */
export const MAX_FILE_DIFF = 8 * 1024 * 1024;
const MAX_DIFF = 64 * 1024 * 1024;

/** A file whose hunks the text of a diff leaves out, by its position among the files. */
export type TooLarge = Pick<DiffFile, 'additions' | 'deletions'> & { index: number };

/**
 * The unified diff of the working tree against `commit`, with renames found. The options
 * keep the user's git settings (quoted paths, other prefixes, an external diff program,
 * text conversion) out of the output, so `parseDiff` can read it. When the hunks of a
 * file's diff are longer than `MAX_FILE_DIFF` characters, or would make the text longer
 * than 64 Mi characters in all, the text keeps only that file's header lines, and
 * `tooLarge` has an entry for the file.
 */
export function diffText(
  root: string,
  commit: string,
  paths?: string[],
): Promise<{ text: string; tooLarge: TooLarge[] }> {
  return diffRevisions(root, [commit], paths ? { paths } : {});
}

/**
 * The unified diff from the commit `from` to the commit `to`, as diffText gives it. It reads
 * no working tree or index, also not their `.gitattributes`, so edits and checkouts in any
 * worktree do not change it. Where git is 2.41 or later, the `.gitattributes` of `to` apply.
 * With `options.attrSource` false, the result is as with a git older than 2.41.
 */
export async function diffCommitsText(
  root: string,
  from: string,
  to: string,
  options: { attrSource?: boolean } = {},
): Promise<{ text: string; tooLarge: TooLarge[] }> {
  if (options.attrSource ?? (await gitTakesAttrSource()))
    return diffRevisions(root, [from, to], { args: [`--attr-source=${to}`] });
  const gitDir = await git(root, ['rev-parse', '--absolute-git-dir']);
  // An empty work tree and index, so that git finds no .gitattributes in either. Git also
  // reads the .gitattributes of the folder that it runs in.
  const empty = mkdtempSync(join(tmpdir(), 'sessionhub-no-attributes-'));
  try {
    return await diffRevisions(root, [from, to], {
      args: ['--git-dir', gitDir.trim(), '--work-tree', empty],
      env: { GIT_INDEX_FILE: join(empty, 'index') },
      cwd: empty,
    });
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
}

let attrSource: Promise<boolean> | null = null;

/** True when the git on the PATH takes `--attr-source`. */
function gitTakesAttrSource(): Promise<boolean> {
  // The answer stays for the life of the daemon, so the signal of one caller must not stop the call.
  attrSource ??= gitSignal.exit(() =>
    tryGit(tmpdir(), ['--version']).then((output) => takesAttrSource(output ?? '')),
  );
  return attrSource;
}

/** True when `version`, the output of `git --version`, is git 2.41 or later, which takes `--attr-source`. */
export function takesAttrSource(version: string): boolean {
  const [, major = '0', minor = '0'] = /(\d+)\.(\d+)/.exec(version) ?? [];
  return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 41);
}

async function diffRevisions(
  root: string,
  revisions: string[],
  context: { args?: string[]; env?: Record<string, string>; cwd?: string; paths?: string[] } = {},
): Promise<{ text: string; tooLarge: TooLarge[] }> {
  const args = [
    ...NO_REPO_COMMANDS,
    ...(context.args ?? []),
    '-c',
    'core.quotePath=false',
    '-c',
    'diff.suppressBlankEmpty=false',
    ...DIFF_ARGS,
    '-U3',
    ...revisions,
    '--',
    ...(context.paths ?? []),
  ];
  const env = { ...(await withoutRepoFilters(root)), ...context.env };
  const parts: string[] = [];
  const tooLarge: TooLarge[] = [];
  let total = 0;
  let index = -1;
  let header = '';
  let body: string[] = [];
  let bodyLength = 0;
  let additions = 0;
  let deletions = 0;
  let inBody = false;
  let over = false;
  const finishFile = () => {
    if (index < 0) return;
    if (over || (inBody && total + header.length + bodyLength > MAX_DIFF)) {
      parts.push(header);
      tooLarge.push({ index, additions, deletions });
      total += header.length;
    } else {
      parts.push(header, ...body);
      total += header.length + bodyLength;
    }
  };
  const addLine = (line: string) => {
    if (line.startsWith('diff --git ')) {
      finishFile();
      index++;
      header = line;
      body = [];
      bodyLength = 0;
      additions = 0;
      deletions = 0;
      inBody = false;
      over = false;
      return;
    }
    if (index < 0) return;
    if (!inBody && line.startsWith('@@')) inBody = true;
    if (!inBody) {
      header += line;
      return;
    }
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
    if (over) return;
    bodyLength += line.length;
    if (bodyLength > MAX_FILE_DIFF) {
      over = true;
      body = [];
    } else body.push(line);
  };
  const signal = gitSignal.getStore();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('git diff was stopped'));
    const child = spawnGit(args, context.cwd ?? root, env);
    stopOnAbort(child, signal);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    // A line longer than one file's limit is dropped up to its end, so memory stays bounded.
    let skipping = false;
    let stderr = '';
    const take = (chunk: string) => {
      rest += chunk;
      let start = 0;
      let newline;
      while ((newline = rest.indexOf('\n', start)) !== -1) {
        if (skipping) skipping = false;
        else addLine(rest.slice(start, newline + 1));
        start = newline + 1;
      }
      rest = rest.slice(start);
      if (rest.length > MAX_FILE_DIFF) {
        if (!skipping) addLine(rest);
        rest = '';
        skipping = true;
      }
    };
    child.stdout!.on('data', (chunk: Buffer) => take(decoder.write(chunk)));
    child.stderr!.on('data', (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      take(decoder.end());
      if (rest && !skipping) addLine(rest);
      finishFile();
      if (signal?.aborted) reject(new Error('git diff was stopped'));
      else if (code === 0) resolve({ text: parts.join(''), tooLarge });
      else reject(new Error(`git diff failed: ${stderr.trim()}`));
    });
  });
}

/** The branch that HEAD is on, or null for a detached HEAD. */
export function currentBranch(root: string): Promise<string | null> {
  return tryGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
}

/** A branch name that is safe to put in a refspec: no colon, no "..", no leading dash. */
const BRANCH = /^(?!-)(?!.*\.\.)[\w./-]+$/;

/**
 * The bare repository in `mirrors` that holds the fetched branches of the code host
 * repository `slug`, such as "acme/widgets". Null when `slug` names no repository.
 */
function mirrorFor(mirrors: string, slug: string): string | null {
  const match = /^([\w.-]+)\/([\w.-]+)$/.exec(slug);
  if (!match || [match[1], match[2]].some((part) => part === '.' || part === '..')) return null;
  return join(mirrors, match[1]!.toLowerCase(), `${match[2]!.toLowerCase()}.git`);
}

/** An environment for git in the mirror `mirror`, with no path of another repository. */
function mirrorEnv(mirror: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = gitEnv({ GIT_DIR: mirror, ...extra });
  for (const name of [
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    delete env[name];
  return env;
}

/** An environment in which git also reads the objects of the mirror folder `objects`. */
function withObjects(objects: string, env = gitEnv()): NodeJS.ProcessEnv {
  // Git splits the variable at colons unless the entry is quoted.
  const quoted = `"${objects.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  return { ...env, GIT_ALTERNATE_OBJECT_DIRECTORIES: quoted };
}

/** The tip of `branch` in `mirror`, or null when no fetch put the branch there. */
async function mirroredTip(mirror: string, branch: string): Promise<string | null> {
  if (!BRANCH.test(branch) || !existsSync(mirror)) return null;
  try {
    const tip = await git(
      mirror,
      ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`],
      undefined,
      mirrorEnv(mirror),
    );
    return tip.trim();
  } catch {
    return null;
  }
}

/**
 * What a fetch did: `skipped` when the folder cannot fetch, `failed` when a fetch failed
 * or the mirror waits after a timeout.
 */
export type FetchResult = 'fetched' | 'skipped' | 'failed';

/** The fetch that runs in each mirror, so that two fetches into one mirror wait in turn. */
const mirrorQueues = new Map<string, Promise<unknown>>();

/** When each mirror whose last fetch timed out may fetch again, and how long it waited. */
const backoff = new Map<string, { until: number; wait: number }>();
const FIRST_BACKOFF = 60_000;
const MAX_BACKOFF = 30 * 60_000;

/**
 * Fetches `branch` of the code host repository `slug` into its mirror in `mirrors`. The
 * repository at `root` gives only the URL of its origin, which must be one plain HTTPS or
 * SSH URL of `slug` on a known code host, and git writes nothing into it. After a fetch that timed
 * out, the mirror fetches nothing for up to 30 minutes.
 */
export async function fetchBranch(
  root: string,
  branch: string,
  mirrors: string,
  slug: string,
): Promise<FetchResult> {
  if (!BRANCH.test(branch)) return 'skipped';
  const urls = (await tryGit(root, ['remote', 'get-url', '--all', 'origin']))?.split('\n');
  if (urls?.length !== 1) return 'skipped';
  const url = urls[0]!;
  const mirror = mirrorFor(mirrors, slug);
  if (!mirror || matchFetchUrl(url)?.slug !== slug.toLowerCase()) return 'skipped';
  return queueMirrorFetch(mirror, () => fetchIntoMirror(mirrors, mirror, url, branch));
}

async function queueMirrorFetch(
  mirror: string,
  fetch: () => Promise<FetchResult>,
): Promise<FetchResult> {
  if ((backoff.get(mirror)?.until ?? 0) > Date.now()) return 'failed';
  const run = (mirrorQueues.get(mirror) ?? Promise.resolve()).then(
    async (): Promise<FetchResult> => {
      if ((backoff.get(mirror)?.until ?? 0) > Date.now()) return 'failed';
      try {
        const result = await fetch();
        if (result === 'fetched') backoff.delete(mirror);
        return result;
      } catch (error) {
        if (error instanceof GitTimeout) {
          const wait = Math.min((backoff.get(mirror)?.wait ?? FIRST_BACKOFF / 2) * 2, MAX_BACKOFF);
          backoff.set(mirror, { until: Date.now() + wait, wait });
        }
        return 'failed';
      }
    },
  );
  mirrorQueues.set(mirror, run);
  try {
    return await run;
  } finally {
    if (mirrorQueues.get(mirror) === run) mirrorQueues.delete(mirror);
  }
}

/** Removes the temporary files and the locks that a killed fetch or gc leaves in `mirror`. */
function removeLeftovers(mirror: string): void {
  const objects = join(mirror, 'objects');
  const remove = (dir: string, prefix: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names)
      if (name.startsWith(prefix)) rmSync(join(dir, name), { recursive: true, force: true });
  };
  remove(join(objects, 'pack'), 'tmp_');
  remove(join(objects, 'pack'), '.tmp-');
  rmSync(join(mirror, 'packed-refs.lock'), { force: true });
  const locks = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) locks(path);
      else if (entry.name.endsWith('.lock')) rmSync(path, { force: true });
    }
  };
  locks(join(mirror, 'refs'));
  let folders: string[] = [];
  try {
    folders = readdirSync(objects).filter((name) => /^[0-9a-f]{2}$/.test(name));
  } catch {
    // No objects yet.
  }
  for (const folder of folders) remove(join(objects, folder), 'tmp_obj_');
}

/**
 * Fetches the refspecs `refspecs` from the remote `origin` into the bare repository `gitDir`,
 * whose configuration sessionhub wrote, with `env` from mirrorEnv.
 * Git reads no configuration of another repository, so it runs only the user's own
 * programs. Allows HTTPS and SSH, and local paths with `allowFile`, asks for no password,
 * and starts no gc. Rejects when the fetch fails, and with a GitTimeout after `timeout` ms.
 */
async function fetchWithOwnConfig(
  gitDir: string,
  env: NodeJS.ProcessEnv,
  refspecs: string[],
  options: { timeout: number; filter?: string; allowFile?: boolean; blobs?: string[] },
): Promise<void> {
  const configuredSsh = await git(gitDir, ['config', '--get', 'core.sshCommand'], undefined, env)
    .then((out) => out.trim())
    .catch(() => '');
  const ssh: string[] = [];
  if (!env.GIT_SSH_COMMAND && !configuredSsh) {
    // Git ranks core.sshCommand above GIT_SSH, and GIT_SSH_COMMAND above both.
    if (env.GIT_SSH) env.GIT_SSH_COMMAND = shellQuote(env.GIT_SSH);
    else ssh.push('-c', 'core.sshCommand=ssh -o BatchMode=yes');
  }
  await runGit(
    [
      ...NO_REPO_COMMANDS,
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.https.allow=always',
      '-c',
      'protocol.ssh.allow=always',
      ...(options.allowFile ? ['-c', 'protocol.file.allow=always'] : []),
      ...ssh,
      '-c',
      'core.askPass=',
      '-c',
      'gc.auto=0',
      '-c',
      'maintenance.auto=false',
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-recurse-submodules',
      ...(options.filter ? [`--filter=${options.filter}`] : []),
      ...(options.blobs ? ['--stdin', '--no-write-fetch-head'] : []),
      'origin',
      ...refspecs,
    ],
    gitDir,
    {
      env,
      timeout: options.timeout,
      ...(options.blobs ? { input: options.blobs.join('\n') + '\n' } : {}),
    },
  );
}

/** The refspec that fetches `branch` of origin into `refs/remotes/origin/<branch>`. */
function branchRefspec(branch: string): string {
  return `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
}

async function fetchIntoMirror(
  mirrors: string,
  mirror: string,
  url: string,
  branch: string,
): Promise<FetchResult> {
  makePrivateDir(mirrors);
  mkdirSync(dirname(mirror), { recursive: true, mode: 0o700 });
  // A second init only completes what a first one left undone.
  await git(mirrors, ['init', '-q', '--bare', '--template=', '--object-format=sha1', mirror]);
  // Only this daemon writes here, and fetches into one mirror wait in turn.
  removeLeftovers(mirror);
  const env = mirrorEnv(mirror, { GIT_TERMINAL_PROMPT: '0' });
  const config = async (key: string, value: string) =>
    git(mirror, ['config', key, value], undefined, env);
  // The branch fetch leaves file contents remote. Done can request individual blobs.
  await config('core.repositoryformatversion', '1');
  await config('extensions.partialClone', 'origin');
  await config('remote.origin.url', url);
  await config('remote.origin.promisor', 'true');
  await config('remote.origin.partialclonefilter', 'blob:none');
  const first = (await mirroredTip(mirror, branch)) === null;
  await fetchWithOwnConfig(mirror, env, [branchRefspec(branch)], {
    timeout: first ? 10 * 60_000 : 60_000,
    filter: 'blob:none',
  });
  await git(mirror, ['-c', 'gc.autoDetach=false', 'gc', '--auto', '--quiet'], undefined, env).catch(
    () => {},
  );
  return 'fetched';
}

async function fetchMissingBlobs(
  root: string,
  mirror: string,
  hashes: string[],
  env: NodeJS.ProcessEnv,
) {
  await queueMirrorFetch(mirror, async () => {
    const checked = await runGit(
      [...NO_REPO_COMMANDS, 'cat-file', '--batch-check=%(objectname)'],
      root,
      {
        env,
        input: [...new Set(hashes)].join('\n') + '\n',
      },
    );
    const blobs = checked.split('\n').flatMap((line) => {
      const match = /^([0-9a-f]{40}) missing$/.exec(line);
      return match ? [match[1]!] : [];
    });
    if (!blobs.length) return 'skipped';
    const fetchEnv = mirrorEnv(mirror, { GIT_TERMINAL_PROMPT: '0' });
    const origin = await tryGit(
      mirror,
      ['config', '--local', '--get-all', 'remote.origin.url'],
      fetchEnv,
    );
    const repo = origin && matchFetchUrl(origin);
    if (!repo || mirrorFor(dirname(dirname(mirror)), repo.slug) !== mirror) return 'skipped';
    removeLeftovers(mirror);
    await fetchWithOwnConfig(mirror, fetchEnv, [], { timeout: 20000, blobs });
    return 'fetched';
  });
}

export interface LandedCandidate {
  path: string;
  oldPath?: string | null | undefined;
  status: string;
}

async function treeEntries(
  cwd: string,
  revision: string,
  paths: string[],
  env?: NodeJS.ProcessEnv,
) {
  const hashes = new Map<string, string>();
  const modes = new Map<string, string>();
  for (let index = 0; index < paths.length; index += 500) {
    const entries = await gitEntries(
      cwd,
      ['--literal-pathspecs', 'ls-tree', '-z', revision, '--', ...paths.slice(index, index + 500)],
      env,
    );
    if (entries === null) throw new Error('Cannot read the tree of ' + revision);
    for (const entry of entries) {
      const tab = entry.indexOf('\t');
      const [mode, type, hash] = entry.slice(0, tab).split(' ');
      if (type === 'tree') continue;
      if (tab > 0 && hash) hashes.set(entry.slice(tab + 1), hash);
      if (tab > 0 && mode) modes.set(entry.slice(tab + 1), mode);
    }
  }

  return { hashes, modes };
}

/**
 * Files matching `ref` in mode and content, or absent for deletions. An unreadable target
 * gives an empty set unless `requireTarget`. With `since`, later first-parent states count,
 * including partial text matches for committed edits with the same path and mode.
 * For a clean checkout, `committed` reads modes and object IDs from HEAD, including gitlinks.
 * When comparing work after a squash merge, pass the merged PR head as `afterSquash`.
 * Pass the actual merge commit as `since` to check its text too and exclude earlier states.
 */
export async function filesOnRef(
  root: string,
  ref: string,
  files: LandedCandidate[],
  mirror: string | null = null,
  since: string | null = null,
  {
    committed = false,
    afterSquash = null,
    requireTarget = false,
  }: { committed?: boolean; afterSquash?: string | null; requireTarget?: boolean } = {},
): Promise<Set<string>> {
  const landed = new Set<string>();
  if (files.length === 0) return landed;
  if (
    afterSquash &&
    (!since ||
      !/^[0-9a-f]{40,64}$/.test(since) ||
      (await tryGit(
        mirror ?? root,
        ['merge-base', since, ref],
        mirror ? mirrorEnv(mirror) : undefined,
      )) !== since)
  )
    return landed;
  const paths = [
    ...new Set(files.flatMap((file) => [file.path, ...(file.oldPath ? [file.oldPath] : [])])),
  ];
  const target = await treeEntries(
    mirror ?? root,
    ref,
    paths,
    mirror ? mirrorEnv(mirror) : undefined,
  ).catch((error) => {
    if (requireTarget) throw error;
    return null;
  });
  if (!target) return landed;
  const { hashes: onRef, modes: modeOnRef } = target;
  const { hashes: working, modes: modeHere } = committed
    ? await treeEntries(root, 'HEAD', paths)
    : { hashes: new Map<string, string>(), modes: new Map<string, string>() };
  const regular: string[] = [];
  for (const file of committed ? [] : files) {
    if (file.status === 'deleted') continue;
    const full = join(root, file.path);
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isFile()) {
      regular.push(file.path);
      modeHere.set(file.path, stat.mode & 0o100 ? '100755' : '100644');
    } else if (stat.isSymbolicLink()) {
      modeHere.set(file.path, '120000');
      const hash = onRef.get(file.path);
      if (hash) working.set(file.path, blobHash(readlinkSync(full, 'buffer'), hash.length));
    }
  }
  const indexModes =
    regular.length && (await tryGit(root, ['config', '--bool', 'core.filemode'])) === 'false';
  const indexLinks =
    regular.length && (await tryGit(root, ['config', '--bool', 'core.symlinks'])) === 'false';
  if (indexModes || indexLinks) {
    for (let index = 0; index < regular.length; index += 500) {
      const entries = await gitRecords(
        root,
        [
          '--literal-pathspecs',
          'ls-files',
          '--stage',
          '-z',
          '--',
          ...regular.slice(index, index + 500),
        ],
        () => true,
      );
      for (const entry of entries) {
        const mode = entry.slice(0, 6);
        if (
          (indexModes && (mode === '100644' || mode === '100755')) ||
          (indexLinks && mode === '120000')
        )
          modeHere.set(entry.slice(entry.indexOf('\t') + 1), mode);
      }
    }
  }
  const env = committed || regular.length > 0 ? await withoutRepoFilters(root) : undefined;
  for (const [mode, paths] of Map.groupBy(regular, (path) =>
    modeHere.get(path) === '120000' ? 'link' : 'file',
  )) {
    const filters = mode === 'link' ? ['--no-filters'] : [];
    for (let index = 0; index < paths.length; index += 500) {
      const chunk = paths.slice(index, index + 500);
      const hashes = (await git(root, ['hash-object', ...filters, '--', ...chunk], undefined, env))
        .trim()
        .split('\n');
      chunk.forEach((path, offset) => working.set(path, hashes[offset]!));
    }
  }
  const pending: LandedCandidate[] = [];
  const present = new Set(
    files.filter((file) => file.status !== 'deleted').map((file) => file.path),
  );
  for (const file of files) {
    // Git splits a type change into a deletion and an addition. Only the replacement counts.
    if (file.status === 'deleted' && present.has(file.path)) continue;
    if (file.oldPath && file.oldPath !== file.path && onRef.has(file.oldPath)) continue;
    const same =
      file.status === 'deleted'
        ? !onRef.has(file.path)
        : working.has(file.path) &&
          modeHere.get(file.path) === modeOnRef.get(file.path) &&
          working.get(file.path) === onRef.get(file.path);
    if (same) landed.add(file.path);
    else if (file.status === 'deleted' || working.has(file.path)) pending.push(file);
  }
  if (since && pending.length > 0 && (afterSquash || since !== ref)) {
    const history = await statesSince(mirror ?? root, since, ref, pending, mirror);
    const atMerge =
      afterSquash && since !== ref
        ? await treeEntries(
            mirror ?? root,
            since,
            pending.map((file) => file.path),
            mirror ? mirrorEnv(mirror) : undefined,
          )
        : null;
    for (const file of pending) {
      const want =
        file.status === 'deleted'
          ? DELETED
          : `${modeHere.get(file.path)} ${working.get(file.path)}`;
      const atMergeState = atMerge?.hashes.has(file.path)
        ? `${atMerge.modes.get(file.path)} ${atMerge.hashes.get(file.path)}`
        : DELETED;
      if ((atMerge && atMergeState === want) || history.get(file.path)?.has(want))
        landed.add(file.path);
    }
    const readEnv = mirror ? withObjects(join(mirror, 'objects'), env) : env;
    const tracked = afterSquash
      ? await treeEntries(
          root,
          afterSquash,
          pending.map((file) => file.path),
          readEnv,
        )
      : null;
    // If the target still has the original blob, merging a different edit cannot
    // leave its text unchanged. Look up all originals in one tree read.
    const original =
      tracked ??
      (await treeEntries(
        root,
        since,
        pending.filter((file) => file.status === 'modified').map((file) => file.path),
        readEnv,
      ));
    const candidates: { file: LandedCandidate; hash: string }[] = [];
    const historical: typeof candidates = [];
    for (const file of pending) {
      if (landed.has(file.path) || file.status !== 'modified') continue;
      if (file.oldPath && file.oldPath !== file.path) continue;
      const mode = modeHere.get(file.path);
      if (!mode?.startsWith('100')) continue;
      if (
        tracked?.modes.get(file.path) === mode &&
        tracked.hashes.get(file.path) === working.get(file.path)
      )
        continue;
      const hashes = new Set<string>();
      for (const tree of [target, atMerge]) {
        if (tree?.modes.get(file.path) !== mode) continue;
        const hash = tree.hashes.get(file.path);
        if (hash && hash !== original.hashes.get(file.path)) hashes.add(hash);
      }
      for (const hash of hashes) candidates.push({ file, hash });
      if (!committed) continue;
      for (const state of history.get(file.path) ?? []) {
        const [pastMode, hash] = state.split(' ');
        if (
          pastMode === mode &&
          hash &&
          !hashes.has(hash) &&
          hash !== original.hashes.get(file.path)
        )
          historical.push({ file, hash });
      }
    }
    const converts = !committed && candidates.length > 0;
    const settings = converts ? await configEntries(root, '^core\\.(autocrlf|eol)$') : [];
    const attributes = await diffAttributes(
      root,
      converts ? [...new Set(candidates.map(({ file }) => file.path))] : [],
    );
    for (const batch of [candidates, historical]) {
      const remaining = batch.filter(({ file }) => !landed.has(file.path));
      if (committed && mirror && readEnv && remaining.length)
        await fetchMissingBlobs(
          root,
          mirror,
          remaining.map(({ hash }) => hash),
          readEnv,
        );
      for (const { file, hash } of remaining) {
        if (landed.has(file.path)) continue;
        const attrs = attributes.get(file.path);
        if (
          await holdsChange({
            root,
            path: file.path,
            base: original.hashes.get(file.path),
            theirs: hash,
            env: readEnv,
            ...(committed
              ? { committed: working.get(file.path) }
              : { conversion: [settings, [...(attrs ?? [])]], filtered: hasFilter(attrs) }),
          })
        )
          landed.add(file.path);
      }
    }
  }
  return landed;
}

/** Whether the attributes of a file name a filter program that converts it. */
function hasFilter(attributes: Map<string, string> | undefined): boolean {
  return !['unspecified', 'unset'].includes(attributes?.get('filter') ?? 'unspecified');
}

interface HeldQuestion {
  root: string;
  path: string;
  /** The blob that the work started from. */
  base: string | undefined;
  /** The blob that can hold the work. */
  theirs: string;
  /** Turns off repository filters, and includes the mirror objects for a mirrored tip. */
  env: NodeJS.ProcessEnv | undefined;
  /** The blob of committed work. Without it, the file in the checkout is the work. */
  committed?: string | undefined;
  /** What decides how a checkout converts a blob, such as its line endings. */
  conversion?: unknown;
  /** A filter program converts the file. */
  filtered?: boolean;
}

/** Worktrees of one repository ask the same question about each file that they share. */
const heldAnswers = new Map<string, Promise<boolean | null>>();
const MAX_HELD_ANSWERS = 16_384;

/**
 * True when merging the work into `theirs` leaves its text unchanged. For a file in the
 * checkout, both blobs get the checkout conversions first. False when git cannot tell. An
 * answer is kept for the same contents, except that one and the answer for a filtered file.
 */
async function holdsChange(question: HeldQuestion): Promise<boolean> {
  const { root, path, base, theirs, committed, conversion, filtered } = question;
  if (!base) return false;
  let work: Buffer | null = null;
  if (!committed) {
    const file = await readRegularFileAsync(join(root, path), MAX_FILE_DIFF);
    if (!file || file.truncated) return false;
    work = file.bytes;
  }
  // The output of a filter program can change with files that git does not know.
  if (filtered) return (await compareHeld(question, base, work).catch(() => null)) ?? false;
  const content = committed ?? createHash('sha256').update(work!).digest('base64');
  const key = JSON.stringify([path, base, theirs, !!committed, content, conversion]);
  const shared = heldAnswers.get(key);
  // Another checkout can fail for a reason of its own, so its failure is no answer here.
  const known = shared && (await shared);
  if (known != null) return known;
  const answer = compareHeld(question, base, work).catch(() => null);
  heldAnswers.set(key, answer);
  if (heldAnswers.size > MAX_HELD_ANSWERS) heldAnswers.delete(heldAnswers.keys().next().value!);
  const held = await answer;
  if (held === null && heldAnswers.get(key) === answer) heldAnswers.delete(key);
  return held ?? false;
}

/** The answer of `holdsChange`, or null when git fails. */
async function compareHeld(
  { root, path, theirs, env, committed }: HeldQuestion,
  base: string,
  work: Buffer | null,
): Promise<boolean | null> {
  const read = (object: string) =>
    gitBytes(
      root,
      committed
        ? ['cat-file', 'blob', object]
        : ['cat-file', '--filters', `--path=${path}`, object],
      env,
    );
  const from = await read(base);
  const target = await read(theirs);
  const ours = work ?? (await read(committed!));
  if (!from || !target || !ours) return null;
  if ([from, target, ours].some((bytes) => bytes.includes(0))) return false;
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-merge-'));
  try {
    writeFileSync(join(dir, 'base'), from);
    writeFileSync(join(dir, 'theirs'), target);
    writeFileSync(join(dir, 'ours'), ours);
    const merged = await gitBytes(
      dir,
      ['merge-file', '-p', '-q', 'theirs', 'base', 'ours'],
      undefined,
      MERGE_CONFLICTS,
    );
    return merged && merged.equals(target);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `git merge-file` exits with the number of conflicts, up to this many. */
const MERGE_CONFLICTS = 127;

/**
 * The output of git as bytes. Null when git fails, exits with a code above `maxCode`,
 * writes more than MAX_FILE_DIFF bytes, or is stopped by the signal of `withGitSignal`.
 */
function gitBytes(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = gitEnv(),
  maxCode = 0,
): Promise<Buffer | null> {
  const signal = gitSignal.getStore();
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(null);
    const child = spawnGit([...NO_REPO_COMMANDS, ...args], cwd, env);
    stopOnAbort(child, signal);
    const chunks: Buffer[] = [];
    let length = 0;
    child.stdout!.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > MAX_FILE_DIFF) stopTree(child);
      else chunks.push(chunk);
    });
    child.stderr!.resume();
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      // On Windows, a killed git exits with 1, which `maxCode` can allow.
      const ended = code !== null && code <= maxCode && !signal?.aborted;
      resolve(ended && length <= MAX_FILE_DIFF ? Buffer.concat(chunks) : null);
    });
  });
}

/**
 * The id of the text that comes out when the change from the blob `base` to the blob `theirs`
 * merges into the blob `ours`. Null when the two changes conflict or touch, and for a
 * blob that is binary, unreadable or of more than MAX_FILE_DIFF bytes. Rejects when no temporary
 * file can be written.
 */
export async function mergedBlob(
  root: string,
  blobs: { base: string; ours: string; theirs: string },
): Promise<string | null> {
  const contents: Buffer[] = [];
  for (const id of [blobs.ours, blobs.base, blobs.theirs]) {
    const content = await gitBytes(root, ['cat-file', 'blob', id]);
    if (!content) return null;
    contents.push(content);
  }
  let folder: string | null = null;
  try {
    const dir = (folder = mkdtempSync(join(tmpdir(), 'sessionhub-merge-')));
    const files = ['ours', 'base', 'theirs'].map((name) => join(dir, name));
    files.forEach((file, index) => writeFileSync(file, contents[index]!, { mode: 0o600 }));
    const merged = await gitBytes(dir, ['merge-file', '-p', '--quiet', ...files]);
    return merged && blobHash(merged, blobs.ours.length);
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

const DELETED = 'deleted';

/**
 * For each path, the modes and object IDs that the first-parent commits of `ref` after `since` gave it,
 * with DELETED for a commit that deleted it. Empty when git cannot read the range.
 */
async function statesSince(
  cwd: string,
  since: string,
  ref: string,
  files: LandedCandidate[],
  mirror: string | null,
): Promise<Map<string, Set<string>>> {
  const states = new Map<string, Set<string>>();
  for (let index = 0; index < files.length; index += 500) {
    const paths = files.slice(index, index + 500).map((file) => file.path);
    const entries = await gitEntries(
      cwd,
      [
        '--literal-pathspecs',
        'log',
        '--first-parent',
        '-m',
        '--no-renames',
        '--raw',
        '--no-abbrev',
        '-z',
        '--format=',
        `${since}..${ref}`,
        '--',
        ...paths,
      ],
      mirror ? mirrorEnv(mirror) : undefined,
    );
    if (entries === null) return states;
    for (let at = 0; at + 1 < entries.length; at += 2) {
      // A raw entry is ":<old mode> <new mode> <old id> <new id> <status>", then the path.
      const fields = entries[at]!.trim().split(' ');
      const status = fields[4];
      const blob = fields[3];
      const path = entries[at + 1]!;
      if (!status || !blob) continue;
      const set = states.get(path) ?? new Set<string>();
      set.add(status.startsWith('D') ? DELETED : `${fields[1]} ${blob}`);
      states.set(path, set);
    }
  }
  return states;
}

/** The git object id of a blob, for a repository whose ids have `length` hex digits. */
function blobHash(content: Buffer, length: number): string {
  const hash = createHash(length === 64 ? 'sha256' : 'sha1');
  hash.update(`blob ${content.length}\0`);
  hash.update(content);
  return hash.digest('hex');
}

/**
 * Runs git with `input` on stdin. Rejects when git fails or when the write of `input`
 * fails, as it does when git exits before it reads all of it.
 */
function gitWithInput(cwd: string, args: string[], input: string): Promise<string> {
  return runGit([...NO_REPO_COMMANDS, ...args], cwd, { input });
}

/** The commit of HEAD in `root`. Null when git fails or the repository has no commit. */
export function headCommit(root: string): Promise<string | null> {
  return tryGit(root, ['rev-parse', '--verify', '-q', 'HEAD']);
}

/**
 * The commit of HEAD in `root`. Rejects when git fails, when the repository has no
 * commit, or after `timeout` ms.
 */
export async function headCommitOrFail(root: string, timeout = GIT_TIMEOUT): Promise<string> {
  return (await git(root, ['rev-parse', '--verify', 'HEAD'], undefined, undefined, timeout)).trim();
}

/** A commit, with the first line of its message and the time in ms. */
export interface CommitLine {
  oid: string;
  subject: string;
  at: number;
}

/** The commits that `head` has and `base` has not, newest first. Rejects when git fails. */
export async function commitsBetween(
  root: string,
  base: string,
  head: string,
): Promise<CommitLine[]> {
  const out = await git(root, ['log', '--format=%H %ct %s', `${base}..${head}`]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [oid = '', seconds = '', ...subject] = line.split(' ');
      return { oid, subject: subject.join(' '), at: Number(seconds) * 1000 };
    });
}

/**
 * The files of the commits that HEAD of `root` has and `commit` has not, or with a null
 * `commit` all commits of HEAD, leaving out commits that a remote branch holds and commits
 * made before `since` (ms). So a pull, a rebase on a remote branch or a checkout of one
 * adds no files. Empty when git fails.
 */
export async function filesCommittedSince(
  root: string,
  commit: string | null,
  since: number,
): Promise<string[]> {
  const after = `--since=@${Math.floor(since / 1000)}`;
  const entries = await gitEntries(root, [
    'log',
    '--format=',
    '--name-only',
    '-z',
    after,
    commit ? `${commit}..HEAD` : 'HEAD',
    '--not',
    '--remotes',
    '--',
  ]);
  return [...new Set((entries ?? []).map((entry) => entry.replace(/^\n+/, '')).filter(Boolean))];
}

/**
 * The files of `root` with changes that are not committed, staged or not, and the
 * untracked files that git does not ignore. A submodule counts only when its commit
 * changed. Runs no filter program of the repository's own configuration or of a
 * submodule's. Empty when git fails.
 */
export function uncommittedFiles(root: string): Promise<string[]> {
  return uncommittedFilesOrFail(root).catch(() => []);
}

/** The files that uncommittedFiles lists. Rejects when git fails or after about twice `timeout` ms. */
export async function uncommittedFilesOrFail(
  root: string,
  timeout = GIT_TIMEOUT,
): Promise<string[]> {
  const env = await withoutRepoFilters(root, timeout);
  // A status refresh can rewrite a clean index while Worktrees checks it for changes.
  env.GIT_OPTIONAL_LOCKS = '0';
  const output = await git(
    root,
    // Git reads the files of a submodule with the submodule's own filters.
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=dirty'],
    undefined,
    env,
    timeout,
  );
  const entries = output.split('\0').filter(Boolean);
  const files: string[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    files.push(entry.slice(3));
    // A rename or a copy is followed by the path that it came from.
    if (/^[RC]|^.[RC]/.test(entry)) index++;
  }
  return files;
}

/**
 * The untracked files of `root` that git ignores, relative to `root`. Without `inside`, a
 * folder that git ignores as a whole is one entry that ends in "/", and git does not look
 * into it. With `inside`, a folder relative to `root`, every such file in that folder is an
 * entry of its own. Throws when git fails.
 */
export async function ignoredFiles(root: string, inside: string | null = null): Promise<string[]> {
  const args = ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'];
  const out = await git(
    root,
    inside === null ? [...args, '--directory'] : ['--literal-pathspecs', ...args, '--', inside],
  );
  return out.split('\0').filter(Boolean);
}

/**
 * Which of `paths`, relative to the worktree `root`, git ignores there. Throws when git
 * fails.
 */
export async function ignoredIn(root: string, paths: readonly string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  // check-ignore exits with 1 when it ignores none of the paths.
  const out = await runGit([...NO_REPO_COMMANDS, 'check-ignore', '--stdin', '-z'], root, {
    input: paths.map((path) => `${path}\0`).join(''),
    alsoSucceeds: [1],
  });
  return out.split('\0').filter(Boolean);
}

/**
 * True when git accepts `name` as the name of a branch. A leading "-" is refused too, so
 * that the name never reads as an option.
 */
async function isBranchName(name: string): Promise<boolean> {
  if (name.startsWith('-')) return false;
  try {
    // check-ref-format reads no repository, so no configuration of one applies.
    await runGit(['check-ref-format', `refs/heads/${name}`], tmpdir());
    return true;
  } catch {
    return false;
  }
}

/** The last fetch from origin of each repository, by the real path of its common git folder. */
const originFetches = new Map<string, Promise<unknown>>();

/**
 * Runs `work` with the time left of `timeoutMs`, after the earlier fetches from origin of the
 * repository of `root` end. Null when git cannot read the repository, or no time is left.
 */
async function inOriginTurn<T>(
  root: string,
  timeoutMs: number,
  work: (left: number) => Promise<T | null>,
): Promise<T | null> {
  const common = await tryGit(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common) return null;
  let key: string;
  try {
    key = realPath(common);
  } catch {
    return null;
  }
  const before = originFetches.get(key) ?? Promise.resolve();
  const deadline = Date.now() + timeoutMs;
  const next = async () => {
    const left = deadline - Date.now();
    return left > 0 ? work(left) : null;
  };
  const run = before.then(next, next);
  originFetches.set(key, run);
  try {
    return await run;
  } finally {
    if (originFetches.get(key) === run) originFetches.delete(key);
  }
}

/**
 * Fetches `branch` from the remote `origin` of `root`, sets `origin/<branch>` of `root` to
 * it unless another git moved that ref during the fetch, and returns its commit. The
 * configuration of `root` runs no program. Writes no FETCH_HEAD and asks for no password.
 * Null when the fetch fails or takes longer than `timeoutMs`.
 */
export async function fetchFromOrigin(
  root: string,
  branch: string,
  timeoutMs: number,
): Promise<string | null> {
  if (!(await isBranchName(branch))) return null;
  return inOriginTurn(root, timeoutMs, async (left) => {
    const ref = `refs/remotes/origin/${branch}`;
    const published = await tryGit(root, ['rev-parse', '--verify', '--quiet', ref]);
    const fetched = await fetchIntoScratch(root, [branchRefspec(branch)], [ref], [ref], left);
    const tip = fetched?.[0];
    if (!tip) return null;
    await moveRef(root, ref, tip, published);
    return tip;
  });
}

/**
 * Fetches the head of the pull request `number` and the branch `baseBranch` from the remote
 * `origin` of `root`, with the safety rules of fetchFromOrigin, and sets `origin/<baseBranch>`
 * of `root` as fetchFromOrigin does. The head can come from a fork: no branch of origin needs
 * to hold it. The objects land in `root`, but no ref of `root` names the head: pin it before
 * git can prune it. Null when the fetch fails, takes longer than `timeoutMs`, or origin has no
 * such pull request.
 */
export async function fetchPullRequest(
  root: string,
  number: number,
  baseBranch: string,
  timeoutMs: number,
): Promise<{ head: string; baseTip: string } | null> {
  if (!Number.isSafeInteger(number) || number <= 0 || !(await isBranchName(baseBranch)))
    return null;
  return inOriginTurn(root, timeoutMs, async (left) => {
    const baseRef = `refs/remotes/origin/${baseBranch}`;
    const headRef = `refs/pull/${number}/head`;
    const published = await tryGit(root, ['rev-parse', '--verify', '--quiet', baseRef]);
    const fetched = await fetchIntoScratch(
      root,
      [`+${headRef}:${headRef}`, branchRefspec(baseBranch)],
      [headRef, baseRef],
      [baseRef],
      left,
    );
    if (!fetched) return null;
    const [head, baseTip] = fetched as [string, string];
    await moveRef(root, baseRef, baseTip, published);
    return { head, baseTip };
  });
}

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** True for a full commit id, in SHA-1 or SHA-256, which git reads as nothing else. */
export function isCommitId(value: string): boolean {
  return COMMIT_ID.test(value);
}

/** True when the repository of `root` has the commit `commit`. */
export async function hasCommit(root: string, commit: string): Promise<boolean> {
  if (!isCommitId(commit)) return false;
  return (await tryGit(root, ['cat-file', '-e', `${commit}^{commit}`])) !== null;
}

/**
 * The commits `commits`, full commit ids, each one after its ancestors. Commits that are not
 * related go by commit time, the oldest first. Empty when git fails.
 */
export async function oldestFirst(root: string, commits: string[]): Promise<string[]> {
  if (commits.length === 0) return [];
  // Without the history before the first of them, the walk stays short.
  const base = await tryGit(root, ['merge-base', '--octopus', ...commits]);
  const walk = ['rev-list', '--date-order', ...commits, ...(base ? [`^${base}`] : []), '--'];
  const newestFirst = await tryGit(root, walk);
  if (newestFirst === null) return [];
  const wanted = new Set(commits);
  return [...newestFirst.split('\n'), base ?? ''].filter((id) => wanted.has(id)).reverse();
}

/**
 * Makes sure that the repository of `root` has each commit of `commits`, full commit ids, and
 * fetches by id from the remote `origin` the ones it lacks, with the safety rules of
 * fetchFromOrigin. Sets no ref: pin a commit before git can prune it. False when a value is
 * no full commit id, or when the fetch fails or takes longer than `timeoutMs`.
 */
export async function fetchCommits(
  root: string,
  commits: string[],
  timeoutMs: number,
): Promise<boolean> {
  if (!commits.every(isCommitId)) return false;
  const missing: string[] = [];
  for (const commit of commits) if (!(await hasCommit(root, commit))) missing.push(commit);
  if (missing.length === 0) return true;
  const refs = missing.map((_, index) => `refs/fetched/${index}`);
  const fetched = await inOriginTurn(root, timeoutMs, (left) =>
    fetchIntoScratch(
      root,
      missing.map((commit, index) => `${commit}:${refs[index]}`),
      refs,
      [],
      left,
    ),
  );
  return fetched !== null && fetched.every((commit, index) => commit === missing[index]);
}

/**
 * Sets `ref` of `root` to `tip`, only when it still holds `published` (null: no such ref).
 * Another git that moved the ref in between keeps its value.
 */
async function moveRef(root: string, ref: string, tip: string, published: string | null) {
  await tryGit(root, ['update-ref', ref, tip, published || '0'.repeat(tip.length)]);
}

/**
 * Fetches `refspecs` from the first URL of origin of `root` into a new scratch repository
 * whose configuration sessionhub wrote, and that writes its objects into `root`. Returns the
 * commit of each ref of `read` in the scratch repository. `haves` are refs of `root` whose
 * commits the fetch need not send. Null on any failure.
 */
async function fetchIntoScratch(
  root: string,
  refspecs: string[],
  read: string[],
  haves: string[],
  timeoutMs: number,
): Promise<string[] | null> {
  // Git fetches from the first URL of a remote, and `config --get` gives the last.
  const raw = (await tryGit(root, ['config', '--get-all', 'remote.origin.url']))?.split('\n')[0];
  const facts = await tryGit(root, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
    '--show-object-format',
  ]);
  const [common, format] = facts?.split('\n') ?? [];
  if (!raw || !common || !format) return null;
  // A URL without a scheme or a host is a path, relative to the main checkout.
  const url = /^[a-z][a-z0-9+.-]*:\/\/|^[^/]+:/i.test(raw) ? raw : resolve(root, raw);
  const scratch = mkdtempSync(join(tmpdir(), 'sessionhub-fetch-'));
  try {
    await git(scratch, ['init', '-q', '--bare', '--template=', `--object-format=${format}`, '.']);
    const env = mirrorEnv(scratch, { GIT_TERMINAL_PROMPT: '0' });
    env.GIT_OBJECT_DIRECTORY = join(common, 'objects');
    await git(scratch, ['config', 'remote.origin.url', url], undefined, env);
    // The commits that root has already, so that the fetch sends only what is new.
    for (const [index, have] of [...haves, 'HEAD'].entries()) {
      const commit = await tryGit(root, ['rev-parse', '--verify', '--quiet', `${have}^{commit}`]);
      if (commit) await git(scratch, ['update-ref', `refs/haves/${index}`, commit], undefined, env);
    }
    await fetchWithOwnConfig(scratch, env, refspecs, { timeout: timeoutMs, allowFile: true });
    const commits: string[] = [];
    for (const ref of read)
      commits.push((await git(scratch, ['rev-parse', '--verify', ref], undefined, env)).trim());
    return commits;
  } catch {
    return null;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function untrackedFiles(root: string): Promise<string[]> {
  return (await gitEntries(root, ['ls-files', '--others', '--exclude-standard', '-z'])) ?? [];
}

/** Which of `paths` are files (or symlinks) in the tree of `ref`. Empty when git fails. */
export async function filesAt(root: string, ref: string, paths: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < paths.length; start += 500) {
    const entries = await gitEntries(root, [
      '--literal-pathspecs',
      'ls-tree',
      '-z',
      ref,
      '--',
      ...paths.slice(start, start + 500),
    ]);
    for (const entry of entries ?? []) {
      const tab = entry.indexOf('\t');
      if (entry.split(' ')[1] === 'blob') found.add(entry.slice(tab + 1));
    }
  }
  return found;
}

/** Every file that git tracks or would add, relative to the root. */
export async function repoFiles(root: string): Promise<string[]> {
  return (
    (await gitEntries(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])) ?? []
  );
}

export async function diffAttributes(
  root: string,
  paths: string[],
): Promise<Map<string, Map<string, string>>> {
  const values = new Map<string, Map<string, string>>();
  if (!paths.length) return values;
  const raw = await gitWithInput(
    root,
    [
      'check-attr',
      '-z',
      '--stdin',
      'diff',
      'text',
      'crlf',
      'eol',
      'filter',
      'working-tree-encoding',
      'ident',
      'linguist-generated',
    ],
    paths.join('\0') + '\0',
  );
  const fields = raw.split('\0');
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const path = fields[i]!;
    const attrs = values.get(path) ?? new Map<string, string>();
    attrs.set(fields[i + 1]!, fields[i + 2]!);
    values.set(path, attrs);
  }
  return values;
}

/** Paths that `.gitattributes` marks as generated. */
export async function generatedByAttributes(root: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  let out: string;
  try {
    out = await gitWithInput(
      root,
      ['check-attr', '-z', '--stdin', 'linguist-generated'],
      paths.join('\0') + '\0',
    );
  } catch {
    return new Set();
  }
  const generated = new Set<string>();
  const fields = out.split('\0');
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] === 'true' || fields[i + 2] === 'set') generated.add(fields[i]!);
  }
  return generated;
}

/**
 * The URL that git fetches `origin` from, as the configuration holds it, before an `insteadOf`
 * rewrite. Null without an `origin`.
 */
export async function configuredOrigin(root: string): Promise<string | null> {
  const urls = await tryGit(root, ['config', '--get-all', 'remote.origin.url']);
  return urls?.split('\n')[0] || null;
}

export function remoteUrl(root: string): Promise<string | null> {
  return tryGit(root, ['remote', 'get-url', 'origin']);
}

/** Points `ref` of the repository of `root` at `commit`. */
export async function pinCommit(root: string, ref: string, commit: string): Promise<void> {
  await git(root, ['update-ref', ref, commit]);
}

/** Deletes each ref whose name starts with `prefix`, such as `refs/sessionhub/reviews/<id>/`. */
export async function unpinCommits(root: string, prefix: string): Promise<void> {
  const refs = await git(root, ['for-each-ref', '--format=%(refname)', prefix]);
  for (const ref of refs.split('\n').filter(Boolean)) await git(root, ['update-ref', '-d', ref]);
}

/** The best common ancestor of the commits `a` and `b`, or null when they have none. */
export function mergeBase(root: string, a: string, b: string): Promise<string | null> {
  return tryGit(root, ['merge-base', a, b]);
}

/**
 * At most the first `maxBytes` bytes of the file at `path` in the commit `commit`, as UTF-8,
 * or null when git cannot read it, such as for a path that the commit does not have. Git
 * stops once it wrote that many bytes, so a large file costs no more than a small one.
 */
export function showFilePrefix(
  root: string,
  commit: string,
  path: string,
  maxBytes: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawnGit(
      [...NO_REPO_COMMANDS, 'cat-file', 'blob', `${commit}:${path}`],
      root,
      gitEnv(),
    );
    const chunks: Buffer[] = [];
    let length = 0;
    let enough = false;
    child.stdout!.on('data', (chunk: Buffer) => {
      if (enough) return;
      chunks.push(chunk);
      length += chunk.length;
      if (length >= maxBytes) {
        enough = true;
        stopTree(child);
      }
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) =>
      resolve(
        enough || code === 0 ? Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8') : null,
      ),
    );
  });
}

/**
 * The bytes of the file at `path` in the commit `commit`. Null when git cannot read it, or when
 * it has more than MAX_FILE_DIFF bytes.
 */
export function fileInCommit(root: string, commit: string, path: string): Promise<Buffer | null> {
  return gitBytes(root, ['cat-file', 'blob', `${commit}:${path}`]);
}

export async function showFile(root: string, ref: string, path: string): Promise<string | null> {
  try {
    return await git(root, ['show', `${ref}:${path}`]);
  } catch {
    return null;
  }
}

/**
 * The folder `folder` or the nearest folder above it that holds a `.git` entry, or null
 * when none does.
 */
export function gitEntryAbove(folder: string): string | null {
  for (let current = folder; ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return current;
    if (dirname(current) === current) return null;
  }
}
