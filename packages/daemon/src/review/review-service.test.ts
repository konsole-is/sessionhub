import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { defaultConfig, type PullRequestDetail } from '@sessionhub/protocol';
import { withFirstOnPath, writeProgram } from '../../test/fake-program.ts';
import { addMessageId, memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { ChangesService } from '../changes/changes-service.ts';
import { replyCopy } from '../changes/thread-copies.ts';
import { GithubHost, ghGraphql } from '../hosts/github/github-host.ts';
import { RateLimitError } from '../hosts/code-host.ts';
import { HostRegistry } from '../hosts/registry.ts';
import type { Store } from '../store/store.ts';
import { ReviewService } from './review-service.ts';
import { toSnapshot, type PullRequestNode } from '../hosts/github/pull-requests.ts';
import { FakeCodeHost, issueRead, prRead } from '../../test/fake-code-host.ts';

const PR_URL = 'https://github.com/acme/widgets/pull/2';

interface Comment {
  id: string;
  body: string;
  createdAt?: string;
}

function pullRequest(threads: Array<{ id: string; comments: Comment[] }> = []) {
  return {
    id: 'PR_2',
    title: 'Widgets',
    state: 'OPEN',
    isDraft: false,
    baseRefName: 'main',
    headRefName: 'feat/b',
    reviewDecision: null,
    commits: { nodes: [] },
    reviewThreads: {
      nodes: threads.map((thread) => ({
        id: thread.id,
        isResolved: false,
        isOutdated: false,
        path: 'a.go',
        line: 3,
        startLine: null,
        comments: {
          nodes: thread.comments.map((comment) => ({
            createdAt: '2026-12-13T10:00:00Z',
            author: { login: 'octocat' },
            ...comment,
          })),
        },
      })),
    },
  };
}

/** A session in a repository whose origin is acme/widgets, and a GitHub that the test controls. */
function setup(
  answer: (query: string, variables: Record<string, string>) => unknown,
  runner?: (query: string, variables?: Record<string, string>) => Promise<unknown>,
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-github-')));
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git']);
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 's', cwd: dir }));
  const queries: string[] = [];
  const fetches: Array<[string, string]> = [];
  const notifier = quietNotifier();
  const github = new ReviewService({
    store,
    notifier,
    config: () => ({
      ...defaultConfig(),
      hosts: { github: { ...defaultConfig().hosts.github, enabled: true } },
    }),
    hosts: new HostRegistry([
      new GithubHost(
        runner ??
          (async (query, variables = {}) => {
            queries.push(query);
            return answer(query, variables);
          }),
      ),
    ]),
    fetchBase: async (root, branch) => {
      fetches.push([root, branch]);
      return 'fetched';
    },
  });
  return { dir, store, github, queries, notifier, fetches };
}

/** A folder whose origin is acme/widgets. */
function widgetsRepo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-github-')));
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git']);
  return dir;
}

/** Puts a fake gh first on PATH that prints `answer` and exits with `status`. */
async function withFakeGh<T>(answer: unknown, status: number, body: () => Promise<T>): Promise<T> {
  const bin = mkdtempSync(join(tmpdir(), 'sessionhub-gh-'));
  writeFileSync(join(bin, 'answer.json'), JSON.stringify(answer));
  writeProgram(bin, 'gh', `cat '${join(bin, 'answer.json')}'\nexit ${status}`);
  return withFirstOnPath(bin, body);
}

/** The threads that the Changes view of a session shows. */
async function viewThreads(store: ReturnType<typeof memoryStore>, sessionId: string) {
  return (await new ChangesService(store, () => false).view(store.getSession(sessionId)!)).threads;
}

/** The message texts of each thread that the Changes view of a session shows. */
async function threadBodies(store: ReturnType<typeof memoryStore>, sessionId: string) {
  return (await viewThreads(store, sessionId)).map((thread) =>
    thread.messages.map((message) => message.body),
  );
}

const oneThread = () => ({
  pr0: { pullRequest: pullRequest([{ id: 'T1', comments: [{ id: 'C1', body: 'Why?' }] }]) },
});

const messagesOf = (store: ReturnType<typeof memoryStore>, sessionId = 's') =>
  store.threadsOf(sessionId).flatMap((thread) => thread.messages.map((message) => message.body));

