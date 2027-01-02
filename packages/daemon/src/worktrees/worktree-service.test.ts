import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { defaultConfig, type PullRequestStatus } from '@sessionhub/protocol';
import { describe, expect, it, vi } from 'vitest';
import { memoryStore, quietNotifier, reviewRecord, sessionRecord } from '../../test/helpers.ts';
import * as gitCommands from '../git/git.ts';
import * as processes from '../processes/stop-tree.ts';
import { MARKER_FILE } from './hooks.ts';
import { testRepo } from './test-repo.ts';
import { WorktreeService } from './worktree-service.ts';
import { GithubHost } from '../hosts/github/github-host.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { waitFor } from '../../test/review-daemon.ts';

vi.mock(import('node:fs'), async (original) => ({ ...(await original()) }));

const PR_URL = 'https://github.com/acme/widgets/pull/12';

function status(patch: Partial<PullRequestStatus>): PullRequestStatus {
  return {
    state: 'open',
    reviewDecision: null,
    checks: { passed: 0, failed: 0, pending: 0 },
    unresolvedThreads: 0,
    fetchedAt: 1,
    baseRefName: 'main',
    headRefName: 'feat/a',
    headRefOid: null,
    ...patch,
  } as PullRequestStatus;
}

/**
 * A repository with a GitHub origin and the worktree feat-a on the branch feat/a, made by
 * the session "s", and a service for it. `folders` are the current folders of processes.
 */
function setup(
  options: {
    checkGeminiUse?: (folder: string) => Promise<() => boolean>;
    graphql?: (query: string) => Promise<unknown>;
    folders?: (worktree: string) => string[];
  } = {},
) {
  const { home, dir, git } = testRepo();
  git(dir, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const worktree = join(home, 'feat-a');
  git(dir, 'worktree', 'add', '-q', worktree, '-b', 'feat/a');
  writeFileSync(join(dir, '.git/worktrees/feat-a', MARKER_FILE), 's\n');
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 's', cwd: dir }));
  const graphql = vi.fn(options.graphql ?? (async () => ({})));
  const pollPullRequests = vi.fn();
  const dropDone = vi.fn();
  const config = defaultConfig();
  const notifier = quietNotifier();
  const service = new WorktreeService({
    store,
    notifier,
    config: () => config,
    hosts: new HostRegistry([new GithubHost(graphql)]),
    env: process.env,
    sessions: {
      checkGeminiUse: async (folder) => {
        const inUse = await options.checkGeminiUse?.(folder);
        return {
          connected: undefined,
          inUse: () => inUse?.() ?? false,
          [Symbol.asyncDispose]: async () => {},
        };
      },
      isWorktreeReserved: () => false,
      holdForRemoval: () => ({ [Symbol.dispose]() {} }),
    },
    pollPullRequests,
    dropDone,
    processFolders: async () => options.folders?.(worktree) ?? [],
  });
  const session = () => store.getSession('s')!;
  /** Commits a change in the worktree and records it as pushed to origin. */
  const pushCommit = () => {
    writeFileSync(join(worktree, 'a.txt'), `${Math.random()}\n`);
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'a');
    git(worktree, 'update-ref', 'refs/remotes/origin/feat/a', 'HEAD');
    return git(worktree, 'rev-parse', 'HEAD');
  };
  const trackPr = (pr: Partial<PullRequestStatus>, url = PR_URL) => {
    const { id } = store.addArtifact('s', { kind: 'pr', title: '#12', url });
    store.setPullRequest(id, 'Add a', status(pr));
  };
  return {
    dropDone,
    home,
    dir,
    git,
    worktree,
    store,
    service,
    notifier,
    session,
    graphql,
    pollPullRequests,
    config,
    pushCommit,
    trackPr,
  };
}

