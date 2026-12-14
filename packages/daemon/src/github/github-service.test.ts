import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { ghGraphql, GithubService } from './github-service.ts';

const PR_URL = 'https://github.com/acme/widgets/pull/2';

interface Comment {
  id: string;
  body: string;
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
            ...comment,
            createdAt: '2026-12-13T10:00:00Z',
            author: { login: 'octocat' },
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
  const github = new GithubService({
    store,
    notifier: quietNotifier(),
    config: () => ({ ...defaultConfig(), github: { ...defaultConfig().github, enabled: true } }),
    graphql:
      runner ??
      (async (query, variables = {}) => {
        queries.push(query);
        return answer(query, variables);
      }),
    fetchBase: async () => true,
  });
  return { dir, store, github, queries };
}

const messagesOf = (store: ReturnType<typeof memoryStore>, sessionId = 's') =>
  store.threadsOf(sessionId).flatMap((thread) => thread.messages.map((message) => message.body));

describe('GithubService.poll', () => {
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

  it('keeps polling when gh reports one pull request missing beside data for the others', async () => {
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
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\necho call >> '${calls}'\ncat '${join(bin, 'answer.json')}'\nexit 1\n`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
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
    } finally {
      process.env.PATH = path;
    }
  });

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

  it('keeps threads where they are when a descendant starts to track the pull request', async () => {
    const { dir, store, github } = setup(() => ({
      pr0: { pullRequest: pullRequest([{ id: 'T1', comments: [{ id: 'C1', body: 'Why?' }] }]) },
    }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    store.insertSession(sessionRecord({ id: 'child', cwd: dir, parentId: 's' }));
    store.insertSession(sessionRecord({ id: 'grandchild', cwd: dir, parentId: 'child' }));
    store.addArtifact('grandchild', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    expect(messagesOf(store, 's')).toEqual(['Why?']);
    expect(messagesOf(store, 'grandchild')).toEqual([]);
  });

  it('mirrors new threads only into the deepest session that tracks the pull request', async () => {
    const { dir, store, github } = setup(() => ({
      pr0: { pullRequest: pullRequest([{ id: 'T1', comments: [{ id: 'C1', body: 'Why?' }] }]) },
    }));
    store.insertSession(sessionRecord({ id: 'child', cwd: dir, parentId: 's' }));
    store.insertSession(sessionRecord({ id: 'grandchild', cwd: dir, parentId: 'child' }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('grandchild', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    expect(messagesOf(store, 's')).toEqual([]);
    expect(messagesOf(store, 'grandchild')).toEqual(['Why?']);
  });

  it('mirrors the threads of a pull request that a parent and its child track only into the child', async () => {
    const { dir, store, github, queries } = setup(() => ({
      pr0: { pullRequest: pullRequest([{ id: 'T1', comments: [{ id: 'C1', body: 'Why?' }] }]) },
    }));
    store.insertSession(sessionRecord({ id: 'child', cwd: dir, parentId: 's' }));
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    store.addArtifact('child', { kind: 'pr', title: 'B', url: PR_URL });
    await github.poll(true);
    expect(queries).toHaveLength(1);
    expect(messagesOf(store, 's')).toEqual([]);
    expect(messagesOf(store, 'child')).toEqual(['Why?']);
    expect(store.trackedPullRequests().map((entry) => entry.pr?.state)).toEqual(['open', 'open']);
  });
});

describe('GithubService.postReply', () => {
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

  async function ownMessage(store: ReturnType<typeof memoryStore>, github: GithubService) {
    await github.poll(true);
    const threadId = store.threadsOf('s')[0]!.id;
    return store.addMessage({ threadId, author: 'you', authorName: 'You', body: 'Because.' });
  }

  it('posts a message once when it is posted twice at the same time', async () => {
    const { store, github, mutations, release } = withThread();
    const messageId = await ownMessage(store, github);
    const first = github.postReply(messageId);
    await expect(github.postReply(messageId)).rejects.toThrow(/being posted/);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await first;
    expect(mutations()).toBe(1);
    expect(store.getMessage(messageId)).toMatchObject({ postedToGithub: true });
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
      if (query.includes('comments(last: 100)'))
        return { node: { comments: { nodes: [{ id: 'C2', body: 'Because.' }] } } };
      return {
        pr0: { pullRequest: pullRequest([{ id: 'T1', comments: [{ id: 'C1', body: 'Why?' }] }]) },
      };
    });
    store.addArtifact('s', { kind: 'pr', title: 'B', url: PR_URL });
    const messageId = await ownMessage(store, github);
    await expect(github.postReply(messageId)).rejects.toThrow(/timed out/);
    await github.postReply(messageId);
    expect(mutations).toBe(1);
    expect(store.getMessage(messageId)).toMatchObject({ postedToGithub: true });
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
    expect(store.getMessage(messageId)).toMatchObject({ author: 'you', postedToGithub: true });
  });
});
