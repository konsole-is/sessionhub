import { describe, expect, it } from 'vitest';
import { defaultConfig, type Config, type Notifications } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { issueNode, prNode } from '../../test/github-answers.ts';
import {
  HostUnavailableError,
  itemKey,
  RateLimitError,
  type CodeHost,
  type ItemRead,
  type ItemRef,
} from '../hosts/code-host.ts';
import { toIssueSnapshot, type IssueNode } from '../hosts/github/issues.ts';
import { githubLinks } from '../hosts/github/links.ts';
import { toSnapshot, type PullRequestNode } from '../hosts/github/pull-requests.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { ReviewService } from './review-service.ts';

const PR = 'https://github.com/acme/widgets/pull/5';
const ISSUE = 'https://github.com/acme/widgets/issues/12';

const prRead = (patch: Partial<ReturnType<typeof prNode>> = {}) =>
  toSnapshot({ ...prNode(), ...patch } as PullRequestNode, Date.now(), {
    owner: 'acme',
    repo: 'widgets',
  });
const issueRead = (title = 'Export widgets') =>
  toIssueSnapshot({ ...issueNode(), title } as IssueNode);

/** A code host that answers from `answer`, and records each read. */
class FakeHost implements CodeHost {
  readonly id = githubLinks.id;
  readonly displayName = githubLinks.displayName;
  readonly pullRequestLink = githubLinks.pullRequestLink;
  readonly issueLink = githubLinks.issueLink;
  readonly parseUrl = githubLinks.parseUrl;
  readonly parseItemUrl = githubLinks.parseItemUrl;
  readonly matchRemote = githubLinks.matchRemote;
  readonly matchFetchUrl = githubLinks.matchFetchUrl;
  readonly reads: ItemRef[][] = [];
  answer: (ref: ItemRef) => ItemRead = (ref) => (ref.kind === 'pr' ? prRead() : issueRead());
  fail: Error | null = null;

  async fetchItems(refs: ItemRef[]): Promise<Map<string, ItemRead>> {
    this.reads.push(refs);
    if (this.fail) throw this.fail;
    return new Map(refs.map((ref) => [itemKey(ref), this.answer(ref)]));
  }
  findPullRequests(): never {
    throw new Error('not in this test');
  }
  reply(): never {
    throw new Error('not in this test');
  }
  findOwnReply(): never {
    throw new Error('not in this test');
  }
  setResolved(): never {
    throw new Error('not in this test');
  }
  deleteBranch(): never {
    throw new Error('not in this test');
  }
}

function setup(enabled = true) {
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 'parent', cwd: '/nowhere' }));
  store.insertSession(sessionRecord({ id: 'child', cwd: '/nowhere', parentId: 'parent' }));
  store.insertSession(sessionRecord({ id: 'other', cwd: '/nowhere' }));
  const host = new FakeHost();
  const notifier = quietNotifier();
  const changed: Array<Notifications['changed']> = [];
  notifier.on('changed', (event) => changed.push(event));
  const config = (): Config => ({
    ...defaultConfig(),
    hosts: { github: { ...defaultConfig().hosts.github, enabled } },
  });
  const reviews = new ReviewService({
    store,
    notifier,
    config,
    hosts: new HostRegistry([host]),
  });
  return { store, host, reviews, changed };
}

const keys = (view: { items: Array<{ key: string }> }) => view.items.map((item) => item.key);