describe('ReviewService.poll', () => {
  it('asks for at most 20 pull requests per query', async () => {
    const { store, github, queries } = setup((query) =>
      Object.fromEntries(
        [...query.matchAll(/(pr\d+):/g)].map((match) => [match[1], { pullRequest: null }]),
      ),
    );
    for (let number = 1; number <= 45; number++) {
      store.addArtifact('s', {
        kind: 'pr',
        title: `#${number}`,
        url: `https://github.com/acme/widgets/pull/${number}`,
      });
    }
    await github.poll(true);
    expect(queries.map((query) => query.match(/pullRequest\(number/g)!.length)).toEqual([
      20, 20, 5,
    ]);
  });

  it('does not ask for a number that GitHub cannot have', async () => {
    const { store, github, queries } = setup(() => ({}));
    store.addArtifact('s', {
      kind: 'pr',
      title: 'big',
      url: 'https://github.com/acme/widgets/pull/2147483648',
    });
    await github.poll(true);
    expect(queries).toEqual([]);
  });

  it('waits before asking again for a pull request that GitHub did not return', async () => {
    const { store, github, queries } = setup(() => ({ pr0: null }));
    store.addArtifact('s', { kind: 'pr', title: 'gone', url: PR_URL });
    await github.poll(false);
    await github.poll(false);
    expect(queries).toHaveLength(1);
  });

  it('fetches a merged pull request once more when its last commit is not stored, then never again', async () => {
    const merged = { ...pullRequest(), state: 'MERGED', headRefOid: 'c1' };
    const { store, github, queries } = setup(() => ({ pr0: { pullRequest: merged } }));
    const { id } = store.addArtifact('s', { kind: 'pr', title: 'old', url: PR_URL });
    const { headRefOid: _, ...old } = toSnapshot(merged as PullRequestNode, 1).status;
    store.setPullRequest(id, 'old', { ...old, state: 'merged' });
    await github.poll(false);
    expect(store.trackedPullRequests()[0]!.pr).toMatchObject({ headRefOid: 'c1' });
    await github.poll(false);
    expect(queries).toHaveLength(1);
  });

  it.skipIf(windowsLacks('arguments of two lines for a batch file'))(
    'keeps polling when gh reports one pull request missing beside data for the others',
    async () => {
      const bin = mkdtempSync(join(tmpdir(), 'sessionhub-gh-'));
      const calls = join(bin, 'calls');
      const answer = JSON.stringify({
        data: { pr0: null, pr1: { pullRequest: pullRequest() } },
        errors: [
          {
            type: 'NOT_FOUND',
            message: "Could not resolve to a Repository with the name 'acme/gone'.",
          },
        ],
      });
      writeFileSync(join(bin, 'answer.json'), answer);
      writeProgram(bin, 'gh', `echo call >> '${calls}'\ncat '${join(bin, 'answer.json')}'\nexit 1`);
      await withFirstOnPath(bin, async () => {
        const { store, github } = setup(() => ({}), ghGraphql);
        store.addArtifact('s', {
          kind: 'pr',
          title: 'gone',
          url: 'https://github.com/acme/gone/pull/1',
        });
        store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
        await github.poll(false);
        await github.poll(false);
        const states = Object.fromEntries(
          store.trackedPullRequests().map((entry) => [entry.url, entry.pr?.state ?? null]),
        );
        expect(states).toEqual({ 'https://github.com/acme/gone/pull/1': null, [PR_URL]: 'open' });
        expect(readFileSync(calls, 'utf8').trim().split('\n')).toHaveLength(1);
      });
    },
  );

  it('reads the next batch when the query of one batch fails', async () => {
    let call = 0;
    const { store, github } = setup((query) => {
      if (call++ === 0) throw new Error('HTTP 502');
      return Object.fromEntries(
        [...query.matchAll(/(pr\d+):/g)].map((match) => [match[1], { pullRequest: pullRequest() }]),
      );
    });
    for (let number = 1; number <= 25; number++) {
      store.addArtifact('s', {
        kind: 'pr',
        title: `#${number}`,
        url: `https://github.com/acme/widgets/pull/${number}`,
      });
    }
    await github.poll(true);
    expect(store.trackedPullRequests().filter((entry) => entry.pr !== null)).toHaveLength(5);
  });

  it('updates the other pull requests when one of them fails', async () => {
    const { store, github } = setup(() => ({
      pr0: { pullRequest: { ...pullRequest(), reviewThreads: null } },
      pr1: { pullRequest: pullRequest() },
    }));
    store.addArtifact('s', {
      kind: 'pr',
      title: 'bad',
      url: 'https://github.com/acme/widgets/pull/1',
    });
    store.addArtifact('s', { kind: 'pr', title: 'good', url: PR_URL });
    await github.poll(true);
    const states = Object.fromEntries(
      store.trackedPullRequests().map((entry) => [entry.url, entry.pr?.state ?? null]),
    );
    expect(states).toEqual({ 'https://github.com/acme/widgets/pull/1': null, [PR_URL]: 'open' });
  });

  it('adds each GitHub comment once across polls', async () => {
    const { store, github } = setup(() => ({
      pr0: { pullRequest: pullRequest([{ id: 'T1', comments: [{ id: 'C1', body: 'Why?' }] }]) },
    }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    await github.poll(true);
    expect(messagesOf(store)).toEqual(['Why?']);
  });

  it('reads review threads and comments past the first page', async () => {
    const { store, github } = setup((query, variables) => {
      if (query.includes('... on PullRequest {')) {
        expect(variables).toEqual({ id: 'PR_2', after: 'threads-1' });
        return {
          node: {
            reviewThreads: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: pullRequest([{ id: 'T2', comments: [{ id: 'C3', body: 'Second thread' }] }])
                .reviewThreads.nodes,
            },
          },
        };
      }
      if (query.includes('... on PullRequestReviewThread {')) {
        expect(variables).toEqual({ id: 'T1', after: 'comments-1' });
        return {
          node: {
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: 'C2',
                  body: 'Later reply',
                  createdAt: '2026-12-13T11:00:00Z',
                  author: { login: 'octocat' },
                },
              ],
            },
          },
        };
      }
      const node = pullRequest([{ id: 'T1', comments: [{ id: 'C1', body: 'Why?' }] }]);
      Object.assign(node.reviewThreads, {
        pageInfo: { hasNextPage: true, endCursor: 'threads-1' },
      });
      Object.assign(node.reviewThreads.nodes[0]!.comments, {
        pageInfo: { hasNextPage: true, endCursor: 'comments-1' },
      });
      return { pr0: { pullRequest: node } };
    });
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    expect(messagesOf(store).sort()).toEqual(['Later reply', 'Second thread', 'Why?']);
  });

  it('shows the threads of a grandchild that tracks the pull request in every view above it', async () => {
    const { dir, store, github } = setup(oneThread);
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.insertSession(sessionRecord({ id: 'g', cwd: dir, parentId: 'c' }));
    store.addArtifact('g', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    for (const id of ['s', 'c', 'g']) expect(await threadBodies(store, id)).toEqual([['Why?']]);
  });

  it('shows one copy of a thread that a parent and its grandchild both track', async () => {
    const { dir, store, github, queries } = setup(oneThread);
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.insertSession(sessionRecord({ id: 'g', cwd: dir, parentId: 'c' }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('g', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    expect(queries).toHaveLength(1);
    expect(await threadBodies(store, 's')).toEqual([['Why?']]);
    expect(store.trackedPullRequests().map((entry) => entry.pr?.state)).toEqual(['open', 'open']);
  });

  it('brings copies that an older version stored in a parent and a child up to date', async () => {
    const { dir, store, github } = setup(() => ({
      pr0: {
        pullRequest: pullRequest([
          {
            id: 'T1',
            comments: [
              { id: 'C1', body: 'Why?' },
              { id: 'C2', body: 'New' },
            ],
          },
        ]),
      },
    }));
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    for (const id of ['s', 'c']) {
      store.addArtifact(id, { kind: 'pr', title: 'B', url: PR_URL });
      store.createThread({
        sessionId: id,
        root: dir,
        path: 'a.go',
        fromLine: 3,
        toLine: 3,
        host: {
          host: 'github',
          hostName: 'GitHub',
          prUrl: PR_URL,
          threadId: 'T1',
          outdated: false,
        },
      });
    }
    await github.poll(true);
    expect(await threadBodies(store, 's')).toEqual([['Why?', 'New']]);
  });

  it('keeps local talk in view and the reply in one session as GitHub and sessions add to a thread', async () => {
    let comments: Comment[] = [{ id: 'C1', body: 'Why?' }];
    const { dir, store, github } = setup(() => ({
      pr0: { pullRequest: pullRequest([{ id: 'T1', comments }]) },
    }));
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('c', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    const first = (await viewThreads(store, 's'))[0]!;
    store.addMessage({ threadId: first.id, author: 'you', authorName: 'You', body: 'Fix it' });
    store.addMessage({ threadId: first.id, author: 'agent', authorName: 'Claude', body: 'Fixed' });
    const later = new Date(Date.now() + 60_000).toISOString();
    comments = [...comments, { id: 'C2', body: 'Thanks', createdAt: later }];
    store.insertSession(sessionRecord({ id: 'g', cwd: dir, parentId: 'c' }));
    store.addArtifact('g', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    const [thread, ...others] = await viewThreads(store, 's');
    expect(others).toEqual([]);
    expect(thread!.messages.map((message) => message.body)).toEqual([
      'Why?',
      'Fix it',
      'Fixed',
      'Thanks',
    ]);
    expect([thread!.id, thread!.sessionId]).toEqual([first.id, 's']);
  });

  it('picks for a reply from the view of a stopped session the running session whose agent took part', async () => {
    const { dir, store, github } = setup(oneThread);
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.insertSession(sessionRecord({ id: 'g', cwd: dir, parentId: 'c' }));
    for (const id of ['s', 'c', 'g'])
      store.addArtifact(id, { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    const copies = () => ['s', 'c', 'g'].flatMap((id) => store.threadsOf(id));
    const target = (running: string[]) =>
      replyCopy(copies(), 's', (id) => running.includes(id))?.sessionId ?? null;
    expect(target(['c', 'g'])).toBe('c');
    const copy = store.threadsOf('g')[0]!;
    store.addMessage({ threadId: copy.id, author: 'agent', authorName: 'Claude', body: 'Done' });
    expect(target(['c', 'g'])).toBe('g');
    expect(target(['c'])).toBe('c');
    expect(target(['s', 'c', 'g'])).toBe('s');
    expect(target([])).toBe(null);
  });

  it('shows a posted reply once, as written here, in a view with another copy', async () => {
    let comments: Comment[] = [{ id: 'C1', body: 'Why?' }];
    const { dir, store, github } = setup((query) =>
      query.startsWith('mutation')
        ? { addPullRequestReviewThreadReply: { comment: { id: 'C2' } } }
        : { pr0: { pullRequest: pullRequest([{ id: 'T1', comments }]) } },
    );
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('c', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    const threadId = store.threadsOf('s')[0]!.id;
    const reply = addMessageId(store, {
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'Because.',
    });
    await github.postReply(reply);
    comments = [...comments, { id: 'C2', body: 'Because.' }];
    await github.poll(true);
    const messages = (await viewThreads(store, 's'))[0]!.messages;
    expect(messages.map((message) => [message.author, message.body])).toEqual([
      ['host', 'Why?'],
      ['you', 'Because.'],
    ]);
  });

  it('fetches the base branch once per folder', async () => {
    const { dir, store, github, fetches } = setup(oneThread);
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('c', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    await github.baseFetches();
    expect(fetches).toEqual([[dir, 'main']]);
  });

  it('tells the views above a tracking session of its threads', async () => {
    const { dir, store, github, notifier } = setup(oneThread);
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.insertSession(sessionRecord({ id: 'g', cwd: dir, parentId: 'c' }));
    store.addArtifact('g', { kind: 'pr', title: 'B', url: PR_URL });
    const seen: string[] = [];
    notifier.on('changed', (event) => {
      if (event.topic === 'changes' && store.threadsOf('g').length > 0)
        seen.push(event.sessionId ?? '');
    });
    await github.poll(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual(expect.arrayContaining(['s', 'c', 'g']));
  });

  it('tells the overview above a tracking session of a pull request change', async () => {
    const { dir, store, github, notifier } = setup(oneThread);
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.addArtifact('c', { kind: 'pr', title: 'B', url: PR_URL });
    const changed = vi.spyOn(notifier, 'changed');
    await github.poll(true);
    expect(changed).toHaveBeenCalledWith('overview', 's');
  });

  it('tells the Changes view again once the base branch is fetched', async () => {
    const { store, github, notifier, fetches } = setup(oneThread);
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    const fetchedBefore: number[] = [];
    const changed = notifier.changed.bind(notifier);
    notifier.changed = (topic, sessionId) => {
      if (topic === 'changes' && sessionId === 's') fetchedBefore.push(fetches.length);
      changed(topic, sessionId);
    };
    await github.poll(true);
    await github.baseFetches();
    expect(fetchedBefore.at(-1)).toBe(1);
  });

  it('tries the next folder of a repository only when a folder cannot fetch', async () => {
    for (const [first, calls] of [
      ['failed', 1],
      ['skipped', 2],
    ] as const) {
      const store = memoryStore();
      for (const id of ['s1', 's2']) {
        store.insertSession(sessionRecord({ id, cwd: widgetsRepo() }));
        store.addArtifact(id, { kind: 'pr', title: 'B', url: PR_URL });
      }
      const tried: string[] = [];
      const github = new ReviewService({
        store,
        notifier: quietNotifier(),
        config: () => ({
          ...defaultConfig(),
          hosts: { github: { ...defaultConfig().hosts.github, enabled: true } },
        }),
        hosts: new HostRegistry([
          new GithubHost(async () => ({ pr0: { pullRequest: pullRequest() } })),
        ]),
        fetchBase: async (root, _branch, slug) => {
          tried.push(slug);
          return tried.length === 1 ? first : 'fetched';
        },
      });
      await github.poll(true);
      await github.baseFetches();
      expect(tried).toEqual(Array(calls).fill('acme/widgets'));
    }
  });

  it('fetches the base branches of other repositories while one fetch hangs', async () => {
    const store = memoryStore();
    for (let index = 1; index <= 4; index++) {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-github-')));
      execFileSync('git', ['init', '-q', dir]);
      execFileSync('git', [
        '-C',
        dir,
        'remote',
        'add',
        'origin',
        `git@github.com:acme/w${index}.git`,
      ]);
      store.insertSession(sessionRecord({ id: `s${index}`, cwd: dir }));
      store.addArtifact(`s${index}`, {
        kind: 'pr',
        title: 'B',
        url: `https://github.com/acme/w${index}/pull/1`,
      });
    }
    const started: string[] = [];
    let release = () => {};
    const hung = new Promise<void>((done) => (release = done));
    const github = new ReviewService({
      store,
      notifier: quietNotifier(),
      config: () => ({
        ...defaultConfig(),
        hosts: { github: { ...defaultConfig().hosts.github, enabled: true } },
      }),
      hosts: new HostRegistry([
        new GithubHost(async () =>
          Object.fromEntries(
            [0, 1, 2, 3].map((index) => [`pr${index}`, { pullRequest: pullRequest() }]),
          ),
        ),
      ]),
      fetchBase: async (root) => {
        started.push(root);
        if (started.length === 1) await hung;
        return 'fetched';
      },
    });
    await github.poll(true);
    await vi.waitFor(() => expect(started).toHaveLength(4));
    // A second poll updates the pull requests at once, and starts no second fetch of a
    // base branch whose fetch still runs.
    const polled = Date.now();
    await github.poll(true);
    expect(Date.now() - polled).toBeLessThan(5000);
    expect(store.trackedPullRequests()[0]!.pr!.fetchedAt).toBeGreaterThanOrEqual(polled);
    await vi.waitFor(() => expect(started).toHaveLength(7));
    release();
    await github.baseFetches();
    expect(started.filter((root) => root === started[0])).toHaveLength(1);
  });

  it('asks for a look at a review without changing the state of an ended or stopped session', async () => {
    let decision: string | null = null;
    const { dir, store, github } = setup(() => ({
      pr0: { pullRequest: { ...pullRequest(), reviewDecision: decision } },
      pr1: { pullRequest: { ...pullRequest(), reviewDecision: decision } },
      pr2: { pullRequest: { ...pullRequest(), reviewDecision: decision } },
    }));
    store.insertSession(sessionRecord({ id: 'e', cwd: dir, state: 'ended' }));
    store.insertSession(sessionRecord({ id: 'r', cwd: dir, state: 'idle', needsReopen: true }));
    const urls = { s: PR_URL, e: `${PR_URL.slice(0, -1)}3`, r: `${PR_URL.slice(0, -1)}4` };
    for (const [id, url] of Object.entries(urls))
      store.addArtifact(id, { kind: 'pr', title: 'B', url });
    await github.poll(true);
    decision = 'CHANGES_REQUESTED';
    await github.poll(true);
    const look = (id: string) => {
      const { state, attention, attentionKind } = store.getSession(id)!;
      return { state, attention: attention !== null, attentionKind };
    };
    expect(look('s')).toEqual({ state: 'needs_you', attention: true, attentionKind: 'review' });
    expect(look('e')).toEqual({ state: 'ended', attention: true, attentionKind: 'review' });
    expect(look('r')).toEqual({ state: 'idle', attention: true, attentionKind: 'review' });
  });

  it('keeps a detached Gemini question and its choices when a review requests changes', async () => {
    let decision: string | null = null;
    const { store, github } = setup(() => ({
      pr0: { pullRequest: { ...pullRequest(), reviewDecision: decision } },
    }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    const question = {
      state: 'needs_you' as const,
      needsReopen: true,
      attentionKind: 'question' as const,
      attention: 'Which change first?',
      attentionOptions: ['Parser', 'Launcher'],
    };
    store.updateSession('s', { ...question, agent: 'gemini', agentSessionId: 'original' });
    decision = 'CHANGES_REQUESTED';
    await github.poll(true);
    expect(store.trackedPullRequests()[0]?.pr?.reviewDecision).toBe('changes_requested');
    expect(store.activityOf(['s']).map((entry) => entry.text)).toContainEqual(
      expect.stringContaining('requested changes'),
    );
    expect(store.getSession('s')).toMatchObject(question);
  });

  it('tells the Changes view of new threads after it stores them', async () => {
    const { store, github, notifier } = setup(oneThread);
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    const seen: number[] = [];
    notifier.on('changed', (event) => {
      if (event.topic === 'changes' && event.sessionId === 's')
        seen.push(store.threadsOf('s').length);
    });
    await github.poll(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen.at(-1)).toBe(1);
  });

  it('mirrors the threads into a live session beside an unrelated ended one', async () => {
    const { store, github } = setup(oneThread);
    store.updateSession('s', { state: 'ended' });
    store.insertSession(sessionRecord({ id: 'other', cwd: widgetsRepo(), createdAt: 2 }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('other', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    expect(messagesOf(store, 'other')).toEqual(['Why?']);
  });

  it('keeps the threads of the newest read when an older read copies its threads later', async () => {
    let resolved = false;
    const { dir, store, github } = setup(() => {
      const { pr0 } = oneThread();
      for (const thread of pr0.pullRequest.reviewThreads.nodes) thread.isResolved = resolved;
      return { pr0 };
    });
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    const release = Promise.withResolvers<void>();
    const rootFor = vi
      .spyOn(github as unknown as { rootFor: () => Promise<string | null> }, 'rootFor')
      .mockImplementationOnce(async () => {
        await release.promise;
        return dir;
      });
    const older = github.poll(true);
    await vi.waitFor(() => expect(rootFor).toHaveBeenCalledOnce());
    resolved = true;
    const key = github.gitView('s').items[0]!.key;
    const comment = vi.spyOn(GithubHost.prototype, 'addComment').mockResolvedValue('C9');
    onTestFinished(() => comment.mockRestore());
    await github.reply(key, { kind: 'item' }, 'Thanks.');
    expect(rootFor).toHaveBeenCalledTimes(2);
    release.resolve();
    await older;
    expect(store.threadsOf('s').map((thread) => thread.resolved)).toEqual([true]);
  });

  it('puts the threads in the parent when the child has no folder of the repository', async () => {
    const { store, github } = setup(oneThread);
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-plain-')));
    store.insertSession(sessionRecord({ id: 'child', cwd: elsewhere, parentId: 's' }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('child', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    expect(messagesOf(store, 's')).toEqual(['Why?']);
  });

  it('polls two links to one pull request as one', async () => {
    const { store, github, queries } = setup(oneThread);
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('s', { kind: 'pr', title: 'B files', url: `${PR_URL}/files` });
    await github.poll(true);
    expect(queries.map((query) => query.match(/pullRequest\(number/g)!.length)).toEqual([1]);
    expect(messagesOf(store)).toEqual(['Why?']);
    expect(store.trackedPullRequests().map((entry) => entry.pr?.state)).toEqual(['open', 'open']);
  });
});

describe('ReviewService.postReply', () => {
  function withThread() {
    let posted: Comment[] = [];
    let release: () => void = () => {};
    let mutations = 0;
    const context = setup(async (query) => {
      if (query.startsWith('mutation')) {
        mutations++;
        await new Promise<void>((resolve) => (release = resolve));
        return { addPullRequestReviewThreadReply: { comment: { id: 'C2' } } };
      }
      return {
        pr0: {
          pullRequest: pullRequest([
            { id: 'T1', comments: [{ id: 'C1', body: 'Why?' }, ...posted] },
          ]),
        },
      };
    });
    context.store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    return {
      ...context,
      mutations: () => mutations,
      release: () => release(),
      postOnGithub: (comment: Comment) => (posted = [comment]),
    };
  }

  async function ownMessage(store: ReturnType<typeof memoryStore>, github: ReviewService) {
    await github.poll(true);
    const threadId = store.threadsOf('s')[0]!.id;
    return addMessageId(store, { threadId, author: 'you', authorName: 'You', body: 'Because.' });
  }

  it('identifies agent replies by GitHub id even when someone copies the prefix', async () => {
    const { store, github, release, postOnGithub } = withThread();
    await github.poll(true);
    const threadId = store.threadsOf('s')[0]!.id;
    const messageId = addMessageId(store, {
      threadId,
      author: 'agent',
      authorName: 'codex',
      body: 'Done.',
    });
    const post = github.postReply(messageId);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await post;
    postOnGithub({ id: 'C2', body: '[Codex] Done.' });
    await github.poll(true);
    const comments = () => github.gitView('s').items[0]!.pullRequest!.threads[0]!.comments;
    expect(comments().at(-1)).toMatchObject({ agentLabel: 'Codex', author: { login: 'octocat' } });
    postOnGithub({ id: 'C3', body: '[Codex] Done.' });
    await github.poll(true);
    expect(comments().at(-1)).not.toHaveProperty('agentLabel');
  });

  it('posts a message once when it is posted twice at the same time', async () => {
    const { store, github, mutations, release } = withThread();
    const messageId = await ownMessage(store, github);
    const first = github.postReply(messageId);
    await expect(github.postReply(messageId)).rejects.toThrow(/being posted/);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await first;
    expect(mutations()).toBe(1);
    expect(store.getMessage(messageId)).toMatchObject({ postedToHost: true });
  });

  it('keeps one copy of a posted message when the next poll returns it', async () => {
    const { store, github, release, postOnGithub } = withThread();
    const messageId = await ownMessage(store, github);
    const post = github.postReply(messageId);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await post;
    postOnGithub({ id: 'C2', body: 'Because.' });
    await github.poll(true);
    expect(messagesOf(store)).toEqual(['Why?', 'Because.']);
  });

  it('does not post again after a failed post that GitHub took', async () => {
    let mutations = 0;
    const { store, github } = setup((query) => {
      if (query.startsWith('mutation')) {
        mutations++;
        throw new Error('timed out');
      }
      if (query.startsWith('query($thread: ID!)'))
        return {
          viewer: { login: 'me' },
          node: {
            comments: {
              nodes: [
                {
                  id: 'C2',
                  body: 'Because.',
                  createdAt: new Date().toISOString(),
                  author: { login: 'me' },
                },
              ],
            },
          },
        };
      return {
        pr0: { pullRequest: pullRequest([{ id: 'T1', comments: [{ id: 'C1', body: 'Why?' }] }]) },
      };
    });
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    const messageId = await ownMessage(store, github);
    await expect(github.postReply(messageId)).rejects.toThrow(/timed out/);
    await github.postReply(messageId);
    expect(mutations).toBe(1);
    expect(store.getMessage(messageId)).toMatchObject({ postedToHost: true });
  });

  it('merges the copy that a poll added while the post was on its way', async () => {
    const { store, github, release, postOnGithub } = withThread();
    const messageId = await ownMessage(store, github);
    const post = github.postReply(messageId);
    postOnGithub({ id: 'C2', body: 'Because.' });
    await github.poll(true);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await post;
    expect(messagesOf(store)).toEqual(['Why?', 'Because.']);
    expect(store.getMessage(messageId)).toMatchObject({ author: 'you', postedToHost: true });
  });

  it('posts after a failed post when only another person wrote the same text', async () => {
    let mutations = 0;
    const { store, github } = setup((query) => {
      if (query.startsWith('mutation')) {
        if (mutations++ === 0) throw new Error('timed out');
        return { addPullRequestReviewThreadReply: { comment: { id: 'C3' } } };
      }
      if (query.startsWith('query($thread: ID!)'))
        return {
          viewer: { login: 'me' },
          node: {
            comments: {
              nodes: [
                {
                  id: 'C2',
                  body: 'Because.',
                  createdAt: new Date().toISOString(),
                  author: { login: 'octocat' },
                },
              ],
            },
          },
        };
      return {
        pr0: {
          pullRequest: pullRequest([
            {
              id: 'T1',
              comments: [
                { id: 'C1', body: 'Why?' },
                { id: 'C2', body: 'Because.' },
              ],
            },
          ]),
        },
      };
    });
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    const messageId = await ownMessage(store, github);
    await expect(github.postReply(messageId)).rejects.toThrow(/timed out/);
    await github.postReply(messageId);
    expect(mutations).toBe(2);
    expect(store.getMessage(messageId)).toMatchObject({ postedToHost: true });
    expect(messagesOf(store)).toEqual(['Why?', 'Because.', 'Because.']);
  });

  it('does not take the comment of an earlier identical reply after a failed post', async () => {
    const comments: Array<Comment & { createdAt: string; author: { login: string } }> = [];
    let failNext = false;
    let mutations = 0;
    const { store, github } = setup((query, variables) => {
      if (query.startsWith('mutation')) {
        mutations++;
        if (failNext) {
          failNext = false;
          throw new Error('network down');
        }
        const id = `C${comments.length + 2}`;
        comments.push({
          id,
          body: variables.body!,
          createdAt: new Date().toISOString(),
          author: { login: 'me' },
        });
        return { addPullRequestReviewThreadReply: { comment: { id } } };
      }
      if (query.startsWith('query($thread: ID!)'))
        return { viewer: { login: 'me' }, node: { comments: { nodes: comments } } };
      return oneThread();
    });
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    const threadId = store.threadsOf('s')[0]!.id;
    const first = addMessageId(store, { threadId, author: 'you', authorName: 'You', body: 'Done' });
    await github.postReply(first);
    const second = addMessageId(store, {
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'Done',
    });
    failNext = true;
    await expect(github.postReply(second)).rejects.toThrow(/network down/);
    await github.postReply(second);
    expect(mutations).toBe(3);
    expect(store.getMessage(first)).toMatchObject({ postedToHost: true });
    expect(store.getMessage(second)).toMatchObject({ postedToHost: true });
  });

  it('tells the view of the parent when a reply in a child is posted', async () => {
    const { dir, store, github, notifier } = setup((query) =>
      query.startsWith('mutation')
        ? { addPullRequestReviewThreadReply: { comment: { id: 'C2' } } }
        : oneThread(),
    );
    store.insertSession(sessionRecord({ id: 'c', cwd: dir, parentId: 's' }));
    store.addArtifact('c', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    await new Promise((resolve) => setImmediate(resolve));
    const threadId = store.threadsOf('c')[0]!.id;
    const reply = addMessageId(store, { threadId, author: 'you', authorName: 'You', body: 'Ok' });
    const seen: string[] = [];
    notifier.on('changed', (event) => {
      if (event.topic === 'changes') seen.push(event.sessionId ?? '');
    });
    await github.postReply(reply);
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen.sort()).toEqual(['c', 's']);
  });

  it("gives GitHub's message when it refuses the reply", async () => {
    const { store, github } = setup(oneThread);
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    const messageId = await ownMessage(store, github);
    const refusal = {
      data: { addPullRequestReviewThreadReply: null },
      errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }],
    };
    const failing = new ReviewService({
      store,
      notifier: quietNotifier(),
      config: () => ({
        ...defaultConfig(),
        hosts: { github: { ...defaultConfig().hosts.github, enabled: true } },
      }),
      hosts: new HostRegistry([new GithubHost(ghGraphql)]),
      fetchBase: async () => 'fetched',
    });
    await withFakeGh(refusal, 1, () =>
      expect(failing.postReply(messageId)).rejects.toThrow(
        'Resource not accessible by integration',
      ),
    );
  });
});

describe('ReviewService CI results', () => {
  const KEY = 'github:acme/widgets#5';
  const PR5 = 'https://github.com/acme/widgets/pull/5';

  /** A check run of GitHub Actions: running while `conclusion` is null. A rerun has its own `job`. */
  const run = (name: string, conclusion: 'SUCCESS' | 'FAILURE' | null, job = name) => ({
    __typename: 'CheckRun',
    name,
    status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion,
    detailsUrl: `https://github.com/acme/widgets/actions/runs/1/job/${job}`,
    databaseId: name.length,
    checkSuite: { app: { slug: 'github-actions' } },
  });

  /** A read of #5 whose head is `oid`, with `checks` on that commit. */
  const ciRead = (
    checks: Array<ReturnType<typeof run>>,
    oid = 'c3',
    state: 'OPEN' | 'MERGED' | 'CLOSED' = 'OPEN',
  ) =>
    prRead({
      state,
      headRefOid: oid,
      commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: { nodes: checks } } } }] },
    } as never);

  const failing = [run('lint', 'FAILURE'), run('test', 'SUCCESS')];
  const passing = [run('lint', 'SUCCESS'), run('test', 'SUCCESS')];
  const running = [run('lint', null), run('test', 'SUCCESS')];
  const failedRerun = [run('lint', 'FAILURE', 'lint-2'), run('test', 'SUCCESS')];
  const otherRerun = [
    [run('lint', 'FAILURE'), run('test', null, 'test-2')],
    [run('lint', 'FAILURE'), run('test', 'SUCCESS', 'test-2')],
  ];

  /**
   * Session `own` owns #5; session `other` added it earlier, so it only tracks it. `running`
   * lists the sessions whose agent runs.
   */
  function ciSetup(ciResults = true) {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'other', cwd: '/nowhere', state: 'idle' }));
    store.insertSession(sessionRecord({ id: 'own', cwd: '/nowhere', state: 'idle' }));
    const host = new FakeCodeHost();
    // Without a login, no review feedback waits, so only checks can ask for the owner.
    host.login = null;
    const agents = new Set<string>();
    const settings = { ...defaultConfig().reviews, ciResults };
    /** A review service of a new daemon run on the same store. */
    const restart = () =>
      new ReviewService({
        store,
        notifier: quietNotifier(),
        config: () => ({
          ...defaultConfig(),
          hosts: { github: { ...defaultConfig().hosts.github, enabled: true } },
          reviews: settings,
        }),
        hosts: new HostRegistry([host]),
        getsCiResults: (id) => agents.has(id),
      });
    const reviews = restart();
    store.addArtifact('other', { kind: 'pr', title: '#5', url: PR5 });
    store.db.prepare('UPDATE artifacts SET created_at = 1 WHERE session_id = ?').run('other');
    store.addArtifact('own', { kind: 'pr', title: '#5', url: PR5 });
    /** Polls once with the read `read` for #5. */
    const poll = async (read: ReturnType<typeof ciRead>) => {
      host.answer = (ref) => (ref.kind === 'pr' ? read : issueRead());
      await reviews.poll(true);
    };
    return { store, reviews, host, agents, settings, poll, restart };
  }

  it('records a failure as due for the owning session once two reads agree', async () => {
    const { store, reviews, poll } = ciSetup();
    await poll(ciRead(failing));
    expect(store.ciResult(KEY)).toBeNull();
    await poll(ciRead(failing));
    expect(store.ciResult(KEY)).toMatchObject({ commit: 'c3', outcome: 'failed', status: 'due' });
    expect(reviews.ciDue()).toEqual([
      expect.objectContaining({
        sessionId: 'own',
        key: KEY,
        ref: expect.objectContaining({ owner: 'acme', repo: 'widgets', number: 5 }),
        record: expect.objectContaining({ outcome: 'failed' }),
        result: expect.objectContaining({
          commit: 'c3',
          outcome: 'failed',
          total: 2,
          failed: [expect.objectContaining({ name: 'lint', logId: '4' })],
        }),
      }),
    ]);
  });

  it('records nothing while CI results are off', async () => {
    const { store, poll } = ciSetup(false);
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    expect(store.ciResult(KEY)).toBeNull();
  });

  it('drops a due result when the pull request merges', async () => {
    const { store, reviews, poll } = ciSetup();
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    await poll(ciRead(failing, 'c3', 'MERGED'));
    expect(store.ciResult(KEY)?.status).toBe('dropped');
    expect(reviews.ciDue()).toEqual([]);
  });

  it('drops a due result when a new commit becomes the head, and records the result of the new one', async () => {
    const { store, poll } = ciSetup();
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    await poll(ciRead(running, 'c4'));
    expect(store.ciResult(KEY)).toMatchObject({ commit: 'c3', status: 'dropped' });
    await poll(ciRead(passing, 'c4'));
    await poll(ciRead(passing, 'c4'));
    expect(store.ciResult(KEY)).toMatchObject({ commit: 'c4', outcome: 'passed', status: 'due' });
  });

  it('holds back a due result during a rerun until two reads agree on it again', async () => {
    const { reviews, poll } = ciSetup();
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    await poll(ciRead(running));
    expect(reviews.ciDue()).toEqual([]);
    await poll(ciRead(failing));
    expect(reviews.ciDue()).toEqual([]);
    await poll(ciRead(failing));
    expect(reviews.ciDue()).toHaveLength(1);
  });

  it('holds back a result stored before a restart until a new read finds it again', async () => {
    const { store, reviews, poll, restart } = ciSetup();
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    expect(reviews.ciDue()).toHaveLength(1);
    const fresh = restart();
    expect(fresh.ciDue()).toEqual([]);
    expect(store.ciResult(KEY)?.status).toBe('due');
  });

  it('asks the owner about a failed check when the host cut the list of checks', async () => {
    const { store, agents, poll } = ciSetup();
    agents.add('own');
    const cut = (checks: Array<ReturnType<typeof run>>) => {
      const read = ciRead(checks);
      read.detail.checksTruncated = true;
      return read;
    };
    await poll(cut(running));
    await poll(cut(failing));
    expect(store.getSession('own')!.state).toBe('needs_you');
  });

  it('lists a pull request that merges while CI results are off for the cleanup of its logs', async () => {
    const { reviews, poll } = ciSetup(false);
    await poll(ciRead(failing));
    await poll(ciRead(failing, 'c3', 'MERGED'));
    expect(reviews.takeEndedCi()).toEqual([
      { sessionId: 'own', ref: expect.objectContaining({ number: 5 }) },
    ]);
  });

  it('logs a failed check of the owning session without asking the owner while its agent gets CI results', async () => {
    const { store, agents, poll } = ciSetup();
    agents.add('own');
    await poll(ciRead(running));
    await poll(ciRead(failing));
    expect(store.getSession('own')!.state).toBe('idle');
    expect(store.activityOf(['own']).map((entry) => entry.text)).toContain(
      'widgets #5: lint failed',
    );
    expect(store.getSession('other')!.state).toBe('needs_you');
  });

  it('asks the owner about a failed check of an owning session whose agent does not get CI results', async () => {
    const { store, poll } = ciSetup();
    await poll(ciRead(running));
    await poll(ciRead(failing));
    expect(store.getSession('own')!.state).toBe('needs_you');
  });

  /** What the store keeps once the session `sessionId` was told that the checks `names` failed. */
  const told = (sessionId: string, names = ['lint']) => ({
    sessionId,
    checks: names.map(
      (name) => `${name} https://github.com/acme/widgets/actions/runs/1/job/${name}`,
    ),
  });

  /** Session `own` as the apps show it, after it starts a wait at the time `waitingSince`. */
  function shownWaiting({ store, reviews }: ReturnType<typeof ciSetup>, waitingSince: number) {
    store.updateSession('own', { state: 'waiting', attention: 'a review', waitingSince });
    return reviews.asShown([store.getSession('own')!])[0]!;
  }

  it('shows a waiting session whose agent does not hear of its failed check as needing the owner', async () => {
    const context = ciSetup();
    await context.poll(ciRead(failing));
    expect(shownWaiting(context, 1)).toMatchObject({
      state: 'needs_you',
      attention: 'widgets #5: lint failed',
      attentionKind: 'review',
    });
    await context.poll(ciRead(running));
    expect(shownWaiting(context, 1).state).toBe('waiting');
    await context.poll(ciRead(failing, 'c3', 'MERGED'));
    expect(shownWaiting(context, 1).state).toBe('waiting');
  });

  it('leaves out a failed check whose read started before the wait and ended after it', async () => {
    const context = ciSetup();
    const { store, reviews, host, poll } = context;
    await poll(ciRead(running));
    host.answer = () => ciRead(failing);
    const fetchItems = host.fetchItems.bind(host);
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
      const reads = await fetchItems(refs);
      clock.mockReturnValue(start + 2_000);
      return reads;
    });
    await reviews.poll(true);
    expect(store.hostItems().get(KEY)!.fetchedAt).toBe(start + 2_000);
    expect(shownWaiting(context, start + 1_000).state).toBe('waiting');
    await reviews.poll(true);
    vi.restoreAllMocks();
    expect(shownWaiting(context, start + 1_000).state).toBe('needs_you');
  });

  it('alerts a waiting owner when a failed result could not reach Gemini', async () => {
    const context = ciSetup();
    context.agents.add('own');
    await context.poll(ciRead(failing));
    await context.poll(ciRead(failing));
    expect(shownWaiting(context, 1).state).toBe('waiting');
    context.store.setCiResultStatus(KEY, 'dropped');
    expect(shownWaiting(context, 1).state).toBe('needs_you');
  });

  it('does not ask the owner about a failed check that the agent was told of, also in a later wait', async () => {
    const context = ciSetup();
    const { agents, store, poll } = context;
    agents.add('own');
    await poll(ciRead(failing));
    expect(shownWaiting(context, 1).state).toBe('waiting');
    await poll(ciRead(failing));
    expect(shownWaiting(context, 1).state).toBe('waiting');
    store.setCiResultStatus(KEY, 'sent', undefined, told('own'));
    expect(shownWaiting(context, 1).state).toBe('waiting');

    const { foundAt } = store.ciResult(KEY)!;
    vi.spyOn(Date, 'now').mockReturnValue(foundAt + 120_000);
    await poll(ciRead(failing));
    vi.restoreAllMocks();
    expect(shownWaiting(context, foundAt + 60_000)).toMatchObject({
      state: 'waiting',
      attention: 'a review',
    });
  });

  it('asks the owner about a failed check that only an earlier session of the pull request was told of', async () => {
    const context = ciSetup();
    const { agents, store, poll } = context;
    agents.add('own');
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    store.setCiResultStatus(KEY, 'sent', undefined, told('other'));
    expect(shownWaiting(context, 1)).toMatchObject({
      state: 'needs_you',
      attention: 'widgets #5: lint failed',
    });
  });

  it('does not ask the owner about a failed check that an older version sent', async () => {
    const context = ciSetup();
    const { agents, store, poll } = context;
    agents.add('own');
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    store.setCiResultStatus(KEY, 'sent');
    expect(shownWaiting(context, 1).state).toBe('waiting');
  });

  it.each([
    { first: failing, reads: [failing], state: 'waiting', name: 'a failure that the agent got' },
    { first: failing, reads: [running, failedRerun], state: 'needs_you', name: 'a failed rerun' },
    {
      first: failing,
      reads: [running, failing],
      state: 'needs_you',
      name: 'a failed rerun on the same page',
    },
    { first: failing, reads: otherRerun, state: 'waiting', name: 'a rerun of another check' },
    { first: passing, reads: [failing], state: 'needs_you', name: 'a failure after a pass' },
  ])(
    'shows $state for $name before CI results were turned off',
    async ({ first, reads, state }) => {
      const context = ciSetup();
      const { agents, settings, store, poll } = context;
      agents.add('own');
      await poll(ciRead(first));
      await poll(ciRead(first));
      const names = first === failing ? ['lint'] : [];
      store.setCiResultStatus(KEY, 'sent', undefined, told('own', names));
      settings.ciResults = false;
      for (const read of reads) await poll(ciRead(read));
      expect(shownWaiting(context, 1).state).toBe(state);
    },
  );

  it('asks the owner about a failed check in a truncated list after the agent was told of a failure', async () => {
    const context = ciSetup();
    const { agents, store, poll } = context;
    agents.add('own');
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    store.setCiResultStatus(KEY, 'sent', undefined, told('own'));
    const read = ciRead([...failing, run('e2e', 'FAILURE')]);
    read.detail.checksTruncated = true;
    await poll(read);
    expect(shownWaiting(context, 1)).toMatchObject({
      state: 'needs_you',
      attention: 'widgets #5: 2 checks failed',
    });
    // The complete reads after it give the commit and the outcome that the agent was told of.
    await poll(ciRead([...failing, run('e2e', 'FAILURE')]));
    await poll(ciRead([...failing, run('e2e', 'FAILURE')]));
    expect(shownWaiting(context, 1).state).toBe('needs_you');
  });

  it('tells the agent again when another check fails on the same commit', async () => {
    const context = ciSetup();
    const { agents, store, reviews, poll } = context;
    agents.add('own');
    await poll(ciRead(failing));
    await poll(ciRead(failing));
    store.setCiResultStatus(KEY, 'sent', undefined, told('own'));
    const moved = [run('lint', 'SUCCESS'), run('test', 'FAILURE')];
    await poll(ciRead(moved));
    await poll(ciRead(moved));
    expect(reviews.ciDue()).toHaveLength(1);
    expect(shownWaiting(context, 1).state).toBe('waiting');
  });

  it('asks the owner about a failed check from before CI results were turned on', async () => {
    const context = ciSetup();
    const { agents, store, reviews, poll } = context;
    agents.add('own');
    await poll(ciRead(failing));
    reviews.baselineCi();
    expect(store.ciResult(KEY)).toMatchObject({ commit: 'c3', outcome: 'failed' });
    expect(reviews.ciDue()).toEqual([]);
    expect(shownWaiting(context, 1)).toMatchObject({
      state: 'needs_you',
      attention: 'widgets #5: lint failed',
    });
  });
});

describe('ReviewService.pullRequestStates', () => {
  const url = (number: number) => `https://github.com/acme/widgets/pull/${number}`;

  /** Session `s` with the pull requests `numbers`, which a poll read as open. */
  async function statesSetup(numbers: number[], enabled = true) {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 's', cwd: '/nowhere' }));
    const host = new FakeCodeHost();
    const github = { ...defaultConfig().hosts.github, enabled: true };
    const notifier = quietNotifier();
    const reviews = new ReviewService({
      store,
      notifier,
      config: () => ({ ...defaultConfig(), hosts: { github } }),
      hosts: new HostRegistry([host]),
    });
    for (const number of numbers)
      store.addArtifact('s', { kind: 'pr', title: 'PR', url: url(number) });
    await reviews.poll(true);
    github.enabled = enabled;
    const stored = () => store.artifactsOf(['s']).map((artifact) => artifact.pr?.state);
    return { store, host, reviews, stored, notifier };
  }

  it('gives the state that the host has now, without a wait for a poll that runs', async () => {
    const { host, reviews } = await statesSetup([5]);
    const gate = Promise.withResolvers<void>();
    const fetchItems = host.fetchItems.bind(host);
    vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
      await gate.promise;
      return fetchItems(refs);
    });
    const polling = reviews.poll(true);
    host.answer = () => prRead({ state: 'MERGED' });
    expect(await reviews.pullRequestStates('s')).toEqual(
      new Map([[url(5), { state: 'merged', headRefOid: 'c3' }]]),
    );
    gate.resolve();
    await polling;
  });

  it('brings a new state to the overview and the activity without a scheduled poll', async () => {
    const { store, host, reviews, stored } = await statesSetup([5]);
    host.answer = () => prRead({ state: 'MERGED' });
    await reviews.pullRequestStates('s');
    await vi.waitFor(() => expect(stored()).toEqual(['merged']));
    expect(store.activityOf(['s']).map((entry) => entry.text)).toContainEqual(
      expect.stringContaining('merged'),
    );
  });

  it('starts no poll when no state changed', async () => {
    const { host, reviews } = await statesSetup([5]);
    const polls = host.reads.length;
    expect(await reviews.pullRequestStates('s')).toEqual(
      new Map([[url(5), { state: 'open', headRefOid: 'c3' }]]),
    );
    expect(host.reads).toHaveLength(polls);
  });

  it.each([null, undefined])(
    'keeps a recovered merge ID for later offline checks (missing: %s)',
    async (missing) => {
      const { host, store, reviews } = await statesSetup([5]);
      const artifact = store.artifactsOf(['s'])[0]!;
      store.setPullRequest(artifact.id, artifact.title, {
        ...artifact.pr!,
        state: 'merged',
        mergeCommitOid: missing,
      });
      const read = vi
        .spyOn(host, 'pullRequestStates')
        .mockResolvedValueOnce(
          new Map([
            [
              'github:acme/widgets#5',
              { state: 'merged', headRefOid: 'c3', baseRefOid: 'b2', mergeCommitOid: 'landed' },
            ],
          ]),
        );
      await reviews.pullRequestStates('s');
      expect(store.trackedPullRequests()[0]!.pr).toMatchObject({
        mergeCommitOid: 'landed',
        baseRefOid: 'b2',
      });
      host.fail = new Error('offline');
      expect(await reviews.pullRequestStates('s')).toEqual(new Map());
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it('asks the host nothing about a pull request that already merged', async () => {
    const { host, reviews, store } = await statesSetup([5]);
    host.answer = () => prRead({ state: 'MERGED' });
    await reviews.poll(true);
    const artifact = store.artifactsOf(['s'])[0]!;
    store.setPullRequest(artifact.id, artifact.title, {
      ...artifact.pr!,
      mergeCommitOid: 'landed',
    });
    expect(await reviews.pullRequestStates('s')).toEqual(new Map());
    expect(host.stateReads).toEqual([]);
  });

  it('gives no states when the host cannot be read, or when the owner turned it off', async () => {
    const broken = await statesSetup([5]);
    broken.host.fail = new Error('no network');
    expect(await broken.reviews.pullRequestStates('s')).toEqual(new Map());
    const off = await statesSetup([5], false);
    expect(await off.reviews.pullRequestStates('s')).toEqual(new Map());
    expect(off.host.stateReads).toEqual([]);
  });

  it('asks the host nothing more, also in a poll, until the rate limit ends', async () => {
    const { host, reviews } = await statesSetup([5]);
    const polls = host.reads.length;
    const until = Date.now() + 60_000;
    host.fail = new RateLimitError('slow down', until);
    expect(await reviews.pullRequestStates('s')).toEqual(new Map());
    await reviews.pullRequestStates('s');
    await reviews.poll(true);
    expect(host.stateReads).toHaveLength(1);
    expect(host.reads).toHaveLength(polls);
    expect(reviews.gitView('s').hosts[0]!.rateLimitedUntil).toBe(until);
  });

  it('keeps a rate limit that it finds while a poll runs, when that poll succeeds', async () => {
    const { host, reviews } = await statesSetup([5]);
    const gate = Promise.withResolvers<void>();
    const fetchItems = host.fetchItems.bind(host);
    vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
      const reads = await fetchItems(refs);
      await gate.promise;
      return reads;
    });
    const polling = reviews.poll(true);
    const until = Date.now() + 60_000;
    host.fail = new RateLimitError('slow down', until);
    await reviews.pullRequestStates('s');
    gate.resolve();
    await polling;
    expect(reviews.gitView('s').hosts[0]!.rateLimitedUntil).toBe(until);
  });

  it('shows a rate limit in the Git tab of each session on the host', async () => {
    const { store, host, reviews, notifier } = await statesSetup([5]);
    store.insertSession(sessionRecord({ id: 'other', cwd: '/nowhere' }));
    store.addArtifact('other', { kind: 'pr', title: 'PR', url: url(6) });
    const changed = vi.spyOn(notifier, 'changed');
    host.fail = new RateLimitError('slow down', Date.now() + 60_000);
    await reviews.pullRequestStates('s');
    expect(changed).toHaveBeenCalledWith('git', 's');
    expect(changed).toHaveBeenCalledWith('git', 'other');
  });
});

describe('ReviewService with many items', () => {
  const KEYS = Array.from({ length: 12 }, (_, index) => `github:acme/widgets#${index + 1}`);

  /** Session `s` with a pull request for each of KEYS, each with a comment that waits. */
  async function manyItems() {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 's', cwd: '/nowhere' }));
    const host = new FakeCodeHost();
    const github = { ...defaultConfig().hosts.github, enabled: true };
    const reviews = new ReviewService({
      store,
      notifier: quietNotifier(),
      config: () => ({ ...defaultConfig(), hosts: { github } }),
      hosts: new HostRegistry([host]),
    });
    for (const index of KEYS.keys())
      store.addArtifact('s', {
        kind: 'pr',
        title: 'PR',
        url: `https://github.com/acme/widgets/pull/${index + 1}`,
      });
    await reviews.poll(true);
    store.db.exec('DELETE FROM host_item_marks');
    return { store, reviews };
  }

  it.each([
    [
      'the session list',
      (reviews: ReviewService, store: Store) => reviews.asShown(store.listSessions()),
    ],
    ['the alerts', (reviews: ReviewService) => reviews.ownedWaiting()],
    ['auto-fix', (reviews: ReviewService) => reviews.autoFixDue()],
    ['the Git tab', (reviews: ReviewService) => reviews.gitView('s')],
  ])('reads each table of feedback once for %s', async (_, pass) => {
    const { store, reviews } = await manyItems();
    expect(reviews.ownedWaiting()).toHaveLength(KEYS.length);
    store.recordHostFix(KEYS[0]!, 'fixed', null, 1);
    store.reserveHostSend(KEYS[0]!, 'sent', 1);
    store.finishHostSend(KEYS[0]!, 'sent', 1, true);
    store.markHostItemRead(KEYS[0]!, ['read'], 1);
    store.setHostQuestion(KEYS[0]!, 'asked', 'Proceed?', 1);
    store.openDiscussion(KEYS[0]!, 'asked', 1);
    // The session list looks only at sessions that do not need the owner yet.
    store.updateSession('s', { state: 'idle', attention: null });
    const prepare = vi.spyOn(store.db, 'prepare');
    pass(reviews, store);
    const runs = prepare.mock.calls.map(([sql]) => sql);
    for (const table of ['item_marks', 'fixes', 'sends', 'discussions', 'questions']) {
      const reads = runs.filter((sql) => sql.includes(`FROM host_${table}`));
      expect(reads, table).toHaveLength(1);
    }
    for (const [sql, calls] of Map.groupBy(runs, (each) => each))
      expect(calls.length, sql).toBeLessThan(KEYS.length);
  });

  it('gives the current feedback right after each write', async () => {
    const { store, reviews } = await manyItems();
    const key = KEYS[0]!;
    const waiting = () => reviews.ownedWaiting().find((item) => item.key === key)?.entries ?? [];
    const ids = waiting().map((entry) => entry.id);
    store.markHostItemRead(key, ids, Date.now());
    expect(waiting()).toEqual([]);
    const { threads } = store.hostItems().get(key)!.detail as PullRequestDetail;
    store.setHostQuestion(key, threads[0]!.id, 'Proceed?', Date.now() + 1);
    expect(waiting()).toMatchObject([{ question: 'Proceed?' }]);
    expect(() =>
      store.transaction(() => {
        store.clearHostQuestion(key, threads[0]!.id);
        expect(waiting()).toEqual([]);
        throw new Error('undo');
      }),
    ).toThrow('undo');
    expect(waiting()).toMatchObject([{ question: 'Proceed?' }]);
  });
});
