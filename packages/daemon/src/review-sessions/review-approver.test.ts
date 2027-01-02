import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewPermission } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { followedReview } from '../../test/followed-review.ts';
import { MAY_HAVE_PUBLISHED_TEXT } from '../hosts/code-host.ts';
import { approvalCounts, NOT_FOLLOWED } from './following.ts';

describe('an approval by sessionhub', manyGitCommands, () => {
  const world = followedReview();
  const { answer, asked, assess, comment, decide, ownReview, ownReviews } = world;
  const { poll, push, record, sends, setFollowing, thread, view } = world;

  const allow = (permission: ReviewPermission) =>
    world.env.client.request('reviews.setPermission', { sessionId: world.session.id, permission });
  /** Resolves when nothing that sessionhub does on its own runs. */
  const settle = () => world.env.daemon.reviewApprover.run(world.session.id);
  const approve = { outcome: 'approve' as const, reason: 'All is settled.' };
  const approvals = () => world.env.host.submitted.map(({ commit }) => commit);
  const draft = () =>
    world.env.client.request('reviews.addDraft', {
      sessionId: world.session.id,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      body: 'Why?',
      origin: 'you',
      head: record().head,
    });

  beforeEach(async () => {
    await poll([]);
    await allow('after_review');
  });

  it('names the assessed commit, has no text, and tells the owner why', async () => {
    await assess(approve);
    await settle();
    expect(world.env.host.submitted).toEqual([
      {
        slug: 'acme/widgets',
        number: 1,
        commit: world.env.repo.head,
        event: 'approve',
        body: '',
        threads: [],
        replies: [],
      },
    ]);
    const { approval, advice, host } = await view();
    expect(approval).toMatchObject({
      waitsOn: 'confirming',
      sent: [{ reviewId: 'PRR_1', reason: 'All is settled.' }],
    });
    expect(advice).toBeNull();
    expect(host!.sentReviews.at(-1)).toMatchObject({ id: 'PRR_1', state: 'approved' });
    expect(world.alerts).toEqual([
      {
        sessionId: world.session.id,
        title: expect.stringMatching(/ #1: Approved for you$/),
        body: 'All is settled.',
        tab: 'reviews',
      },
    ]);
    await poll([]);
    await settle();
    expect((await view()).approval?.waitsOn).toBe('approved');
    expect(approvals()).toHaveLength(1);
    expect(world.alerts).toHaveLength(1);
  });

  it('is not a review of the owner, so the list of what changed stays', async () => {
    const head = push({ 'added.txt': 'new\nmore\n' });
    await poll([], { headRefOid: head });
    await assess(approve);
    await settle();
    const { reviewedHead, changedSinceReview } = await poll([], { headRefOid: head });
    expect(approvals()).toEqual([head]);
    expect(reviewedHead).toBe(world.env.repo.head);
    expect(changedSinceReview).toEqual(['added.txt']);
  });

  it('comes again after a merge of the base branch that made the old one stop counting', async () => {
    await assess(approve);
    await settle();
    const { fork, git } = world.env.repo;
    git(fork, 'fetch', '-q', 'origin', 'main');
    git(fork, 'merge', '-q', '--no-edit', 'FETCH_HEAD');
    const head = push({ 'added.txt': 'new\nmore\n' });
    const dismissed = () =>
      ownReviews().map((each) => (each.id === 'PRR_1' ? { ...each, state: 'DISMISSED' } : each));
    await poll([], { headRefOid: head, reviews: { nodes: dismissed() } });
    expect((await view()).approval!.waitsOn).toBe('agent');
    setFollowing({ headAt: Date.now() - 5 * 60_000 });
    await assess(approve);
    await settle();
    expect(approvals()).toEqual([world.env.repo.head, head]);
  });

  it.each([
    ['no longer counts when the host wants one of the last push', true, false],
    ['still counts when only another reviewer is missing', false, true],
    ['no longer counts when the host does not show its rules', null, false],
  ] as const)('of an earlier commit %s', async (_, lastPush, counts) => {
    await assess(approve);
    await settle();
    const head = push({ 'added.txt': 'new\nmore\n' });
    const rule = { requiredApprovingReviewCount: 2, requireLastPushApproval: lastPush };
    const baseRef = { branchProtectionRule: lastPush === null ? null : rule, rules: { nodes: [] } };
    await poll([], { headRefOid: head, reviewDecision: 'REVIEW_REQUIRED', baseRef });
    expect(approvalCounts(record())).toBe(counts);
    expect((await view()).approval!.waitsOn).toBe('agent');
    setFollowing({ headAt: 0 });
    await assess(approve);
    await settle();
    expect(approvals()).toEqual(counts ? [world.env.repo.head] : [world.env.repo.head, head]);
  });

  it('does not go out after a push that the agent did not see', async () => {
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer([], { headRefOid: head });
    await assess(approve);
    await settle();
    expect(approvals()).toEqual([]);
    expect((await view()).head).toBe(head);
    expect((await view()).approval!.waitsOn).toBe('agent');
  });

  it.each(['author comment', 'author thread', 'owner review'])(
    'waits for an %s found during a thread resolution between refresh and approval',
    async (kind) => {
      const { daemon, host, client } = world.env;
      const start = comment('C_1', 'pat');
      const threads = [thread('T_1', [start])];
      await poll(threads);
      const question = comment('Q', world.author, 'Can you check empty rows?');
      const inline = kind === 'owner review';
      const review = ownReview('R_2', 'COMMENTED', world.env.repo.head, question.createdAt);
      const next = {
        ...thread('T_2', [inline ? asked() : question]),
        reviewOf: { nodes: inline ? [{ pullRequestReview: { id: review.id } }] : [] },
      };
      const feedback = kind === 'author comment' ? [] : [next];
      const snapshot = {
        ...(kind === 'author comment' && { comments: { totalCount: 1, nodes: [question] } }),
        ...(inline && { reviews: { nodes: [...ownReviews(), review] } }),
      };
      const refresh = daemon.reviewPoller.refresh.bind(daemon.reviewPoller);
      vi.spyOn(daemon.reviewPoller, 'refresh').mockImplementationOnce(async (sessionId) => {
        const tip = await refresh(sessionId);
        const fetch = host.fetchItems.bind(host);
        vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
          const read = await fetch(refs);
          await client.request('reviews.resolveThread', {
            sessionId,
            threadId: 'T_1',
            resolved: true,
          });
          return read;
        });
        await poll([...threads, ...feedback], snapshot);
        return tip;
      });
      await assess(approve);
      await settle();
      expect(record().hostData.discussionPending).toBe(true);
      expect((await view()).approval?.waitsOn).toBe('discussion');
      expect(approvals()).toEqual([]);
      await poll([thread('T_1', [start], 'owner'), ...feedback], snapshot);
      await settle();
      expect(record().hostData.discussionPending).toBeUndefined();
      expect(approvals()).toEqual([]);
      if (inline) {
        expect((await view()).concerns).toContainEqual(expect.objectContaining({ id: 'T_2' }));
        return;
      }
      if (kind === 'author thread') {
        expect((await view()).newComments).toContain(question.id);
        await client.request('reviews.markSeen', {
          sessionId: world.session.id,
          ids: [question.id],
        });
      } else {
        expect(sends().at(-1)).toContain(question.body);
        await assess(approve);
      }
      await settle();
      expect(approvals()).toEqual([world.env.repo.head]);
    },
  );

  it('does not go out when the base branch changed right before it', async () => {
    const { reviewable } = world.env.host;
    const known = reviewable.get('acme/widgets#1')!;
    for (const patch of [{ baseRefOid: 'f'.repeat(40) }, { baseRefName: 'next' }]) {
      reviewable.set('acme/widgets#1', { ...known, ...patch });
      await assess(approve);
      await settle();
    }
    expect(approvals()).toEqual([]);
    reviewable.set('acme/widgets#1', known);
    await settle();
    expect(approvals()).toHaveLength(1);
  });

  it('does not go out when the host does not answer', async () => {
    const { host } = world.env;
    const last = host.answer;
    host.answer = () => new Error('offline');
    await assess(approve);
    await settle();
    expect(approvals()).toEqual([]);
    host.answer = last;
    await poll([]);
    await settle();
    expect(approvals()).toHaveLength(1);
  });

  it('does not go out when the base branch changed while the host prepared it', async () => {
    const { host } = world.env;
    const send = host.submitReview.bind(host);
    host.submitReview = (input) => {
      const known = host.reviewable.get('acme/widgets#1')!;
      host.reviewable.set('acme/widgets#1', { ...known, baseRefOid: 'd'.repeat(40) });
      return send(input);
    };
    await assess(approve);
    await settle();
    expect(approvals()).toEqual([]);
    expect(record().following).toMatchObject({ approvals: [], refused: null });
  });

  it('goes out when the base branch only got new commits of its own', async () => {
    const { fork, git, head } = world.env.repo;
    await assess(approve);
    git(fork, 'fetch', '-q', 'origin', 'main');
    git(fork, 'checkout', '-q', '--detach', 'FETCH_HEAD');
    git(fork, 'commit', '-q', '--allow-empty', '-m', 'on main');
    git(fork, 'push', '-q', 'origin', 'HEAD:main');
    answer([], { baseRefOid: git(fork, 'rev-parse', 'HEAD') });
    await settle();
    expect(approvals()).toEqual([head]);
  });

  it('waits for an open concern and for a draft pull request', async () => {
    const q = asked();
    await poll([thread('T_1', [q])]);
    await expect(assess(approve)).rejects.toMatchObject({ code: 'invalid' });
    await poll([], { isDraft: true });
    await assess(approve);
    await settle();
    expect(approvals()).toEqual([]);
    await poll([]);
    await settle();
    expect(approvals()).toHaveLength(1);
  });

  it('waits for the owner to finish their review, and says so', async () => {
    await draft();
    await assess(approve);
    await settle();
    expect(approvals()).toEqual([]);
    expect(await view()).toMatchObject({
      approval: { waitsOn: 'unfinished' },
      advice: { outcome: 'finish_review' },
    });
    expect(world.alerts).toMatchObject([
      { title: expect.stringMatching(/: Finish your review$/), tab: 'changes' },
    ]);
    await world.env.client.request('reviews.discard', { sessionId: world.session.id });
    await settle();
    expect(approvals()).toHaveLength(1);
  });

  describe('while the owner types a comment', () => {
    const type = (writing: boolean, editor = 'first') =>
      world.env.client.request('reviews.setWriting', {
        sessionId: world.session.id,
        editor,
        writing,
      });

    it('waits, and tells the owner to finish the review', async () => {
      await type(true);
      await assess(approve);
      await settle();
      expect(approvals()).toEqual([]);
      expect(await view()).toMatchObject({
        approval: { waitsOn: 'unfinished' },
        advice: {
          outcome: 'finish_review',
          reason: expect.stringContaining('Finish your review: 1 comment not sent.'),
        },
      });
      await type(false);
      await settle();
      expect(approvals()).toHaveLength(1);
    });

    it('counts that comment once, also when it is in the review already', async () => {
      await draft();
      await type(true);
      await assess(approve);
      expect((await view()).advice!.reason).toContain('1 comment not sent.');
    });

    it('waits until they finished in each window', async () => {
      await type(true);
      await type(true, 'second');
      await type(false, 'second');
      await assess(approve);
      await settle();
      expect(approvals()).toEqual([]);
      await type(false);
      await settle();
      expect(approvals()).toHaveLength(1);
    });

    it('waits also when they start during the last look at the pull request', async () => {
      const { host } = world.env;
      const read = host.pullRequestForReview.bind(host);
      host.pullRequestForReview = async (...params) => {
        await type(true);
        return read(...params);
      };
      await assess(approve);
      await settle();
      expect(approvals()).toEqual([]);
    });

    it('waits also when they start while the host prepares the approval', async () => {
      const { host } = world.env;
      const send = host.submitReview.bind(host);
      host.submitReview = async (input) => {
        await type(true);
        return send(input);
      };
      await assess(approve);
      await settle();
      expect(approvals()).toEqual([]);
      expect(record().following).toMatchObject({ approvals: [], refused: null });
    });

    it('waits no longer once the app stops to say so', async () => {
      await type(true);
      await assess(approve);
      const later = Date.now() + 5 * 60_000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
      await settle().finally(() => clock.mockRestore());
      expect(approvals()).toHaveLength(1);
    });
  });

  it('does not go out when the owner reopens a thread during the last look', async () => {
    await poll([thread('T_1', [asked()], 'owner')]);
    const { host, client } = world.env;
    const read = host.pullRequestForReview.bind(host);
    let reopened: Promise<unknown> | null = null;
    host.pullRequestForReview = async (...params) => {
      reopened ??= client.request('reviews.resolveThread', {
        sessionId: world.session.id,
        threadId: 'T_1',
        resolved: false,
      });
      await client.request('config.get', {});
      return read(...params);
    };
    await assess(approve);
    await settle();
    expect(reopened).not.toBeNull();
    await reopened;
    expect(approvals()).toEqual([]);
  });

  it('comes after the owner settled the last concern, once the agent agrees', async () => {
    const threads = [thread('T_1', [asked()])];
    await poll(threads);
    await poll([thread('T_1', [asked(), comment('a', world.author)])]);
    const open = [thread('T_1', [asked(), comment('a', world.author)])];
    await poll(open);
    await assess({ concerns: [decide('T_1', { decision: 'ask_owner' })], outcome: 'ask_owner' });
    const before = sends().length;
    await world.env.client.request('reviews.settle', {
      sessionId: world.session.id,
      id: 'T_1',
      settled: true,
    });
    await settle();
    expect(approvals()).toEqual([]);
    await poll(open);
    expect(sends().slice(before)).toEqual([
      expect.stringContaining('The owner settled or removed the last open concern.'),
    ]);
    await assess(approve);
    await settle();
    expect(approvals()).toHaveLength(1);
  });

  describe('with "Ask me first"', () => {
    beforeEach(() => allow('ask'));

    it('sends nothing to the host, and leaves the approval to the owner', async () => {
      const threads = [thread('T_1', [asked(), comment('a', world.author)])];
      await poll(threads);
      await assess({ ...approve, concerns: [decide('T_1')] });
      await settle();
      expect([approvals(), world.env.host.writes]).toEqual([[], []]);
      const { head, base, advice, approval } = await view();
      expect(advice).toMatchObject({ outcome: 'approve' });
      expect(approval).toMatchObject({ permission: 'ask', waitsOn: 'permission' });
      await world.env.client.request('reviews.submit', {
        sessionId: world.session.id,
        event: 'approve',
        body: '',
        head,
        base,
        comments: [],
      });
      expect(approvals()).toEqual([head]);
      expect(world.env.host.writes).toEqual(['resolve T_1']);
      expect((await view()).approval).toMatchObject({ permission: 'ask', sent: [] });
    });

    it('goes out once the owner allows it', async () => {
      await assess(approve);
      await allow('after_review');
      await settle();
      expect(approvals()).toHaveLength(1);
    });
  });

  describe('a thread that the agent settled', () => {
    const settled = async () => {
      const threads = [
        thread('T_1', [asked(), comment('a', world.author)]),
        thread('T_2', [asked(), comment('b', world.author)]),
      ];
      await poll(threads);
      await assess({
        concerns: [decide('T_1'), decide('T_2', { decision: 'waiting' })],
      });
      await settle();
      return threads;
    };

    it('is resolved on the host, and stays the decision of the agent', async () => {
      await settled();
      expect(world.env.host.writes).toEqual(['resolve T_1']);
      const { concerns, hostThreads } = await view();
      expect(concerns).toMatchObject([
        { id: 'T_1', group: 'settled', settledBy: 'agent', note: 'The text is lower case now.' },
        { id: 'T_2', group: 'waiting' },
      ]);
      expect(hostThreads.map(({ resolved }) => resolved)).toEqual([true, false]);
      expect((await view()).approval!.waitsOn).toBe('concerns');
    });

    it.each(['after_review', 'ask'] as const)(
      'stays open on the host when the author answered since, with the permission %s',
      async (permission) => {
        await allow(permission);
        const first = [asked(), comment('a', world.author)];
        await poll([thread('T_1', first)]);
        await assess({ ...approve, concerns: [decide('T_1')] });
        answer([thread('T_1', [...first, comment('b', world.author)])]);
        if (permission === 'ask') {
          const { head, base } = await view();
          await world.env.client.request('reviews.submit', {
            sessionId: world.session.id,
            event: 'approve',
            body: '',
            head,
            base,
            comments: [],
          });
        } else await settle();
        expect(world.env.host.writes).toEqual([]);
      },
    );

    it('stays open after a push until the agent looked at it again', async () => {
      await allow('ask');
      const threads = [thread('T_1', [asked(), comment('a', world.author)])];
      await poll(threads);
      await assess({ ...approve, concerns: [decide('T_1')] });
      const head = push({ 'added.txt': 'new\nmore\n' });
      answer(threads, { headRefOid: head });
      await allow('after_review');
      await settle();
      expect((await view()).head).toBe(head);
      expect(world.env.host.writes).toEqual([]);
      await poll(threads, { headRefOid: head });
      await assess({ ...approve, concerns: [decide('T_1')] });
      await settle();
      expect(world.env.host.writes).toEqual(['resolve T_1']);
    });

    it('stays open when the owner wants to review first, and did not yet', async () => {
      const { host, daemon } = world.env;
      const threads = [thread('T_1', [asked(), comment('a', world.author)])];
      const reviews = { nodes: [] };
      daemon.store.updateReview(world.session.id, { reviewedHead: null });
      await allow('ask');
      await poll(threads, { reviews });
      await allow('without_review');
      await poll(threads, { reviews });
      const last = host.answer;
      let changes: Promise<unknown> | null = null;
      host.answer = (...params) => {
        changes ??= daemon.reviewSessions.setPermission({
          sessionId: world.session.id,
          permission: 'after_review',
        });
        return last(...params);
      };
      await assess({ ...approve, concerns: [decide('T_1')] });
      await settle();
      await changes;
      expect(record().reviewedHead).toBeNull();
      expect(host.writes).toEqual([]);
      host.answer = last;
      await allow('without_review');
      await settle();
      expect(host.writes).toEqual(['resolve T_1']);
    });

    it('is not resolved any more once the owner wants to be asked', async () => {
      const { host, daemon } = world.env;
      const resolve = host.setResolved.bind(host);
      let asks: Promise<unknown> | null = null;
      host.setResolved = async (id, resolved) => {
        asks ??= daemon.reviewSessions.setPermission({
          sessionId: world.session.id,
          permission: 'ask',
        });
        await resolve(id, resolved);
      };
      await poll(['T_1', 'T_2'].map((id) => thread(id, [asked(), comment(id, world.author)])));
      await assess({ concerns: [decide('T_1'), decide('T_2')] });
      await settle();
      await asks;
      expect(host.writes).toEqual(['resolve T_1']);
    });

    describe('that sessionhub closed after an answer on the pull request', () => {
      const EDITED = '2027-01-01T00:00:00Z';
      const T_1 = { id: 'T_1' };
      let question: ReturnType<typeof comment>;
      let answered: ReturnType<typeof comment>;
      const onHost = (...nodes: Array<ReturnType<typeof comment>>) => ({
        comments: { totalCount: nodes.length, nodes },
      });
      const closed = (...replies: Array<ReturnType<typeof comment>>) => [
        thread('T_1', [question, ...replies], 'owner'),
      ];

      beforeEach(async () => {
        question = asked();
        answered = comment('IC_a', world.author, 'The queue is gone.');
        await poll([thread('T_1', [question])], onHost(answered));
        await assess({ concerns: [decide('T_1', { answers: ['IC_a'] })] });
        await settle();
        expect(world.env.host.writes).toEqual(['resolve T_1']);
        const { concerns } = await poll(closed(), onHost(answered));
        expect(concerns).toEqual([
          expect.objectContaining({ ...T_1, group: 'settled', settledBy: 'agent' }),
        ]);
      });

      it.each([
        ['deleted', () => []],
        ['edited', () => [{ ...answered, body: 'Or not?', lastEditedAt: EDITED }]],
      ])('is assessed again after the answer was %s', async (_, after) => {
        const { concerns } = await poll(closed(), onHost(...after()));
        expect(concerns).toMatchObject([{ ...T_1, checking: true }]);
        expect(sends().at(-1)).toContain('T_1 ·');
        await expect(assess(approve)).rejects.toThrow('T_1');
        // Without the agent, the owner sees that nobody confirmed it.
        const running = vi.spyOn(world.env.daemon.sessions, 'agentRunning').mockReturnValue(false);
        expect((await view()).concerns).toEqual([{ ...T_1, kind: 'thread', group: 'waiting' }]);
        running.mockRestore();
        const found = { decision: 'waiting' as const, note: 'Not done.' };
        await assess({ concerns: [decide('T_1', found)] });
        // The author sees a closed thread, so the owner has to go on with it.
        expect((await view()).concerns).toMatchObject([
          { ...T_1, group: 'needs_you', note: 'Not done.' },
        ]);
      });

      it('is assessed again after a reply of the owner', async () => {
        const reply = comment('r', 'owner', 'It is still there.');
        const { concerns } = await poll(closed(reply), onHost(answered));
        expect(concerns).toMatchObject([{ ...T_1, checking: true }]);
        expect(sends().at(-1)).toContain('The owner replied in the thread T_1');
      });

      it('needs the owner when the author reopened it and closed it between two reads', async () => {
        vi.spyOn(world.env.daemon.sessions, 'agentRunning').mockReturnValue(false);
        const { concerns } = await poll([thread('T_1', [question], world.author)], onHost());
        expect(concerns).toMatchObject([{ ...T_1, group: 'needs_you' }]);
      });

      it.each(['the app', 'the host'])(
        'is the decision of the owner after they reopen it in %s and close it',
        async (where) => {
          if (where === 'the app')
            await world.env.client.request('reviews.resolveThread', {
              sessionId: world.session.id,
              threadId: 'T_1',
              resolved: false,
            });
          await poll([thread('T_1', [question])], onHost(answered));
          await poll(closed(), onHost(answered));
          const { concerns } = await poll(closed(), onHost());
          expect(concerns).toEqual([
            { ...T_1, kind: 'thread', group: 'settled', settledBy: 'you' },
          ]);
        },
      );
    });

    it('stays settled in sessionhub when the owner cannot resolve it', async () => {
      let tries = 0;
      world.env.host.setResolved = async () => {
        tries += 1;
        throw new Error('Not allowed');
      };
      const threads = await settled();
      for (let index = 0; index < 5; index += 1) {
        await poll(threads);
        await settle();
      }
      expect(tries).toBe(3);
      expect((await view()).concerns![0]).toMatchObject({ group: 'settled', settledBy: 'agent' });
    });
  });

  describe('without an answer of the host', () => {
    it('is found by the next read, and never sent twice', async () => {
      const { host } = world.env;
      const send = host.submitReview.bind(host);
      host.submitReview = async (input) => {
        await send(input);
        throw new Error(MAY_HAVE_PUBLISHED_TEXT);
      };
      await assess(approve);
      await settle();
      await settle();
      expect((await view()).approval!.sent).toEqual([]);
      expect(world.alerts).toEqual([]);
      await poll([]);
      await settle();
      expect(approvals()).toHaveLength(1);
      expect((await view()).approval!.sent).toMatchObject([{ reviewId: 'PRR_1' }]);
      expect(world.alerts).toMatchObject([{ title: expect.stringMatching(/Approved for you$/) }]);
      expect((await view()).reviewedHead).toBe(world.env.repo.head);
    });

    it('is no review of the owner, also when a push dismissed it before the next read', async () => {
      const { host } = world.env;
      const send = host.submitReview.bind(host);
      host.submitReview = async (input) => {
        await send(input);
        throw new Error(MAY_HAVE_PUBLISHED_TEXT);
      };
      const first = push({ 'added.txt': 'new\nmore\n' });
      await poll([], { headRefOid: first });
      await assess(approve);
      await settle();
      const nodes = ownReviews().map((each) =>
        each.id === 'PRR_1' ? { ...each, state: 'DISMISSED' } : each,
      );
      const head = push({ 'added.txt': 'new\nmore\n1\n' });
      const { approval, reviewedHead } = await poll([], { headRefOid: head, reviews: { nodes } });
      expect(reviewedHead).toBe(world.env.repo.head);
      expect(approval!.sent).toMatchObject([{ reviewId: 'PRR_1', reason: 'All is settled.' }]);
    });

    it.each(['comments on lines', 'replies'])(
      'is not the approval of the owner that has only %s',
      async (kind) => {
        const { host } = world.env;
        const head = push({ 'added.txt': 'new\nmore\n' });
        await poll([], { headRefOid: head });
        host.submitFail = new Error(MAY_HAVE_PUBLISHED_TEXT);
        await assess(approve);
        await settle();
        const at = new Date(Date.now() + 1000).toISOString();
        const sent = { ...ownReview('R_2', 'APPROVED', head, at), comments: { totalCount: 1 } };
        const startedBy = kind === 'replies' ? 'R_1' : 'R_2';
        const reviewOf = { nodes: [{ pullRequestReview: { id: startedBy } }] };
        const { approval, reviewedHead } = await poll([{ ...thread('T_1', [asked()]), reviewOf }], {
          headRefOid: head,
          reviews: { nodes: [...ownReviews(), sent] },
        });
        expect(approval!.sent).toEqual([]);
        expect(reviewedHead).toBe(head);
      },
    );

    it('goes out again when the next read does not find it', async () => {
      const { host } = world.env;
      host.submitFail = new Error(MAY_HAVE_PUBLISHED_TEXT);
      await assess(approve);
      await settle();
      host.submitFail = null;
      await settle();
      expect(approvals()).toEqual([]);
      await poll([]);
      await settle();
      expect(approvals()).toHaveLength(1);
    });
  });

  it('becomes a task of the owner after the host refused it three times', async () => {
    world.env.host.submitFail = new Error('Review not allowed');
    await assess(approve);
    for (let index = 0; index < 4; index += 1) {
      await settle();
      await poll([]);
    }
    await settle();
    expect(record().following.refused).toMatchObject({ tries: 3 });
    expect(await view()).toMatchObject({
      approval: { waitsOn: 'failed' },
      advice: { reason: 'sessionhub could not approve it: Review not allowed' },
    });
  });

  it('waits for a review of the owner that is open on the host', async () => {
    await poll([], { ownPending: { totalCount: 1 } });
    await assess(approve);
    await settle();
    expect(approvals()).toEqual([]);
    expect((await view()).approval!.waitsOn).toBe('pending');
  });

  describe('without a review of the owner', () => {
    const none = { reviews: { nodes: [] } };
    beforeEach(async () => {
      world.env.daemon.store.updateReview(world.session.id, {
        reviewedHead: null,
        coveredReview: null,
        following: NOT_FOLLOWED,
      });
      await poll([], none);
    });

    it('needs the permission for it, and the agent goes through everything first', async () => {
      const before = sends().length;
      await poll([], none);
      expect(sends()).toHaveLength(before);
      await expect(assess(approve)).rejects.toMatchObject({ code: 'invalid' });
      await allow('without_review');
      await poll([], none);
      expect(sends().slice(before)).toEqual([
        expect.stringContaining('Go through all of its changes first.'),
      ]);
      await assess(approve);
      await settle();
      expect(approvals()).toEqual([world.env.repo.head]);
    });

    it('tells the owner at once that the agent wants them to look', async () => {
      await allow('without_review');
      await assess({ outcome: 'ask_owner', reason: 'The retry has no limit.' });
      expect((await view()).advice).toMatchObject({ outcome: 'ask_owner' });
      expect(world.alerts).toMatchObject([
        { title: expect.stringMatching(/: Your decision$/), body: 'The retry has no limit.' },
      ]);
    });

    it('comes only from the owner once they want to review first', async () => {
      await allow('without_review');
      await assess(approve);
      await settle();
      await allow('after_review');
      const nodes = [
        ownReview('PRR_1', 'DISMISSED', world.env.repo.head, new Date().toISOString()),
      ];
      const head = push({ 'added.txt': 'new\nmore\n' });
      await poll([], { reviews: { nodes }, headRefOid: head });
      await assess(approve);
      await settle();
      expect(approvals()).toEqual([world.env.repo.head]);
      expect(await view()).toMatchObject({
        approval: { waitsOn: 'review' },
        advice: { outcome: 'approve' },
      });
      expect(world.alerts.at(-1)).toMatchObject({
        title: expect.stringMatching(/: Ready to approve$/),
      });
    });

    it('is followed after the approval, and still no review of the owner', async () => {
      await allow('without_review');
      await assess(approve);
      await settle();
      const nodes = [ownReview('PRR_1', 'APPROVED', world.env.repo.head, new Date().toISOString())];
      const head = push({ 'added.txt': 'new\nmore\n' });
      await poll([], { reviews: { nodes }, headRefOid: head });
      expect(await view()).toMatchObject({ reviewedHead: null, approval: { waitsOn: 'agent' } });
    });
  });

  it('shows whose turn it is, also while an earlier approval counts', async () => {
    const turn = async () =>
      (await world.env.client.request('sessions.list', {})).find(
        ({ id }) => id === world.session.id,
      )!.review!.turn;
    await assess();
    expect(await turn()).toBe('author');
    await assess(approve);
    await settle();
    expect(await turn()).toBeUndefined();
    await poll([]);
    expect(await turn()).toBe('approved');
    await poll([], { headRefOid: push({ 'added.txt': 'new\nmore\n' }) });
    expect(await turn()).toBe('agent');
    vi.spyOn(world.env.daemon.sessions, 'agentRunning').mockReturnValue(false);
    expect(await turn()).toBe('stopped');
  });

  it('follows the choice of Submit', async () => {
    const submit = (approveWhenSettled?: boolean) =>
      world.env.client.request('reviews.submit', {
        sessionId: world.session.id,
        event: 'request_changes',
        body: 'Please fix.',
        head: record().head,
        ...(approveWhenSettled === undefined ? {} : { approveWhenSettled }),
      });
    const permission = async () => (await view()).approval!.permission;
    const kept = async () =>
      (await world.env.client.request('config.get', {})).reviews.follow.approve;
    await submit(false);
    expect(await permission()).toBe('ask');
    expect(await kept()).toBe(false);
    await submit();
    expect(await permission()).toBe('ask');
    await submit(true);
    expect(await permission()).toBe('after_review');
    expect(await kept()).toBe(true);
    await allow('without_review');
    await submit(true);
    expect(await permission()).toBe('without_review');
  });
});
