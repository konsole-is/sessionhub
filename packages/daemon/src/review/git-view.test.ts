import { describe, expect, it } from 'vitest';
import { defaultConfig, type Config, type Notifications } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { issueNode, prNode } from '../../test/github-answers.ts';
import {
  DescriptionChangedError,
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
  login: string | null = 'owner';
  viewer(): string | null {
    return this.login;
  }
  findPullRequests(): never {
    throw new Error('not in this test');
  }
  async reply(threadId: string, body: string): Promise<string> {
    this.writes.push(`reply ${threadId}: ${body}`);
    return 'C_posted';
  }
  findOwnReply(): never {
    throw new Error('not in this test');
  }
  async setResolved(threadId: string, resolved: boolean): Promise<void> {
    this.writes.push(`${resolved ? 'resolve' : 'unresolve'} ${threadId}`);
  }
  deleteBranch(): never {
    throw new Error('not in this test');
  }
  /** The writes that the daemon sent, in order. */
  readonly writes: string[] = [];
  async addComment(ref: ItemRef, body: string): Promise<string> {
    this.writes.push(`comment ${itemKey(ref)}: ${body}`);
    return 'IC_posted';
  }
  /** The description of each item on the host, by key; the read's when not set. */
  readonly bodies = new Map<string, string>();
  async updateDescription(ref: ItemRef, body: string, expectedBody: string): Promise<void> {
    const key = itemKey(ref);
    const read = this.answer(ref);
    const now =
      this.bodies.get(key) ??
      (typeof read === 'object' && 'detail' in read ? read.detail.body : '');
    if (now !== expectedBody) throw new DescriptionChangedError(this.displayName);
    this.bodies.set(key, body);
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

  it('lets nothing wait that existed at the first read, and shows the merge status', async () => {
    const { store, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    const [item] = reviews.gitView('child').items;
    expect(item!.waiting.map((entry) => entry.kind)).toEqual(['conflict']);
    expect(item!.mergeStatus).toEqual({ kind: 'conflicts', text: 'Has conflicts' });
  });

  it('lets a new comment wait, and shows its session as wanting the owner', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    expect(reviews.gitView('child').items[0]!.waiting).toEqual([]);
    const read = issueRead();
    const comment = {
      id: 'IC_new',
      author: { login: 'erin', bot: false },
      body: 'Any news?',
      createdAt: 5,
      editedAt: null,
    };
    host.answer = () => ({ ...read, detail: { ...read.detail, comments: [comment] } });
    await reviews.poll(true);
    expect(reviews.gitView('child').items[0]!.waiting).toMatchObject([
      { kind: 'comment', id: 'IC_new', author: { login: 'erin' } },
    ]);
    expect(store.getSession('child')).toMatchObject({
      state: 'needs_you',
      attentionKind: 'review',
      attention: '1 thing waits for you in the Git tab',
    });
    expect(store.activityOf(['child']).map((entry) => entry.text)).toContain(
      'erin commented on widgets #12',
    );
    reviews.markRead('github:acme/widgets#12', ['IC_new']);
    expect(reviews.gitView('child').items[0]!.waiting).toEqual([]);
    expect(store.getSession('child')).toMatchObject({ state: 'idle', attention: null });
  });

  it('lets nothing wait on an issue that a pull request only names', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    await reviews.poll(true);
    host.answer = (ref) => (ref.kind === 'pr' ? prRead() : issueRead());
    const linked = reviews.gitView('child').items.find((item) => item.number === 7)!;
    expect(linked).toMatchObject({ linkedOnly: true, waiting: [] });
  });

  it('saves a description and shows it at once', async () => {
    const { store, host, reviews, changed } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    const before = reviews.gitView('child').items[0]!.pullRequest!.body;
    changed.length = 0;
    await reviews.updateDescription('github:acme/widgets#5', 'New text', before);
    expect(host.bodies.get('github:acme/widgets#5')).toBe('New text');
    expect(reviews.gitView('child').items[0]!.pullRequest!.body).toBe('New text');
    await new Promise((resolve) => setImmediate(resolve));
    expect(changed).toContainEqual({ topic: 'git', sessionId: 'child' });
  });

  it('refuses to save over a description that changed on the host, and keeps both', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    host.bodies.set('github:acme/widgets#5', 'Changed by someone');
    await expect(
      reviews.updateDescription('github:acme/widgets#5', 'Mine', 'What I started from'),
    ).rejects.toThrow('The description changed on GitHub after you started to edit it.');
    expect(host.bodies.get('github:acme/widgets#5')).toBe('Changed by someone');
    expect(reviews.gitView('child').items[0]!.pullRequest!.body).not.toBe('Mine');
  });

  it('posts a reply in a review thread and reads the item again', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    const reads = host.reads.length;
    await reviews.reply('github:acme/widgets#5', { kind: 'thread', threadId: 'T1' }, 'Done.');
    expect(host.writes).toEqual(['reply T1: Done.']);
    expect(host.reads).toHaveLength(reads + 1);
  });

  it('answers a comment with a new comment that quotes its start, and marks it read', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    const read = prRead();
    const comment = {
      id: 'IC_new',
      author: { login: 'erin', bot: false },
      body: 'Can the export skip archived widgets?\nThey make the file large.',
      createdAt: 5,
      editedAt: null,
    };
    host.answer = () => ({ ...read, detail: { ...read.detail, comments: [comment] } });
    await reviews.poll(true);
    expect(reviews.gitView('child').items[0]!.waiting.map((entry) => entry.id)).toContain('IC_new');
    await reviews.reply('github:acme/widgets#5', { kind: 'comment', commentId: 'IC_new' }, 'Yes.');
    expect(host.writes).toEqual([
      'comment github:acme/widgets#5: > @erin: Can the export skip archived widgets?\n\nYes.',
    ]);
    expect(reviews.gitView('child').items[0]!.waiting.map((entry) => entry.id)).not.toContain(
      'IC_new',
    );
  });

  it('refuses an empty reply and a reply on an item that is not listed', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    await expect(reviews.reply('github:acme/widgets#5', { kind: 'item' }, '  ')).rejects.toThrow(
      'The reply is empty.',
    );
    await expect(reviews.reply('github:acme/widgets#99', { kind: 'item' }, 'Hi')).rejects.toThrow(
      'This pull request or issue is no longer listed.',
    );
    expect(host.writes).toEqual([]);
  });

  it('resolves and unresolves a review thread on the host', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    await reviews.resolve('github:acme/widgets#5', 'T1', true);
    await reviews.resolve('github:acme/widgets#5', 'T1', false);
    expect(host.writes).toEqual(['resolve T1', 'unresolve T1']);
  });

  it('shows a fix as Auto-fixed until the owner says it looks right', async () => {
    const { store, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    reviews.recordFix('github:acme/widgets#5', 'C1', 'T1');
    expect(reviews.gitView('child').items[0]!.autoFixed).toMatchObject([
      { id: 'C1', threadId: 'T1' },
    ]);
    await reviews.reviewFix('github:acme/widgets#5', 'C1', false);
    expect(reviews.gitView('child').items[0]!.autoFixed).toEqual([]);
    await expect(reviews.reviewFix('github:acme/widgets#5', 'C9', false)).rejects.toThrow(
      'This entry is not Auto-fixed.',
    );
  });

  it('reopens a fix: unresolves its thread, which waits for the owner again until read', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    // The session answered the thread under the owner's login and resolved it.
    const read = prRead();
    const [thread] = read.detail.threads;
    const answered = {
      ...thread!,
      comments: [
        ...thread!.comments,
        {
          id: 'C2',
          author: { login: 'owner', bot: false },
          body: 'Fixed.',
          createdAt: 9,
          editedAt: null,
        },
      ],
    };
    host.answer = () => ({
      ...read,
      detail: { ...read.detail, threads: [{ ...answered, resolved: true }] },
    });
    await reviews.poll(true);
    reviews.recordFix('github:acme/widgets#5', 'C1', 'T1');
    host.answer = () => ({ ...read, detail: { ...read.detail, threads: [answered] } });
    await reviews.reviewFix('github:acme/widgets#5', 'C1', true);
    expect(host.writes).toEqual(['unresolve T1']);
    const item = reviews.gitView('child').items[0]!;
    expect(item.autoFixed).toEqual([]);
    const threads = (waiting: typeof item.waiting) =>
      waiting.filter((entry) => entry.kind === 'thread');
    expect(threads(item.waiting)).toMatchObject([{ threadId: 'T1', id: 'C2' }]);
    reviews.markRead('github:acme/widgets#5', ['C2']);
    expect(threads(reviews.gitView('child').items[0]!.waiting)).toEqual([]);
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