describe('WorktreeService.list', () => {
  it('lists the worktree that the session made and adds it to its folders', async () => {
    const { home, dir, git, worktree, service, session } = setup();
    git(dir, 'worktree', 'add', '-q', join(home, 'not-ours'), '-b', 'other');
    const list = await service.list(session());
    expect(list).toEqual([
      expect.objectContaining({
        path: worktree,
        name: 'feat-a',
        branch: 'feat/a',
        repo: 'widgets',
        sessionId: 's',
        state: 'no_pr',
        pullRequest: null,
      }),
    ]);
    expect(session().workspaces).toEqual([worktree]);
  });

  it("lists a child session's worktree and a worktree that a session works in", async () => {
    const { home, dir, git, store, service, session } = setup();
    store.insertSession(sessionRecord({ id: 'child', cwd: join(home, 'feat-a'), parentId: 's' }));
    git(dir, 'worktree', 'add', '-q', join(home, 'declared'), '-b', 'declared');
    git(dir, 'worktree', 'add', '-q', join(home, 'by-child'), '-b', 'by-child');
    writeFileSync(join(dir, '.git/worktrees/by-child', MARKER_FILE), 'child\n');
    store.updateSession('s', { workspaces: [join(home, 'declared')] });
    const list = await service.list(session());
    expect(list.map((item) => [item.name, item.sessionId]).sort()).toEqual([
      ['by-child', 'child'],
      ['declared', 's'],
      ['feat-a', 's'],
    ]);
  });

  it('claims only the worktrees of the session itself when asked for its own', async () => {
    const { store, service, session } = setup();
    const other = testRepo();
    const made = join(other.home, 'by-child');
    other.git(other.dir, 'worktree', 'add', '-q', made, '-b', 'by-child');
    writeFileSync(join(other.dir, '.git/worktrees/by-child', MARKER_FILE), 'child\n');
    store.insertSession(sessionRecord({ id: 'child', cwd: other.dir, parentId: 's' }));
    await service.claim(session(), true);
    expect(store.getSession('child')!.workspaces).toEqual([]);
    await service.claim(session());
    expect(store.getSession('child')!.workspaces).toEqual([realpathSync(made)]);
  });

  it('lists the worktrees of a repository one time, however many of them the session has', async () => {
    const { home, dir, git, service, session } = setup();
    for (const name of ['feat-b', 'feat-c', 'feat-d']) {
      git(dir, 'worktree', 'add', '-q', join(home, name), '-b', name);
      writeFileSync(join(dir, '.git/worktrees', name, MARKER_FILE), 's\n');
    }
    await service.claim(session());
    expect(session().workspaces).toHaveLength(4);
    const calls = vi.spyOn(processes, 'spawnTree');
    try {
      await service.claim(session());
      expect(calls.mock.calls.filter(([, args]) => args.includes('worktree'))).toHaveLength(1);
    } finally {
      calls.mockRestore();
    }
  });

  it('lists the worktrees one time for a session that works in subfolders of one checkout', async () => {
    const { dir, store, service, session } = setup();
    const folders = ['src', 'test'].map((name) => join(dir, name));
    for (const folder of folders) mkdirSync(folder);
    store.updateSession('s', { workspaces: folders });
    const calls = vi.spyOn(processes, 'spawnTree');
    try {
      await service.claim(session());
      expect(calls.mock.calls.filter(([, args]) => args.includes('worktree'))).toHaveLength(1);
    } finally {
      calls.mockRestore();
    }
  });

  it('finds the worktrees of a repository that sits inside a worktree of another one', async () => {
    const { worktree, git, store, service, session } = setup();
    const inner = join(worktree, 'vendor');
    git(worktree, 'init', '-q', '-b', 'main', inner);
    git(
      inner,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'init',
    );
    const made = join(inner, '..', 'vendor-fix');
    git(inner, 'worktree', 'add', '-q', made, '-b', 'fix');
    writeFileSync(join(inner, '.git/worktrees/vendor-fix', MARKER_FILE), 's\n');
    store.updateSession('s', { workspaces: [worktree, inner] });
    await service.claim(session());
    expect(session().workspaces).toContain(realpathSync(made));
  });

  it('finds the worktrees of a bare repository inside a checkout of another one', async () => {
    const { dir, git, store, service, session } = setup();
    const bare = join(dir, 'mirror.git');
    git(dir, 'clone', '-q', '--bare', dir, bare);
    const made = join(dir, 'mirror-fix');
    git(bare, 'worktree', 'add', '-q', made, '-b', 'fix');
    writeFileSync(join(bare, 'worktrees/mirror-fix', MARKER_FILE), 's\n');
    store.updateSession('s', { workspaces: [bare] });
    await service.claim(session());
    expect(session().workspaces).toContain(realpathSync(made));
  });

  it('does not list a worktree whose marker names a session outside this tree', async () => {
    const { dir, store, service } = setup();
    store.insertSession(sessionRecord({ id: 'other', cwd: '/nowhere' }));
    writeFileSync(join(dir, '.git/worktrees/feat-a', MARKER_FILE), 'stranger\n');
    expect(await service.list(store.getSession('s')!)).toEqual([]);
  });

  it('shows a worktree that a process works in as in use, before any other state', async () => {
    const { worktree, service, session } = setup({ folders: (path) => ['/x', path] });
    writeFileSync(join(worktree, 'dirty.txt'), 'x\n');
    expect(await service.list(session())).toEqual([
      expect.objectContaining({ state: 'in_use', reason: '1 process works in this folder.' }),
    ]);
  });

  it('shows uncommitted files and commits on no remote as unsaved work', async () => {
    const { worktree, git, service, session } = setup();
    writeFileSync(join(worktree, 'dirty.txt'), 'x\n');
    expect((await service.list(session()))[0]).toMatchObject({
      state: 'unsaved',
      reason: '1 uncommitted file.',
    });
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'local');
    expect((await service.list(session()))[0]).toMatchObject({
      state: 'unsaved',
      reason: '1 commit is on no remote branch.',
    });
  });

  it('shows an open pull request of the branch, and a merged one as safe to remove', async () => {
    const { pushCommit, trackPr, service, session, store } = setup();
    const head = pushCommit();
    trackPr({ state: 'open', headRefOid: head });
    expect((await service.list(session()))[0]).toMatchObject({
      state: 'pr_open',
      pullRequest: { url: PR_URL, number: 12, state: 'open' },
    });
    const id = store.trackedPullRequests()[0]!.id;
    store.setPullRequest(id, 'Add a', status({ state: 'merged', headRefOid: head }));
    expect((await service.list(session()))[0]).toMatchObject({ state: 'safe' });
  });

  it('lists a clean worktree as safe even with stale index timestamps', async () => {
    const { worktree, pushCommit, trackPr, service, session } = setup();
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    utimesSync(join(worktree, 'base.txt'), 1, 1);
    expect(await service.list(session())).toMatchObject([{ state: 'safe' }]);
  });

  it('counts a merged pull request whose head is the worktree HEAD, though no remote has it', async () => {
    const { worktree, git, trackPr, service, session } = setup();
    writeFileSync(join(worktree, 'a.txt'), 'a\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'a');
    trackPr({ state: 'merged', headRefOid: git(worktree, 'rev-parse', 'HEAD') });
    expect((await service.list(session()))[0]).toMatchObject({ state: 'safe' });
  });

  it('ignores a pull request of the same branch name whose head is not in the history', async () => {
    const { pushCommit, trackPr, service, session } = setup();
    pushCommit();
    trackPr({ state: 'merged', headRefOid: '0123456789012345678901234567890123456789' });
    expect((await service.list(session()))[0]).toMatchObject({
      state: 'no_pr',
      pullRequest: null,
    });
  });

  it('finds the pull request of a branch on GitHub, adds it, and asks once per interval', async () => {
    let head = '';
    const { pushCommit, service, session, store, graphql, pollPullRequests, notifier } = setup({
      graphql: async () => ({
        r0: {
          b0: {
            nodes: [
              {
                url: PR_URL,
                number: 12,
                state: 'OPEN',
                isDraft: false,
                headRefOid: head,
                headRepositoryOwner: { login: 'acme' },
              },
            ],
          },
        },
      }),
    });
    store.insertSession(sessionRecord({ id: 'parent' }));
    store.updateSession('s', { parentId: 'parent' });
    const changed = vi.spyOn(notifier, 'changed');
    head = pushCommit();
    await service.list(session());
    expect(changed).toHaveBeenCalledWith('git', 'parent');
    expect(graphql).toHaveBeenCalledTimes(1);
    expect(graphql.mock.calls[0]![0]).toContain('headRefName: "feat/a"');
    expect(store.artifactsOf(['s'])).toEqual([
      expect.objectContaining({ kind: 'pr', url: PR_URL }),
    ]);
    expect(pollPullRequests).toHaveBeenCalledWith('s');
    store.updateSession('s', { workspaces: [] });
    await service.list(session());
    expect(graphql).toHaveBeenCalledTimes(1);
  });

  it('labels the worktree of a review session, in use while it lives and safe once archived', async () => {
    const { pushCommit, service, session, store, graphql } = setup();
    store.insertReview(reviewRecord({ sessionId: 's', number: 171 }));
    pushCommit();
    const [live] = await service.list(session());
    expect(live).toMatchObject({ label: 'Review of #171', state: 'in_use', pullRequest: null });
    expect(graphql).not.toHaveBeenCalled();
    expect(store.artifactsOf(['s'])).toEqual([]);
    store.updateSession('s', { state: 'archived' });
    const [archived] = await service.list(session());
    expect(archived).toMatchObject({ label: 'Review of #171', state: 'safe' });
  });

  it('keeps an archived review worktree with uncommitted files or a git lock', async () => {
    const { worktree, git, service, session, store } = setup();
    store.insertReview(reviewRecord({ sessionId: 's', number: 171 }));
    store.updateSession('s', { state: 'archived' });
    writeFileSync(join(worktree, 'dirty.txt'), 'x\n');
    expect((await service.list(session()))[0]).toMatchObject({
      state: 'unsaved',
      reason: '1 uncommitted file.',
    });
    rmSync(join(worktree, 'dirty.txt'));
    git(worktree, 'worktree', 'lock', worktree);
    expect((await service.list(session()))[0]).toMatchObject({
      state: 'in_use',
      reason: 'The worktree is locked in git.',
    });
  });

  it('gives no label to a worktree of another session', async () => {
    const { service, session } = setup();
    const [worktree] = await service.list(session());
    expect(worktree!.label ?? null).toBeNull();
  });

  it('ends the done state for a found open pull request that left_out does not name, not a merged one', async () => {
    const done = { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };
    for (const [state, kept] of [
      ['MERGED', true],
      ['OPEN', false],
    ] as const) {
      let head = '';
      const { pushCommit, service, session, store, dropDone } = setup({
        graphql: async () => ({
          r0: {
            b0: {
              nodes: [
                {
                  url: PR_URL,
                  number: 12,
                  state,
                  isDraft: false,
                  headRefOid: head,
                  headRepositoryOwner: { login: 'acme' },
                },
              ],
            },
          },
        }),
      });
      store.updateSession('s', { state: 'idle', done });
      head = pushCommit();
      await service.list(session());
      expect(store.getSession('s')!.done).toEqual(kept ? done : null);
      expect(dropDone).toHaveBeenCalledTimes(kept ? 0 : 1);
    }
  });

  it('asks GitHub nothing when GitHub is turned off', async () => {
    const { pushCommit, service, session, graphql, config } = setup();
    config.hosts.github.enabled = false;
    pushCommit();
    await service.list(session());
    expect(graphql).not.toHaveBeenCalled();
  });
});

