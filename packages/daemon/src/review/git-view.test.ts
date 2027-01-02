import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Config, type Notifications } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { HostUnavailableError, RateLimitError, type ItemRead } from '../hosts/code-host.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { ReviewService } from './review-service.ts';
import { FakeCodeHost, issueRead, prRead } from '../../test/fake-code-host.ts';

const PR = 'https://github.com/acme/widgets/pull/5';
const ISSUE = 'https://github.com/acme/widgets/issues/12';

function setup(enabled = true) {
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 'parent', cwd: '/nowhere' }));
  store.insertSession(sessionRecord({ id: 'child', cwd: '/nowhere', parentId: 'parent' }));
  store.insertSession(sessionRecord({ id: 'other', cwd: '/nowhere' }));
  const host = new FakeCodeHost();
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

  it('keeps the registered title of a child issue before the first host read', () => {
    const { store, reviews } = setup(false);
    store.addArtifact('other', {
      kind: 'issue',
      title: 'Other title',
      url: ISSUE + '#issuecomment-456',
    });
    store.addArtifact('child', { kind: 'issue', title: 'Fix login', url: ISSUE });
    expect(reviews.gitView('parent').items).toMatchObject([
      { title: '', registration: { url: ISSUE, title: 'Fix login' } },
    ]);
  });

  it.each(['parent', 'child'])(
    'keeps the main pull request title when the %s registers first',
    (first) => {
      const { store, reviews } = setup(false);
      const addFiles = () =>
        store.addArtifact('parent', { kind: 'pr', title: 'Review files', url: PR + '/files' });
      if (first === 'parent') addFiles();
      store.addArtifact('child', { kind: 'pr', title: 'Fix login', url: PR });
      if (first === 'child') addFiles();
      expect(reviews.gitView('parent').items).toMatchObject([
        { registration: { url: PR, title: 'Fix login' } },
      ]);
    },
  );

  it('keeps a files label separate from a main URL registered in another session', () => {
    const { store, reviews } = setup(false);
    store.addArtifact('other', { kind: 'pr', title: 'Fix login', url: PR });
    store.addArtifact('parent', { kind: 'pr', title: 'Review files', url: PR + '/files' });
    expect(reviews.gitView('parent').items).toMatchObject([
      { url: PR, title: '', registration: { url: PR + '/files', title: 'Review files' } },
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
      pullRequestStatus: { checks: { failing: ['test'] }, reviewDecision: 'review_required' },
    });
    expect(view.items[1]).toMatchObject({ kind: 'issue', linkedOnly: true, fetchedAt: null });
    expect(keys(reviews.gitView('other'))).toEqual(['github:acme/widgets#12']);
  });

  it('keeps the items of a child that ended, and drops them once it is archived', async () => {
    const { store, reviews } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    store.updateSession('child', { state: 'ended' });
    expect(reviews.gitView('parent').items).toMatchObject([
      { key: 'github:acme/widgets#12', ownerSessionId: 'child' },
    ]);
    store.updateSession('child', { state: 'archived' });
    expect(reviews.gitView('parent').items).toEqual([]);
  });

  it('keeps the discussion of an issue that only a pull request of a session names', async () => {
    const { store, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(true);
    await reviews.poll(true);
    store.openDiscussion('github:acme/widgets#7', 'IC_1', 1, 'child');
    await reviews.poll(true);
    expect(store.hasDiscussion('github:acme/widgets#7', 'IC_1')).toBe(true);
  });

  describe('for a session archived while in a project', () => {
    afterEach(() => vi.useRealTimers());

    const comment = {
      id: 'IC_old',
      author: { login: 'erin', bot: false },
      body: 'Any news?',
      createdAt: 5,
      editedAt: null,
    };
    const commented = () => {
      const read = issueRead();
      return { ...read, detail: { ...read.detail, comments: [comment] } };
    };

    const inProject = async (url: string, kind: 'pr' | 'issue') => {
      const world = setup();
      const { store, reviews } = world;
      store.addArtifact('child', { kind, title: 'Item', url });
      await reviews.poll(false);
      const project = { id: 'p1', name: 'Export', summary: '', ownerId: 'm1' };
      store.saveProjectState(
        {
          project: { ...project, createdAt: 1, updatedAt: 1 },
          steps: [],
          sessionIds: [],
          archivedSessionIds: ['child'],
          repositories: [],
        },
        () => 1,
      );
      store.updateSession('child', { state: 'archived' });
      return world;
    };

    it('still lists its pull request and reads the merge', async () => {
      const { host, reviews } = await inProject(PR, 'pr');
      const read = prRead();
      host.answer = () => ({ ...read, detail: { ...read.detail, state: 'merged' } });
      await reviews.poll(true);
      const items = reviews.gitView('child').items;
      expect(items[0]).toMatchObject({
        url: PR,
        ownerSessionId: 'child',
        pullRequest: { state: 'merged' },
        pullRequestStatus: null,
      });
      expect(keys(reviews.gitView('parent'))).toEqual([]);
    });

    it('raises nothing for new feedback', async () => {
      const { store, host, reviews } = await inProject(ISSUE, 'issue');
      const before = store.activityOf(['child']);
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
      expect(reviews.gitView('child').items[0]).toMatchObject({
        issue: { comments: [{ id: 'IC_new' }] },
        waiting: [],
      });
      expect(store.activityOf(['child'])).toEqual(before);
      expect(store.getSession('child')).toMatchObject({ state: 'archived', attention: null });
    });

    it('lets nothing old wait when another session tracks the item later', async () => {
      const { store, host, reviews } = await inProject(ISSUE, 'issue');
      host.answer = commented;
      await reviews.poll(true);
      store.addArtifact('other', { kind: 'issue', title: '#12', url: ISSUE });
      await reviews.poll(true);
      expect(reviews.gitView('other').items[0]!.waiting).toEqual([]);
    });

    it('lets nothing old wait when another session tracks the item before the next poll', async () => {
      const { store, host, reviews } = await inProject(ISSUE, 'issue');
      reviews.sessionArchived();
      store.addArtifact('other', { kind: 'issue', title: '#12', url: ISSUE });
      host.answer = commented;
      await reviews.poll(true);
      expect(reviews.gitView('other').items[0]!.waiting).toEqual([]);
    });

    /** The archived session registered the issue, and a pull request of a live session names it. */
    const namedByLive = async () => {
      const world = await inProject(ISSUE, 'issue');
      const { store, host, reviews } = world;
      const pr = prRead();
      const issues = [{ ...pr.detail.issues[0]!, url: ISSUE }];
      const named = { ...pr, detail: { ...pr.detail, issues } };
      host.answer = (ref) => (ref.number === 5 ? named : issueRead());
      store.updateSession('child', { state: 'idle' });
      store.addArtifact('parent', { kind: 'pr', title: '#5', url: PR });
      await reviews.poll(true);
      store.updateSession('child', { state: 'archived' });
      host.answer = (ref) => (ref.number === 5 ? named : commented());
      return world;
    };

    it('lets nothing old wait when a live pull request names the item since before the archive', async () => {
      const { store, reviews } = await namedByLive();
      await reviews.poll(true);
      store.addArtifact('other', { kind: 'issue', title: '#12', url: ISSUE });
      await reviews.poll(true);
      expect(reviews.gitView('other').items[0]).toMatchObject({ url: ISSUE, waiting: [] });
    });

    it('drops the discussion at the archive, and keeps one that starts later', async () => {
      const { store, reviews } = await namedByLive();
      const key = 'github:acme/widgets#12';
      store.openDiscussion(key, 'IC_before', 1, 'child');
      reviews.sessionArchived();
      expect(store.hasDiscussion(key, 'IC_before')).toBe(false);
      store.openDiscussion(key, 'IC_later', 1, 'parent');
      await reviews.poll(true);
      expect(store.hasDiscussion(key, 'IC_later')).toBe(true);
    });

    /** Archives the session while the host answers the next read. */
    const archiveDuringRead = (
      { store, host, reviews }: Awaited<ReturnType<typeof inProject>>,
      read: ItemRead,
    ) => {
      store.updateSession('child', { state: 'idle' });
      host.answer = () => {
        store.updateSession('child', { state: 'archived' });
        reviews.sessionArchived();
        return read;
      };
    };

    it.each([
      ['a poll', (reviews: ReviewService) => reviews.poll(true)],
      [
        'the read after a reply',
        (reviews: ReviewService) =>
          reviews.reply('github:acme/widgets#12', { kind: 'item' }, 'Thanks'),
      ],
    ])('lets nothing old wait when the archive comes during %s', async (_name, readAgain) => {
      const world = await inProject(ISSUE, 'issue');
      const { store, host, reviews } = world;
      archiveDuringRead(world, issueRead());
      await readAgain(reviews);
      store.addArtifact('other', { kind: 'issue', title: '#12', url: ISSUE });
      host.answer = commented;
      await reviews.poll(true);
      expect(reviews.gitView('other').items[0]).toMatchObject({ url: ISSUE, waiting: [] });
    });

    it('shows a merge that a read finds during the archive, and writes no activity', async () => {
      const world = await inProject(PR, 'pr');
      const { store, reviews } = world;
      const before = store.activityOf(['child']);
      archiveDuringRead(world, prRead({ state: 'MERGED' }));
      await reviews.poll(true);
      expect(reviews.gitView('child').items[0]).toMatchObject({ pullRequest: { state: 'merged' } });
      expect(store.activityOf(['child'])).toEqual(before);
    });

    it.each<[string, (reviews: ReviewService, host: FakeCodeHost) => Promise<unknown>]>([
      ['a read', (reviews) => reviews.poll(true)],
      ['a reply', (reviews) => reviews.reply('github:acme/widgets#5', { kind: 'item' }, 'Thanks')],
      [
        'a new description',
        (reviews) =>
          reviews.updateDescription('github:acme/widgets#5', 'New text', prRead().detail.body),
      ],
      [
        'a rate limit',
        (reviews, host) => {
          host.fail = new RateLimitError('API rate limit exceeded', Date.now() + 60_000);
          return reviews.pullRequestStates('other');
        },
      ],
    ])('tells its project of %s that a session outside the project caused', async (_name, act) => {
      const { store, host, reviews, changed } = await inProject(PR, 'pr');
      store.addArtifact('other', { kind: 'pr', title: '#5', url: PR });
      const tick = () => new Promise((resolve) => setImmediate(resolve));
      await tick();
      changed.length = 0;
      await act(reviews, host);
      await tick();
      expect(changed).toContainEqual({ topic: 'git', sessionId: 'child' });
    });

    it('reads a pull request whose checks run at the idle interval', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { host, reviews } = await inProject(PR, 'pr');
      const read = prRead();
      const checks = [{ name: 'test', state: 'running' as const, url: null, logId: null }];
      host.answer = () => ({ ...read, detail: { ...read.detail, checks } });
      await reviews.poll(true);
      const { liveIntervalMinutes, idleIntervalMinutes } = defaultConfig().hosts.github;
      const before = host.reads.length;
      vi.advanceTimersByTime(liveIntervalMinutes * 60_000);
      await reviews.poll(false);
      expect(host.reads).toHaveLength(before);
      vi.advanceTimersByTime(idleIntervalMinutes * 60_000);
      await reviews.poll(false);
      expect(host.reads).toHaveLength(before + 1);
    });
  });

  it('gives an item that the parent registered too to the parent once the child is archived', async () => {
    const { store, reviews } = setup();
    store.addArtifact('parent', { kind: 'issue', title: '#12', url: ISSUE });
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    store.updateSession('child', { state: 'archived' });
    expect(reviews.gitView('parent').items).toMatchObject([
      { key: 'github:acme/widgets#12', ownerSessionId: 'parent', sessionIds: ['parent'] },
    ]);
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

  it('tells the Git tab of a read that finds no change, so it shows the new read time', async () => {
    const { store, reviews, changed } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    const first = reviews.gitView('child').items[0]!.fetchedAt!;
    await new Promise((resolve) => setTimeout(resolve, 5));
    changed.length = 0;
    await reviews.poll(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(changed.filter((event) => event.topic === 'git')).toEqual([
      { topic: 'git', sessionId: 'child' },
      { topic: 'git', sessionId: 'parent' },
    ]);
    expect(reviews.gitView('child').items[0]!.fetchedAt).toBeGreaterThan(first);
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

  it('does not ask the owner in a parent when a check of its child fails', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    store.addArtifact('parent', { kind: 'pr', title: '#5', url: PR });
    const lint = (conclusion: string) => {
      const node = { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion };
      const commit = { oid: 'c1', statusCheckRollup: { contexts: { nodes: [node] } } };
      return prRead({ commits: { nodes: [{ commit }] } } as never);
    };
    host.answer = (ref) => (ref.kind === 'pr' ? lint('SUCCESS') : issueRead());
    await reviews.poll(false);
    host.answer = (ref) => (ref.kind === 'pr' ? lint('FAILURE') : issueRead());
    await reviews.poll(true);
    expect(store.getSession('child')).toMatchObject({ state: 'needs_you' });
    expect(store.getSession('parent')).toMatchObject({ state: 'idle', attention: null });
  });

  it('stops asking the owner in a parent whose reopened child settles the item', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    store.addArtifact('parent', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    store.updateSession('child', { state: 'ended' });
    const read = issueRead();
    const author = { login: 'erin', bot: false };
    const comment = { id: 'IC_new', author, body: 'Any news?', createdAt: 5, editedAt: null };
    host.answer = () => ({ ...read, detail: { ...read.detail, comments: [comment] } });
    await reviews.poll(true);
    expect(store.getSession('parent')).toMatchObject({ state: 'needs_you' });
    store.updateSession('child', { state: 'idle' });
    reviews.markRead('github:acme/widgets#12', ['IC_new']);
    expect(store.getSession('parent')).toMatchObject({ state: 'idle', attention: null });
  });

  it('stops asking the owner in a parent for changes that its reopened child settles', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    store.addArtifact('parent', { kind: 'pr', title: '#5', url: PR });
    const read = (reviewDecision: string | null) => (ref: { kind: string | null }) =>
      ref.kind === 'pr' ? prRead({ reviewDecision } as never) : issueRead();
    host.answer = read(null);
    await reviews.poll(false);
    store.updateSession('child', { state: 'ended' });
    host.answer = read('CHANGES_REQUESTED');
    await reviews.poll(true);
    expect(store.getSession('parent')).toMatchObject({
      state: 'needs_you',
      attention: 'widgets #5: a reviewer requested changes',
    });
    store.updateSession('child', { state: 'idle' });
    reviews.markRead('github:acme/widgets#5', []);
    expect(store.getSession('parent')).toMatchObject({ state: 'idle', attention: null });
  });

  it('keeps asking the owner in a parent for a failed check of another pull request', async () => {
    const { store, reviews } = setup();
    store.addArtifact('child', { kind: 'issue', title: '#12', url: ISSUE });
    store.addArtifact('parent', { kind: 'issue', title: '#12', url: ISSUE });
    await reviews.poll(false);
    const notice = {
      state: 'needs_you',
      attention: 'widgets #6: lint failed',
      attentionKind: 'review',
    } as const;
    store.updateSession('parent', notice);
    reviews.markRead('github:acme/widgets#12', []);
    expect(store.getSession('parent')).toMatchObject(notice);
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

  it('clears the matching local question when the owner resolves its review thread', async () => {
    const { store, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    const key = 'github:acme/widgets#5';
    store.openDiscussion(key, 'T1', 10);
    store.setHostQuestion(key, 'T1', 'Keep both?', 10);
    await reviews.resolve(key, 'T1', true, 10);
    expect(reviews.gitView('child').items[0]!.waiting.some((e) => e.threadId === 'T1')).toBe(false);
  });

  it('keeps a replacement question when resolving the host thread from an older Git view', async () => {
    const { store, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    const key = 'github:acme/widgets#5';
    store.openDiscussion(key, 'T1', 20);
    store.setHostQuestion(key, 'T1', 'Keep both?', 20);
    await reviews.resolve(key, 'T1', true, 10);
    expect(store.openHostQuestion(key, 'T1')?.askedAt).toBe(20);
  });

  it('resolves and unresolves a review thread on the host', async () => {
    const { store, host, reviews } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    await reviews.resolve('github:acme/widgets#5', 'T1', true);
    await reviews.resolve('github:acme/widgets#5', 'T1', false);
    expect(host.writes).toEqual(['resolve T1', 'unresolve T1']);
  });

  it.each(['pr', 'issue'] as const)(
    'keeps an open %s discussion accessible beyond the last 100 comments',
    async (kind) => {
      const { store, host, reviews } = setup();
      const url = kind === 'pr' ? PR : ISSUE;
      store.addArtifact('child', { kind, title: 'Discussion', url });
      await reviews.poll(false);
      const item = () => reviews.gitView('child').items.find((i) => i.url === url)!;
      const comments = () => (item().pullRequest ?? item().issue)!.comments;
      const original = comments()[0]!;
      const { key, number } = item();
      store.openDiscussion(key, original.id, Date.now());
      if (kind === 'pr') store.openDiscussion(key, 'R_2', Date.now());
      const page = Array.from({ length: 100 }, (_, i) => ({
        ...original,
        id: `new-${i}`,
        createdAt: original.createdAt + i + 1,
        author: { login: 'owner', bot: false },
      }));
      const read = kind === 'pr' ? prRead() : issueRead();
      read.detail.comments = page;
      read.detail.commentCount = 102;
      if ('reviews' in read.detail) read.detail.reviews = [];
      host.answer = (ref) => (ref.number === number ? read : issueRead());
      await reviews.poll(true);
      await reviews.poll(true);
      expect(comments()).toEqual([{ ...original, retainedForDiscussion: true }, ...page]);
      expect(item().waiting).toContainEqual(
        expect.objectContaining({ id: original.id, discussion: true }),
      );
      if (kind === 'pr') {
        expect(item().pullRequest!.reviews).toMatchObject([
          { id: 'R_2', retainedForDiscussion: true },
        ]);
        expect(item().waiting).toContainEqual(
          expect.objectContaining({ id: 'R_2', discussion: true }),
        );
        reviews.resolveDiscussion(key, 'R_2');
      }
      const edited = { ...original, body: 'Updated text', editedAt: Date.now() - 1 };
      read.detail.comments = [edited, ...page.slice(1)];
      await reviews.poll(true);
      expect(comments()).toEqual([edited, ...page.slice(1)]);
      read.detail.comments = page;
      await reviews.poll(true);
      expect(comments()).toEqual([{ ...edited, retainedForDiscussion: true }, ...page]);
      reviews.resolveDiscussion(key, original.id);
      expect(item().waiting.some((e) => e.discussion)).toBe(false);
      await reviews.poll(true);
      expect(comments()).toEqual(page);
      expect(host.writes).toEqual([]);
    },
  );

  it('keeps the discussion visible until resolution and leaves the fix for separate approval', async () => {
    const { store, reviews, host } = setup();
    store.addArtifact('child', { kind: 'pr', title: '#5', url: PR });
    await reviews.poll(false);
    const key = 'github:acme/widgets#5';
    store.openDiscussion(key, 'T1', Date.now());
    reviews.recordFix(key, 'C1', 'T1');
    reviews.markRead(key, ['C1']);
    const view = () => reviews.gitView('child').items[0]!;
    expect(view().autoFixed).toEqual([]);
    expect(view().waiting).toContainEqual(
      expect.objectContaining({ threadId: 'T1', discussion: true }),
    );
    store.updateSession('child', { state: 'working' });
    expect(reviews.asShown([store.getSession('child')!])[0]!.state).toBe('needs_you');
    reviews.resolveDiscussion(key, 'T1');
    expect(view().waiting.map((entry) => entry.threadId)).not.toContain('T1');
    expect(view().autoFixed).toMatchObject([{ id: 'C1', threadId: 'T1' }]);
    await reviews.reviewFix(key, 'C1', false);
    expect(view().autoFixed).toEqual([]);
    expect(host.writes).toEqual([]);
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
