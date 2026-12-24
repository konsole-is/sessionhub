import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultConfig,
  type ChangeKind,
  type PullRequestStatus,
  type Workspace,
} from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { GithubHost } from '../hosts/github/github-host.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { ReviewService } from '../review/review-service.ts';
import { ChangesService, finished } from './changes-service.ts';

const PR_URL = 'https://github.com/acme/widgets/pull/2';

/** A repository whose origin is acme/widgets on GitHub, on branch feat/b, with a session in it. */
function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-prbase-')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const commit = (file: string, text: string, message = file) => {
    writeFileSync(join(dir, file), text);
    git('add', '.');
    git('commit', '-q', '-m', message);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  commit('base.txt', 'base\n');
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 's', cwd: dir }));
  const pr = store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL }).id;
  const status = (patch: Partial<PullRequestStatus>): PullRequestStatus => ({
    state: 'open',
    reviewDecision: null,
    checks: { total: 0, passed: 0, failed: 0, running: 0, failing: [] },
    unresolvedThreads: 0,
    fetchedAt: 0,
    baseRefName: 'main',
    headRefName: 'feat/b',
    ...patch,
  });
  const view = async () =>
    (await new ChangesService(store, () => false).view(store.getSession('s')!)).workspaces[0]!;
  return { dir, git, commit, store, pr, status, view };
}

const titles = (workspace: Awaited<ReturnType<ReturnType<typeof setup>['view']>>) =>
  workspace.changes.map((change) => [
    change.kind,
    change.title,
    change.files.map((file) => file.path),
  ]);

describe('the pull request of a folder', () => {
  it('names the pull request of the branch, with its number, state and title', async () => {
    const { git, commit, store, pr, status, view } = setup();
    git('switch', '-q', '-c', 'feat/b');
    commit('b.txt', 'b\n');
    store.setPullRequest(pr, '#2 · B', status({ state: 'merged' }));
    expect((await view()).pullRequest).toEqual({
      number: 2,
      url: PR_URL,
      state: 'merged',
      title: 'B',
    });
  });

  it('names none for a branch without a pull request', async () => {
    const { git, commit, store, pr, status, view } = setup();
    git('switch', '-q', '-c', 'feat/c');
    commit('c.txt', 'c\n');
    store.setPullRequest(pr, '#2 · B', status({}));
    expect((await view()).pullRequest).toBeNull();
  });
});

describe('finished', () => {
  const folder = (patch: Partial<Workspace>): Workspace => ({
    sessionId: 's',
    root: '/home/test/widgets-api',
    name: 'widgets-api',
    isGit: true,
    base: null,
    baseRef: 'origin/main',
    diff: [],
    changes: [],
    coverageAt: null,
    coverageStale: false,
    ...patch,
  });
  const change = (kind: ChangeKind) => ({
    id: kind,
    title: kind,
    summary: '',
    kind,
    tooBig: false,
    files: [],
  });

  it('finishes a folder whose pull request is merged or closed', () => {
    const open = { number: 2, url: PR_URL };
    expect(
      finished(
        folder({ changes: [change('explained')], pullRequest: { ...open, state: 'merged' } }),
      ),
    ).toBe(true);
    expect(
      finished(
        folder({ changes: [change('explained')], pullRequest: { ...open, state: 'closed' } }),
      ),
    ).toBe(true);
    expect(
      finished(folder({ changes: [change('explained')], pullRequest: { ...open, state: 'open' } })),
    ).toBe(false);
  });

  it('finishes a folder whose changes are all on the base branch already, or that has none', () => {
    expect(finished(folder({ changes: [change('landed')] }))).toBe(true);
    expect(finished(folder({ changes: [] }))).toBe(true);
    expect(finished(folder({ changes: [change('explained'), change('landed')] }))).toBe(false);
  });
});

