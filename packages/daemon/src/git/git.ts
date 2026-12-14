import { execFile, spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from './run.ts';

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
 * that fetch runs with the repository's own transport settings.
 */
function gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, GIT_NO_LAZY_FETCH: '1', ...extra };
}

/** How long a git call may run before it is killed: a FIFO in the configuration blocks it. */
const GIT_TIMEOUT = 120_000;

export async function git(
  cwd: string,
  args: string[],
  maxBuffer = 64 * 1024 * 1024,
  env: NodeJS.ProcessEnv = gitEnv(),
): Promise<string> {
  const { stdout } = await run('git', [...NO_REPO_COMMANDS, ...args], {
    cwd,
    maxBuffer,
    encoding: 'utf8',
    env,
    timeout: GIT_TIMEOUT,
  });
  return stdout;
}

/**
 * The configuration keys of `root` that match `pattern`, as [scope, key, value] in the
 * order git reads them. Empty when no key matches.
 */
async function configEntries(root: string, pattern: string): Promise<string[][]> {
  let out: string;
  try {
    out = await git(root, ['config', '--show-scope', '-z', '--get-regexp', pattern]);
  } catch {
    return [];
  }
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
 * programs. Filters of the user's global configuration, such as Git LFS, stay.
 */
async function withoutRepoFilters(root: string): Promise<NodeJS.ProcessEnv> {
  const names = new Set(
    (await configEntries(root, '^filter\\.'))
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

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await git(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** The NUL-separated entries of a `-z` output, untrimmed. Null when git fails. */
async function gitEntries(cwd: string, args: string[]): Promise<string[] | null> {
  try {
    return (await git(cwd, args)).split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/** The top folder of the git repository that holds `dir`, or null outside a repository. */
export function repoRoot(dir: string): Promise<string | null> {
  return tryGit(dir, ['rev-parse', '--show-toplevel']);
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
    if (await tryGit(root, ['rev-parse', '--verify', '--quiet', candidate])) return candidate;
  }
  return null;
}

/** The commit a diff starts from, and the branch it comes from. */
export interface Base {
  commit: string | null;
  /** Such as "origin/main". Null when the diff starts from HEAD. */
  ref: string | null;
}

/**
 * The commit the session's work starts from: the merge base of HEAD with `branch`, the
 * branch that its pull request merges into, when that branch exists here. Otherwise the
 * merge base with the default branch. On the base branch itself, that is HEAD, so the diff
 * shows the uncommitted work.
 */
export async function resolveBase(root: string, branch: string | null = null): Promise<Base> {
  const candidates = branch ? [`origin/${branch}`, branch] : [];
  const fallback = await defaultBranch(root);
  if (fallback) candidates.push(fallback);
  for (const ref of candidates) {
    if (!(await tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))) continue;
    const commit = await tryGit(root, ['merge-base', 'HEAD', ref]);
    if (commit) return { commit, ref };
  }
  return { commit: await tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']), ref: null };
}

/** The most text of one file's diff that the Changes view shows. */
export const MAX_FILE_DIFF = 8 * 1024 * 1024;
const MAX_DIFF = 64 * 1024 * 1024;

/**
 * The unified diff of the working tree against `commit`, with renames found. The options
 * keep the user's git settings (quoted paths, other prefixes, an external diff program,
 * text conversion) out of the output, so `parseDiff` can read it. When the hunks of a
 * file's diff are longer than `MAX_FILE_DIFF` characters, or would make the text longer
 * than 64 Mi characters in all, the text keeps only that file's header lines, and
 * `tooLarge` holds the file's position among the files of the diff.
 */
export async function diffText(
  root: string,
  commit: string,
): Promise<{ text: string; tooLarge: number[] }> {
  const args = [
    ...NO_REPO_COMMANDS,
    '-c',
    'core.quotePath=false',
    '-c',
    'diff.suppressBlankEmpty=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--submodule=short',
    '--ignore-submodules=dirty',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--find-renames',
    '-U3',
    commit,
  ];
  const env = await withoutRepoFilters(root);
  const parts: string[] = [];
  const tooLarge: number[] = [];
  let total = 0;
  let index = -1;
  let header = '';
  let body: string[] = [];
  let bodyLength = 0;
  let inBody = false;
  let over = false;
  const finishFile = () => {
    if (index < 0) return;
    if (over || total + header.length + bodyLength > MAX_DIFF) {
      parts.push(header);
      tooLarge.push(index);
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
    if (over) return;
    bodyLength += line.length;
    if (bodyLength > MAX_FILE_DIFF) {
      over = true;
      body = [];
    } else body.push(line);
  };
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_TIMEOUT,
    });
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
        addLine(rest);
        rest = '';
        skipping = true;
      }
    };
    child.stdout.on('data', (chunk: Buffer) => take(decoder.write(chunk)));
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      take(decoder.end());
      if (rest && !skipping) addLine(rest);
      finishFile();
      if (code === 0) resolve({ text: parts.join(''), tooLarge });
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

/** An HTTPS or SSH URL of a repository on github.com. */
const GITHUB_FETCH_URL =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/)[\w.-]+\/[\w.-]+?(?:\.git)?\/?$/;

/**
 * The keys that a repository's own configuration may hold for a fetch: none of them runs
 * a program or sends the fetch, and its credentials, somewhere else.
 */
const FETCH_SAFE_KEY = new RegExp(
  '^(?:' +
    [
      'core\\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol)',
      'remote\\.origin\\.(?:url|fetch)',
      'branch\\..+\\.(?:remote|merge|rebase|pushremote|description|vscode-merge-base)',
      'submodule\\..+\\.(?:url|active)',
      '(?:user|pull|init)\\.[^.]+',
      'extensions\\.(?:worktreeconfig|objectformat|refstorage)',
      'lfs\\.repositoryformatversion',
    ].join('|') +
    ')$',
);

/** Why the repository's own configuration makes a fetch unsafe, or null when it does not. */
async function unsafeForFetch(root: string): Promise<string | null> {
  for (const scope of ['--local', '--worktree']) {
    const entries = await gitEntries(root, ['config', '--list', '-z', scope]);
    if (entries === null) return 'its configuration cannot be read';
    const key = entries.map((entry) => entry.split('\n')[0]!).find((k) => !FETCH_SAFE_KEY.test(k));
    if (key) return `its configuration sets ${key}`;
  }
  const alternates = await tryGit(root, ['rev-parse', '--git-path', 'objects/info/alternates']);
  if (alternates === null || existsSync(resolve(root, alternates)))
    return 'it borrows objects from another repository';
  return null;
}

/** The repositories whose refused fetch is already in the log. */
const refusedFetches = new Set<string>();

/**
 * Updates `origin/<branch>` from the remote, without prompts: a fetch that needs a
 * password fails instead of waiting. Returns false when the fetch fails, and fetches
 * nothing unless origin is one HTTPS or SSH URL on github.com and the repository's own
 * configuration holds only keys that cannot run a program or redirect the fetch.
 */
export async function fetchBranch(root: string, branch: string): Promise<boolean> {
  if (!BRANCH.test(branch)) return false;
  const urls = (await tryGit(root, ['remote', 'get-url', '--all', 'origin']))?.split('\n');
  if (urls?.length !== 1 || !GITHUB_FETCH_URL.test(urls[0]!)) return false;
  const unsafe = await unsafeForFetch(root);
  if (unsafe) {
    if (!refusedFetches.has(root)) {
      refusedFetches.add(root);
      console.warn(`sessionhub: no fetch of the base branch in ${root}: ${unsafe}`);
    }
    return false;
  }
  // The ssh command and the credential helpers run programs, so only the user's own
  // configuration may name them.
  const trusted = (
    await configEntries(root, '^core\\.sshcommand$|^credential\\.(.*\\.)?helper$')
  ).filter(([scope, key]) => TRUSTED_SCOPES.has(scope!) && !key!.includes('='));
  // A GIT_SSH or GIT_SSH_COMMAND of the user wins over the default command.
  const ssh =
    trusted.findLast(([, key]) => key === 'core.sshcommand')?.[2] ??
    (process.env.GIT_SSH || process.env.GIT_SSH_COMMAND ? null : 'ssh -o BatchMode=yes');
  const helpers = trusted
    .filter(([, key]) => key !== 'core.sshcommand')
    .flatMap(([, key, value]) => ['-c', `${key}=${value}`]);
  try {
    await run(
      'git',
      [
        ...NO_REPO_COMMANDS,
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.https.allow=always',
        '-c',
        'protocol.ssh.allow=always',
        ...(ssh === null ? [] : ['-c', `core.sshCommand=${ssh}`]),
        '-c',
        'core.alternateRefsCommand=',
        '-c',
        'core.askPass=',
        '-c',
        'credential.helper=',
        ...helpers,
        '-c',
        'gc.auto=0',
        '-c',
        'maintenance.auto=false',
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-recurse-submodules',
        'origin',
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      ],
      { cwd: root, timeout: 60_000, env: gitEnv({ GIT_TERMINAL_PROMPT: '0' }) },
    );
    return true;
  } catch {
    return false;
  }
}

export interface LandedCandidate {
  path: string;
  oldPath?: string | null | undefined;
  status: string;
}

/**
 * The changed files whose state in the working tree `ref` already has: the same content,
 * or, for a deleted file, no file. This finds work that reached the base branch in another
 * way, such as a squash merge of an earlier pull request. Empty when git cannot read `ref`.
 */
export async function filesOnRef(
  root: string,
  ref: string,
  files: LandedCandidate[],
): Promise<Set<string>> {
  const landed = new Set<string>();
  if (files.length === 0) return landed;
  const paths = [
    ...new Set(files.flatMap((file) => [file.path, ...(file.oldPath ? [file.oldPath] : [])])),
  ];
  const onRef = new Map<string, string>();
  for (let index = 0; index < paths.length; index += 500) {
    const entries = await gitEntries(root, [
      '--literal-pathspecs',
      'ls-tree',
      '-z',
      ref,
      '--',
      ...paths.slice(index, index + 500),
    ]);
    if (entries === null) return landed;
    for (const entry of entries) {
      const tab = entry.indexOf('\t');
      const hash = entry.slice(0, tab).split(' ')[2];
      if (tab > 0 && hash) onRef.set(entry.slice(tab + 1), hash);
    }
  }
  const working = new Map<string, string>();
  const regular: string[] = [];
  for (const file of files) {
    if (file.status === 'deleted') continue;
    const full = join(root, file.path);
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isFile()) regular.push(file.path);
    else if (stat.isSymbolicLink()) {
      const hash = onRef.get(file.path);
      if (hash) working.set(file.path, blobHash(readlinkSync(full, 'buffer'), hash.length));
    }
  }
  const env = regular.length > 0 ? await withoutRepoFilters(root) : undefined;
  for (let index = 0; index < regular.length; index += 500) {
    const chunk = regular.slice(index, index + 500);
    const hashes = (await git(root, ['hash-object', '--', ...chunk], undefined, env))
      .trim()
      .split('\n');
    chunk.forEach((path, offset) => working.set(path, hashes[offset]!));
  }
  for (const file of files) {
    if (file.oldPath && file.oldPath !== file.path && onRef.has(file.oldPath)) continue;
    const same =
      file.status === 'deleted'
        ? !onRef.has(file.path)
        : working.has(file.path) && working.get(file.path) === onRef.get(file.path);
    if (same) landed.add(file.path);
  }
  return landed;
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
  return new Promise((resolve, reject) => {
    let inputError: Error | undefined;
    const child = execFile(
      'git',
      [...NO_REPO_COMMANDS, ...args],
      { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', env: gitEnv(), timeout: GIT_TIMEOUT },
      (error, stdout) => {
        const failure = error ?? inputError;
        if (failure) reject(failure);
        else resolve(stdout);
      },
    );
    child.stdin?.on('error', (error) => (inputError = error));
    child.stdin?.end(input);
  });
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

export function remoteUrl(root: string): Promise<string | null> {
  return tryGit(root, ['remote', 'get-url', 'origin']);
}

/** `owner/repo` of a GitHub remote URL, for SSH and HTTPS remotes. */
export function githubSlug(url: string | null): string | null {
  if (!url) return null;
  const match = url.match(/(?:^|@|\/\/)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

export async function showFile(root: string, ref: string, path: string): Promise<string | null> {
  try {
    return await git(root, ['show', `${ref}:${path}`]);
  } catch {
    return null;
  }
}