describe('WorktreeService.remove', () => {
  it('keeps the worktree in use when the process scan fails', async () => {
    const { worktree, service, session, trackPr, pushCommit } = setup({
      folders: () => {
        throw new Error('cannot read processes');
      },
    });
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    expect(await service.list(session())).toMatchObject([{ state: 'in_use' }]);
    await expect(service.remove(session(), worktree)).rejects.toThrow(/process/);
    expect(existsSync(worktree)).toBe(true);
  });

  it.each([1, 2])(
    'keeps a worktree if its pull request reopens during Gemini check %i',
    async (when) => {
      let checks = 0;
      const { worktree, service, session, trackPr, pushCommit } = setup({
        checkGeminiUse: async () => {
          if (++checks === when) trackPr({ state: 'open', headRefOid: head });
          return () => false;
        },
      });
      const head = pushCommit();
      trackPr({ state: 'closed', headRefOid: head });
      await expect(service.remove(session(), worktree)).rejects.toThrow(/changed/);
      expect(existsSync(worktree)).toBe(true);
    },
  );

  it('keeps a commit made during the final Gemini check', async () => {
    let checks = 0;
    const { worktree, service, session, trackPr, pushCommit, git } = setup({
      checkGeminiUse: async (folder) => {
        if (++checks === 2) git(folder, 'commit', '--allow-empty', '-m', 'local work');
        return () => false;
      },
    });
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    await expect(service.remove(session(), worktree)).rejects.toThrow(/changed/);
    expect(git(worktree, 'log', '-1', '--format=%s')).toBe('local work');
  });

  it('keeps a commit if its last remote branch disappears during the final Gemini check', async () => {
    let checks = 0;
    const { worktree, service, session, trackPr, pushCommit, git } = setup({
      checkGeminiUse: async (folder) => {
        if (++checks === 2) git(folder, 'update-ref', '-d', 'refs/remotes/origin/feat/a');
        return () => false;
      },
    });
    const head = pushCommit();
    trackPr({ state: 'merged', headRefOid: git(worktree, 'rev-parse', 'main') });
    await expect(service.remove(session(), worktree)).rejects.toThrow(/on no remote/);
    expect(git(worktree, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('keeps a worktree when a process enters during the final Gemini check', async () => {
    let checks = 0;
    const { worktree, service, session, trackPr, pushCommit } = setup({
      checkGeminiUse: async () => {
        checks++;
        return () => false;
      },
      folders: (folder) => (checks === 2 ? [folder] : []),
    });
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    await expect(service.remove(session(), worktree)).rejects.toThrow(/program uses it/);
    expect(existsSync(worktree)).toBe(true);
  });

  it('rechecks Gemini sessions that claim a folder during the final pull request lookup', async () => {
    let claimed: string | undefined;
    const { worktree, service, session, trackPr, pushCommit } = setup({
      checkGeminiUse: async (folder) => () => folder === claimed,
    });
    const head = pushCommit();
    trackPr({ state: 'merged', headRefOid: head });
    const git = gitCommands.git;
    let lookups = 0;
    const lookup = vi.spyOn(gitCommands, 'git').mockImplementation((cwd, args, ...rest) => {
      if (args[0] === 'merge-base' && ++lookups === 2) claimed = worktree;
      return git(cwd, args, ...rest);
    });
    try {
      await expect(service.remove(session(), worktree)).rejects.toThrow(/Antigravity/);
      expect(existsSync(worktree)).toBe(true);
    } finally {
      lookup.mockRestore();
    }
  });

  it('refuses a worktree that is not safe to remove, and keeps it', async () => {
    const { worktree, service, session } = setup();
    writeFileSync(join(worktree, 'dirty.txt'), 'x\n');
    await expect(service.remove(session(), worktree)).rejects.toThrow(
      'feat-a is not safe to remove: 1 uncommitted file.',
    );
    expect(existsSync(worktree)).toBe(true);
  });

  it('refuses a folder that is not a worktree of the session', async () => {
    const { home, service, session } = setup();
    await expect(service.remove(session(), join(home, 'missing'))).rejects.toThrow(
      'is not a worktree of this session',
    );
  });

  it('removes a merged worktree, its branch, and the remote branch at the pull request head', async () => {
    let head = '';
    const queries: string[] = [];
    const { dir, git, worktree, pushCommit, trackPr, service, session } = setup({
      graphql: async (query) => {
        queries.push(query);
        return query.startsWith('mutation')
          ? {}
          : { repository: { ref: { id: 'REF1', target: { oid: head } } } };
      },
    });
    head = pushCommit();
    trackPr({ state: 'merged', headRefOid: head });
    git(dir, 'config', 'branch.feat/a.pushRemote', 'fork');
    expect(await service.remove(session(), worktree)).toEqual({
      movedSessions: [],
      remoteDeleted: true,
      message: null,
    });
    expect(existsSync(worktree)).toBe(false);
    expect(git(dir, 'branch', '--list', 'feat/a')).toBe('');
    expect(git(dir, 'config', '--local', '--list')).not.toContain('branch.feat/a.');
    expect(queries[0]).toContain('qualifiedName: "refs/heads/feat/a"');
    expect(queries[1]).toContain('deleteRef(input: { refId: "REF1" })');
  });

  it('keeps both branches if the local branch moves as Git removes the folder', async () => {
    const { dir, git, worktree, pushCommit, trackPr, service, session, graphql } = setup();
    const head = pushCommit();
    trackPr({ state: 'merged', headRefOid: head });
    const next = git(dir, 'commit-tree', 'feat/a^{tree}', '-p', head, '-m', 'local work');
    const run = gitCommands.git;
    const removal = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
      const output = await run(cwd, args, ...rest);
      if (args[0] === 'worktree' && args[1] === 'remove')
        git(dir, 'update-ref', 'refs/heads/feat/a', next, head);
      return output;
    });
    try {
      expect(await service.remove(session(), worktree)).toMatchObject({
        remoteDeleted: false,
        message: 'Git kept the local branch feat/a.',
      });
      expect(git(dir, 'rev-parse', 'feat/a')).toBe(next);
      expect(graphql).not.toHaveBeenCalled();
    } finally {
      removal.mockRestore();
    }
  });

  it('keeps both branches if a new worktree checks out the branch during the common directory lookup', async () => {
    const { dir, git, home, worktree, pushCommit, trackPr, service, session, graphql } = setup();
    const head = pushCommit();
    trackPr({ state: 'merged', headRefOid: head });
    const other = join(home, 'other');
    const run = gitCommands.tryGit;
    const lookup = vi
      .spyOn(gitCommands, 'tryGit')
      .mockImplementation(async (cwd, args, ...rest) => {
        const result = await run(cwd, args, ...rest);
        if (args.includes('--git-common-dir') && !existsSync(worktree))
          git(dir, 'worktree', 'add', '-q', other, 'feat/a');
        return result;
      });
    try {
      expect(await service.remove(session(), worktree)).toMatchObject({
        remoteDeleted: false,
        message: 'Git kept the local branch feat/a.',
      });
      expect(git(other, 'rev-parse', '--verify', 'HEAD')).toBe(head);
      expect(graphql).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
    }
  });

  it.each(['rebase', 'rebase with a scratch branch', 'bisect'])(
    'keeps both branches during a %s in another worktree',
    async (operation) => {
      const { dir, git, home, worktree, pushCommit, trackPr, service, session, graphql } = setup();
      pushCommit();
      const head = pushCommit();
      trackPr({ state: 'merged', headRefOid: head });
      const other = join(home, 'other');
      git(dir, 'worktree', 'add', '-q', '--force', other, 'feat/a');
      if (operation === 'bisect') git(other, 'bisect', 'start', 'HEAD', 'HEAD~2');
      else expect(() => git(other, 'rebase', '-x', 'false', 'HEAD~1')).toThrow();
      expect(git(other, 'branch', '--show-current')).toBe('');
      if (operation === 'rebase with a scratch branch')
        git(other, 'checkout', '-q', '-b', 'scratch');
      expect(await service.remove(session(), worktree)).toMatchObject({
        remoteDeleted: false,
        message: 'Git kept the local branch feat/a.',
      });
      expect(git(dir, 'rev-parse', 'feat/a')).toBe(head);
      expect(graphql).not.toHaveBeenCalled();
    },
  );

  it.each(['a merged branch', 'an archived review'])(
    'keeps a hidden untracked draft saved during the final Gemini check of %s',
    async (source) => {
      let checks = 0;
      const { git, worktree, pushCommit, trackPr, store, service, session } = setup({
        checkGeminiUse: async (folder) => {
          if (++checks === 2) writeFileSync(join(folder, 'draft'), 'keep');
          return () => false;
        },
      });
      git(worktree, 'config', 'status.showUntrackedFiles', 'no');
      if (source === 'an archived review') {
        store.insertReview(reviewRecord({ sessionId: 's', number: 171 }));
        store.updateSession('s', { state: 'archived' });
      } else trackPr({ state: 'merged', headRefOid: pushCommit() });
      await expect(service.remove(session(), worktree)).rejects.toThrow(/uncommitted file/);
      expect(existsSync(join(worktree, 'draft'))).toBe(true);
    },
  );

  it('keeps a worktree if Git cannot read its files after the final Gemini check', async () => {
    const { worktree, pushCommit, trackPr, service, session } = setup();
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    const status = vi
      .spyOn(gitCommands, 'uncommittedFilesOrFail')
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('status failed'));
    try {
      await expect(service.remove(session(), worktree)).rejects.toThrow(/could not check/);
      expect(existsSync(worktree)).toBe(true);
    } finally {
      status.mockRestore();
    }
  });

  describe.each(['listing', 'removal'])('%s', (action) => {
    it('protects a deletion staged only in the index during the final process scan', async () => {
      let scans = 0;
      const { git, worktree, pushCommit, trackPr, service, session, graphql } = setup({
        folders: (path) => {
          if (++scans === (action === 'listing' ? 2 : 3))
            git(path, 'rm', '--cached', '--', 'base.txt');
          return [];
        },
      });
      const head = pushCommit();
      trackPr({ state: 'merged', headRefOid: head });
      if (action === 'listing')
        expect(await service.list(session())).toMatchObject([{ state: 'unsaved' }]);
      else await expect(service.remove(session(), worktree)).rejects.toThrow();
      expect(git(worktree, 'diff', '--cached', '--name-status')).toBe('D\tbase.txt');
      expect(readFileSync(join(worktree, 'base.txt'), 'utf8')).toBe('base\n');
      expect(git(worktree, 'rev-parse', 'feat/a')).toBe(head);
      expect(graphql).not.toHaveBeenCalled();
    });

    it('protects a tracked file edited in place during the final process scan', async () => {
      let scans = 0;
      const { git, worktree, pushCommit, trackPr, service, session, graphql } = setup({
        folders: (path) => {
          if (++scans === (action === 'listing' ? 2 : 3))
            writeFileSync(join(path, 'base.txt'), 'draft\n');
          return [];
        },
      });
      const head = pushCommit();
      trackPr({ state: 'merged', headRefOid: head });
      if (action === 'listing')
        expect(await service.list(session())).toMatchObject([{ state: 'unsaved' }]);
      else await expect(service.remove(session(), worktree)).rejects.toThrow();
      expect(readFileSync(join(worktree, 'base.txt'), 'utf8')).toBe('draft\n');
      expect(git(worktree, 'rev-parse', 'feat/a')).toBe(head);
      expect(graphql).not.toHaveBeenCalled();
    });

    it.each(['a branch switch', 'an unpushed detached commit', 'a new commit on the branch'])(
      'keeps the worktree after %s during the final process scan',
      async (change) => {
        let scans = 0;
        const { git, worktree, pushCommit, trackPr, service, session, graphql } = setup({
          folders: (path) => {
            if (++scans === (action === 'listing' ? 2 : 3)) {
              if (change === 'a branch switch') git(path, 'switch', '-q', '-c', 'other');
              else if (change === 'an unpushed detached commit')
                git(path, 'switch', '-q', '--detach', local);
              else git(path, 'update-ref', 'refs/heads/feat/a', local);
            }
            return [];
          },
        });
        const head = pushCommit();
        trackPr({ state: 'merged', headRefOid: head });
        const local = git(worktree, 'commit-tree', 'HEAD^{tree}', '-p', head, '-m', 'local work');
        if (action === 'listing')
          expect(await service.list(session())).toMatchObject([{ state: 'in_use' }]);
        else await expect(service.remove(session(), worktree)).rejects.toThrow(/changed/);
        expect(git(worktree, 'rev-parse', 'feat/a')).toBe(
          change === 'a new commit on the branch' ? local : head,
        );
        if (change === 'a branch switch')
          expect(git(worktree, 'branch', '--show-current')).toBe('other');
        else expect(git(worktree, 'rev-parse', 'HEAD')).toBe(local);
        expect(graphql).not.toHaveBeenCalled();
      },
    );
  });

  it('withholds removal when the worktree index disappears during the final scan', async () => {
    let scans = 0;
    const { dir, pushCommit, trackPr, service, session } = setup({
      folders: () => {
        if (++scans === 2) rmSync(join(dir, '.git', 'worktrees', 'feat-a', 'index'));
        return [];
      },
    });
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    expect(await service.list(session())).toMatchObject([{ state: 'unsaved' }]);
  });

  it('withholds removal when Git cannot list the tracked files', async () => {
    const { pushCommit, trackPr, service, session } = setup();
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    const run = gitCommands.git;
    const git = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, ...rest) => {
      if (args[0] === 'ls-files') throw new Error('cannot read the index');
      return run(cwd, args, ...rest);
    });
    try {
      expect(await service.list(session())).toMatchObject([{ state: 'unsaved' }]);
    } finally {
      git.mockRestore();
    }
  });

  it('withholds removal when a tracked file cannot be checked after the scan', async () => {
    let scans = 0;
    const { worktree, pushCommit, trackPr, service, session } = setup({
      folders: () => {
        scans++;
        return [];
      },
    });
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    const fs = await import('node:fs');
    const { lstatSync } = fs;
    const stat = vi.spyOn(fs, 'lstatSync').mockImplementation(((path, options) => {
      if (scans === 2 && path === join(worktree, 'base.txt')) throw new Error('inaccessible');
      return lstatSync(path, options);
    }) as typeof lstatSync);
    try {
      expect(await service.list(session())).toMatchObject([{ state: 'unsaved' }]);
    } finally {
      stat.mockRestore();
    }
  });

  it.each(['claude', 'codex'] as const)(
    'does not offer removal for a merged %s worktree containing an ignored repository',
    async (agent) => {
      const { git, worktree, pushCommit, trackPr, store, service, session } = setup();
      store.updateSession('s', { agent });
      writeFileSync(join(worktree, '.gitignore'), 'ignored/\n');
      trackPr({ state: 'merged', headRefOid: pushCommit() });
      expect(await service.list(session())).toMatchObject([{ state: 'safe' }]);
      const nested = join(worktree, 'ignored', 'nested');
      git(worktree, 'init', '-q', nested);
      writeFileSync(join(nested, 'draft'), 'keep');
      expect(git(worktree, 'status', '--porcelain')).toBe('');
      await expect(service.remove(session(), worktree)).rejects.toThrow(/another checkout/);
      expect(await service.list(session())).toMatchObject([
        { state: 'in_use', reason: expect.stringContaining('another checkout') },
      ]);
      expect(existsSync(join(nested, 'draft'))).toBe(true);
    },
  );

  it('keeps the remote branch when it has commits that the pull request does not', async () => {
    const queries: string[] = [];
    const { worktree, pushCommit, trackPr, service, session } = setup({
      graphql: async (query) => {
        queries.push(query);
        return { repository: { ref: { id: 'REF1', target: { oid: 'newer' } } } };
      },
    });
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    expect(await service.remove(session(), worktree)).toEqual({
      movedSessions: [],
      remoteDeleted: false,
      message: 'The remote branch feat/a has commits that the pull request does not, so it stays.',
    });
    expect(existsSync(worktree)).toBe(false);
    expect(queries.some((query) => query.startsWith('mutation'))).toBe(false);
  });

  it('moves the sessions rooted in a removed worktree to the main checkout', async () => {
    const { dir, worktree, pushCommit, trackPr, store, service, session } = setup();
    trackPr({ state: 'merged', headRefOid: pushCommit() });
    store.insertSession(
      sessionRecord({ id: 'rooted', title: 'Fix the panel', cwd: worktree, state: 'ended' }),
    );
    store.insertSession(
      sessionRecord({ id: 'old', title: 'Old', cwd: join(worktree, 'sub'), state: 'archived' }),
    );
    expect((await service.list(session()))[0]).toMatchObject({
      state: 'safe',
      mainCheckout: dir,
      rootOf: [{ id: 'rooted', title: 'Fix the panel' }],
    });
    expect(session().workspaces).toEqual([worktree]);
    const removal = await service.remove(session(), worktree);
    expect(removal.movedSessions).toEqual([{ id: 'rooted', title: 'Fix the panel' }]);
    expect(store.getSession('rooted')!.cwd).toBe(dir);
    expect(store.getSession('old')!.cwd).toBe(dir);
    expect(session().workspaces).toEqual([]);
    expect(store.activityOf(['rooted']).map((item) => item.text)).toContain(
      `Moved to ${dir}, because its worktree feat-a was removed`,
    );
  });

  it('tells the views of the owner and the sessions above it of a removal', async () => {
    const { home, dir, git, store, service, notifier } = setup();
    store.insertSession(sessionRecord({ id: 'child', cwd: '/nowhere', parentId: 's' }));
    const worktree = join(home, 'by-child');
    git(dir, 'worktree', 'add', '-q', worktree, '-b', 'by-child');
    writeFileSync(join(dir, '.git/worktrees/by-child', MARKER_FILE), 'child\n');
    const { id } = store.addArtifact('child', { kind: 'pr', title: '#13', url: `${PR_URL}3` });
    store.setPullRequest(
      id,
      'Child',
      status({
        state: 'closed',
        headRefName: 'by-child',
        headRefOid: git(dir, 'rev-parse', 'HEAD'),
      }),
    );
    const changed = vi.spyOn(notifier, 'changed');
    await service.remove(store.getSession('s')!, worktree);
    expect(changed).toHaveBeenCalledWith('worktrees', 'child');
    expect(changed).toHaveBeenCalledWith('worktrees', 's');
  });

  it('removes a closed worktree but leaves the remote branch of a closed pull request', async () => {
    const { worktree, pushCommit, trackPr, service, session, graphql } = setup();
    trackPr({ state: 'closed', headRefOid: pushCommit() });
    expect(await service.remove(session(), worktree)).toEqual({
      movedSessions: [],
      remoteDeleted: false,
      message: null,
    });
    expect(graphql).not.toHaveBeenCalled();
  });
});

describe('WorktreeService.openInEditor', () => {
  it('runs the editor command with the worktree folder', async () => {
    const { worktree, service, session, config } = setup();
    config.editor = `touch {dir}/opened`;
    await service.openInEditor(session(), worktree);
    await waitFor(() => existsSync(join(worktree, 'opened')));
  });
});