describe('ReviewService items', () => {
  it('reads the pull requests and issues of the sessions and the issues that they name', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    await reviews.poll(true);
    expect(host.reads[0]!.map((ref) => [ref.number, ref.kind])).toEqual([
      [5, 'pr'],
      [12, 'issue'],
    ]);
    // The second read adds the issues that the description of #5 names.
    expect(host.reads[1]!.map((ref) => [ref.number, ref.kind])).toEqual([
      [5, 'pr'],
      [12, 'issue'],
      [7, 'issue'],
      [8, null],
      [9, null],
    ]);
  });

  it('lists the items of a session and of its child sessions, with their full state', async () => {
    const { store, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    store.addArtifact('other', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    const view = reviews.gitView('parent');
    expect(keys(view)).toEqual([
      'github:acme/widgets#5',
      'github:acme/widgets#7',
      'github:acme/widgets#8',
      'github:acme/tools#9',
    ]);
    expect(view.items[0]).toMatchObject({
      url: PR,
      host: 'github',
      hostName: 'GitHub',
      repo: 'acme/widgets',
      number: 5,
      kind: 'pr',
      title: 'Add widget export',
      ownerSessionId: 'child',
      sessionIds: ['child'],
      linkedOnly: false,
      error: null,
      issue: null,
      pullRequest: { approvals: 1, requiredApprovals: 2, mergeable: 'conflicting' },
    });
    expect(view.items[1]).toMatchObject({ kind: 'issue', linkedOnly: true, fetchedAt: null });
    expect(keys(reviews.gitView('other'))).toEqual(['github:acme/widgets#12']);
  });

  it('shows a mention that a read found to be a pull request no more', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    host.answer = (ref) => (ref.number === 5 || ref.number === 8 ? prRead() : issueRead());
    await reviews.poll(true);
    expect(keys(reviews.gitView('child'))).not.toContain('github:acme/widgets#8');
    await reviews.poll(true);
    expect(host.reads[2]!.map((ref) => ref.number)).not.toContain(8);
  });

  it('keeps the error of one item and reads the others', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    store.addArtifact('other', { kind: 'issue', title: '#13', url: `${ISSUE.slice(0, -2)}13` });
    host.answer = (ref) => (ref.number === 12 ? new Error('Something went wrong') : issueRead());
    await reviews.poll(false);
    expect(reviews.gitView('child').items[0]).toMatchObject({ error: 'Something went wrong' });
    expect(reviews.gitView('other').items[0]).toMatchObject({
      error: null,
      title: 'Export widgets',
    });
  });

  it('tells the app how to log in when gh cannot reach the host', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    host.fail = new HostUnavailableError('gh is not logged in to GitHub. Run: gh auth login');
    await reviews.poll(false);
    expect(reviews.gitView('child').hosts).toEqual([
      {
        host: 'github',
        hostName: 'GitHub',
        error: 'gh is not logged in to GitHub. Run: gh auth login',
        rateLimitedUntil: null,
        readAt: null,
      },
    ]);
    host.fail = null;
    await reviews.poll(false);
    expect(reviews.gitView('child').hosts[0]).toMatchObject({ error: null });
    expect(reviews.gitView('child').hosts[0]!.readAt).not.toBeNull();
  });

  it('asks a host that limits its rate nothing before the time it gave, also when forced', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    const until = Date.now() + 60_000;
    host.fail = new RateLimitError('API rate limit exceeded', until);
    await reviews.poll(false);
    await reviews.poll(true);
    expect(host.reads).toHaveLength(1);
    expect(reviews.gitView('child').hosts[0]).toMatchObject({ rateLimitedUntil: until });
  });

  it('tells the Git tab of each read session and of the sessions above it', async () => {
    const { store, reviews, changed } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(changed.filter((event) => event.topic === 'git')).toEqual([
      { topic: 'git', sessionId: 'child' },
      { topic: 'git', sessionId: 'parent' },
    ]);
  });

  it('tells the Git tab nothing when a read finds no change', async () => {
    const { store, reviews, changed } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    await new Promise((resolve) => setImmediate(resolve));
    changed.length = 0;
    await reviews.poll(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(changed.filter((event) => event.topic === 'git')).toEqual([]);
  });

  it('tells the Git tab when the host can no longer be reached', async () => {
    const { store, host, reviews, changed } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    await new Promise((resolve) => setImmediate(resolve));
    changed.length = 0;
    host.fail = new HostUnavailableError('gh is not logged in to GitHub. Run: gh auth login');
    await reviews.poll(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(changed.filter((event) => event.topic === 'git')).toEqual([
      { topic: 'git', sessionId: 'child' },
      { topic: 'git', sessionId: 'parent' },
    ]);
  });

  it('says that reading the host is turned off in Settings', () => {
    const { store, reviews } = setup(false);
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    expect(reviews.gitView('child').hosts[0]!.error).toBe(
      'Reading GitHub is turned off in Settings.',
    );
  });

  it('refuses a session that does not exist', () => {
    expect(() => setup().reviews.gitView('nobody')).toThrow(/no session nobody/);
  });
});