describe('the base of the Changes view', () => {
  it('shows only the work of a stacked pull request, against the branch it merges into', async () => {
    const { git, commit, store, pr, status, view } = setup();
    git('switch', '-q', '-c', 'feat/a');
    commit('a.txt', 'a\n');
    git('switch', '-q', '-c', 'feat/b');
    commit('b.txt', 'b\n');
    store.setPullRequest(pr, '#2 · B', status({ baseRefName: 'feat/a' }));
    const workspace = await view();
    expect(workspace.baseRef).toBe('feat/a');
    expect(titles(workspace)).toEqual([['unexplained', 'Not explained', ['b.txt']]]);
  });

  it('uses the default branch without a pull request for the branch', async () => {
    const { git, commit, store, pr, status, view } = setup();
    git('switch', '-q', '-c', 'feat/a');
    commit('a.txt', 'a\n');
    git('switch', '-q', '-c', 'feat/b');
    commit('b.txt', 'b\n');
    store.setPullRequest(
      pr,
      '#2 · B',
      status({ headRefName: 'feat/other', baseRefName: 'feat/a' }),
    );
    const workspace = await view();
    expect(workspace.baseRef).toBe('main');
    expect(titles(workspace)).toEqual([['unexplained', 'Not explained', ['a.txt', 'b.txt']]]);
  });

  it('groups files that a squash merge already put on the base branch, last', async () => {
    const { git, commit, store, pr, status, view } = setup();
    git('switch', '-q', '-c', 'feat/b');
    commit('a.txt', 'from the merged pull request\n');
    commit('b.txt', 'this pull request\n');
    git('switch', '-q', 'main');
    commit('a.txt', 'from the merged pull request\n', 'Squash of the earlier pull request');
    git('switch', '-q', 'feat/b');
    store.setPullRequest(pr, '#2 · B', status({}));
    store.replaceExplanations('s', (await view()).root, [
      { title: 'Both files', summary: 'x', files: [{ path: 'a.txt' }, { path: 'b.txt' }] },
    ]);
    expect(titles(await view())).toEqual([
      ['explained', 'Both files', ['b.txt']],
      ['landed', 'On main already', ['a.txt']],
    ]);
  });

  it('keeps a squash-merged file in that group after a later pull request changes it again', async () => {
    const { git, commit, store, pr, status, view } = setup();
    git('switch', '-q', '-c', 'feat/b');
    commit('a.txt', 'from the merged pull request\n');
    git('switch', '-q', 'main');
    commit('a.txt', 'from the merged pull request\n', 'Squash of the earlier pull request');
    commit('a.txt', 'a later pull request\n', 'A later pull request');
    git('switch', '-q', 'feat/b');
    store.setPullRequest(pr, '#2 · B', status({}));
    expect(titles(await view())).toEqual([['landed', 'On main already', ['a.txt']]]);
  });
});

describe('the base of the Changes view, from the mirror of the repository', () => {
  it('diffs against the fetched base branch and groups what it already has, with no ref of it here', async () => {
    const { dir, git, commit, store, pr, status } = setup();
    // The fetched main has a squash of an earlier pull request that this folder never fetched.
    const upstream = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-upstream-')));
    execFileSync('git', ['clone', '-q', dir, upstream]);
    const up = (...args: string[]) =>
      execFileSync('git', args, { cwd: upstream, encoding: 'utf8' });
    up('config', 'user.email', 'test@example.com');
    up('config', 'user.name', 'Test');
    writeFileSync(join(upstream, 'a.txt'), 'from the merged pull request\n');
    up('add', '.');
    up('commit', '-q', '-m', 'Squash of the earlier pull request');
    const mirrors = join(mkdtempSync(join(tmpdir(), 'sessionhub-mirrors-')), 'mirrors');
    const mirror = join(mirrors, 'acme', 'widgets.git');
    execFileSync('git', ['init', '-q', '--bare', mirror]);
    execFileSync('git', [
      '--git-dir',
      mirror,
      'fetch',
      '-q',
      upstream,
      '+main:refs/remotes/origin/main',
    ]);
    git('switch', '-q', '-c', 'feat/b');
    commit('b.txt', 'this pull request\n');
    commit('a.txt', 'from the merged pull request\n');
    store.setPullRequest(pr, '#2 · B', status({}));
    const view = async () =>
      (await new ChangesService(store, () => false, mirrors).view(store.getSession('s')!))
        .workspaces[0]!;
    const workspace = await view();
    expect(workspace.baseRef).toBe('origin/main');
    expect(workspace.base).toBe(git('rev-parse', 'main').trim());
    expect(titles(workspace)).toEqual([
      ['unexplained', 'Not explained', ['b.txt']],
      ['landed', 'On main already', ['a.txt']],
    ]);
  });
});

describe('ReviewService', () => {
  it('fetches the base branch of a pull request into the folder of its session', async () => {
    const { dir, store } = setup();
    const fetched: Array<[string, string, string]> = [];
    const github = new ReviewService({
      store,
      notifier: quietNotifier(),
      config: () => defaultConfig(),
      hosts: new HostRegistry([
        new GithubHost(async () => ({
          pr0: {
            pullRequest: {
              title: 'B',
              state: 'MERGED',
              isDraft: false,
              baseRefName: 'main',
              headRefName: 'feat/b',
              reviewDecision: null,
              commits: { nodes: [] },
              reviewThreads: { nodes: [] },
            },
          },
        })),
      ]),
      fetchBase: async (root, branch, slug) => {
        fetched.push([root, branch, slug]);
        return 'fetched';
      },
    });
    await github.poll(true);
    await github.baseFetches();
    expect(fetched).toEqual([[dir, 'main', 'acme/widgets']]);
    expect(store.trackedPullRequests()[0]!.pr).toMatchObject({
      state: 'merged',
      baseRefName: 'main',
    });
  });
});
