import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { GithubService } from './github-service.ts';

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
function setup(answer: (query: string, variables: Record<string, string>) => unknown) {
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
    graphql: async (query, variables = {}) => {
      queries.push(query);
      return answer(query, variables);
    },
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
    const { store, github, queries } = setup(() => ({ pr0: { pullRequest: null } }));
    store.addArtifact('s', { kind: 'pr', title: 'gone', url: PR_URL });
    await github.poll(false);
    await github.poll(false);
    expect(queries).toHaveLength(1);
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
