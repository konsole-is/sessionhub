import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RpcError, type ParamsOf, type Session } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { reviewDaemon } from '../../test/review-daemon.ts';
import type { ReviewCommentRecord } from '../store/store.ts';

describe('reviews.submit', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
  });

  afterEach(() => env.close());

  const comment = (patch: Partial<ReviewCommentRecord> = {}) =>
    env.daemon.store.insertReviewComment(session.id, {
      sessionId: session.id,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      replyTo: null,
      body: 'Keep it lower case.',
      origin: 'you',
      state: 'draft',
      outdated: false,
      writtenAt: env.repo.head,
      ...patch,
    });
  const submit = (patch: Partial<Omit<ParamsOf<'reviews.submit'>, 'sessionId'>> = {}) =>
    env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'approve',
      body: 'Thanks.',
      head: env.repo.head,
      ...patch,
    });
  const pinnedBase = () => env.daemon.store.review(session.id)!.base;
  const states = () => env.daemon.store.reviewComments(session.id).map((each) => each.state);

  it('sends every draft that is not outdated in one review at the pinned head', async () => {
    comment();
    comment({ fromLine: 1, toLine: 3, body: 'A range.' });
    comment({ replyTo: 'PRRT_1', fromLine: null, toLine: null, body: 'Agreed.' });
    comment({ outdated: true, body: 'Outdated.' });
    comment({ state: 'proposed', body: 'Proposed.' });
    comment({ state: 'rejected', body: 'Rejected.' });
    env.daemon.store.updateReview(session.id, { pendingReview: true });
    const result = await submit({ event: 'request_changes' });
    expect(result.submitted).toBe(3);
    expect(env.host.submitted).toEqual([
      {
        slug: 'acme/widgets',
        number: 1,
        commit: env.repo.head,
        event: 'request_changes',
        body: 'Thanks.',
        threads: [
          { path: 'changed.txt', line: 2, startLine: null, body: 'Keep it lower case.' },
          { path: 'changed.txt', line: 3, startLine: 1, body: 'A range.' },
        ],
        replies: [{ threadId: 'PRRT_1', body: 'Agreed.' }],
      },
    ]);
    expect(states()).toEqual([
      'submitted',
      'submitted',
      'submitted',
      'draft',
      'proposed',
      'rejected',
    ]);
    const view = await env.client.request('reviews.get', { sessionId: session.id });
    expect(view.reviewedHead).toBe(env.repo.head);
    expect(env.daemon.store.review(session.id)).toMatchObject({
      reviewedBase: env.repo.mergeBase,
      coveredReview: result.reviewId,
    });
    expect(view.pendingReview).toBe(false);
  });

  it('drops the undecided suggestions that the owner saw, and keeps a later one', async () => {
    comment();
    const seen = comment({ state: 'proposed', body: 'Seen.' });
    const changed = comment({ state: 'proposed', outdated: true, body: 'Its code changed.' });
    const later = comment({ state: 'proposed', body: 'Not on screen yet.' });
    await submit({ undecided: [seen.id, changed.id] });
    const state = (id: number) => env.daemon.store.reviewComment(id)!;
    expect(state(seen.id)).toMatchObject({ state: 'rejected', rejectedFrom: null });
    expect(state(changed.id)).toMatchObject({ state: 'rejected', rejectedFrom: null });
    expect(state(later.id).state).toBe('proposed');
  });

  it('drops no suggestion when the Submit fails', async () => {
    const { id } = comment({ state: 'proposed' });
    env.host.submitFail = new Error('GitHub is down');
    await expect(submit({ undecided: [id] })).rejects.toThrow('GitHub is down');
    expect(states()).toEqual(['proposed']);
  });

  it('takes no comment out of the review for an id that is no suggestion', async () => {
    const { id } = comment();
    expect(await submit({ undecided: [id, 999] })).toMatchObject({ submitted: 1 });
    expect(states()).toEqual(['submitted']);
  });

  it('shows the proposed overall comment in the view until a Submit sends a review', async () => {
    const proposedReview = {
      body: 'Two concerns.',
      event: 'request_changes' as const,
      at: 9,
      head: env.repo.head,
      base: pinnedBase(),
    };
    env.daemon.store.updateReview(session.id, { proposedReview });
    const before = await env.client.request('reviews.get', { sessionId: session.id });
    expect(before.proposedReview).toEqual(proposedReview);
    await submit();
    const after = await env.client.request('reviews.get', { sessionId: session.id });
    expect(after.proposedReview).toBeNull();
  });

  it('keeps the proposed overall comment when the Submit fails', async () => {
    const proposedReview = {
      body: 'Two concerns.',
      event: 'comment' as const,
      at: 9,
      head: env.repo.head,
      base: pinnedBase(),
    };
    env.daemon.store.updateReview(session.id, { proposedReview });
    env.host.submitFail = new Error('GitHub is down');
    await expect(submit()).rejects.toThrow('GitHub is down');
    expect(env.daemon.store.review(session.id)!.proposedReview).toEqual(proposedReview);
  });

  it('keeps an overall comment that the session proposes while a Submit goes out', async () => {
    env.daemon.store.updateReview(session.id, {
      proposedReview: {
        body: 'Sent with this Submit.',
        event: 'comment',
        at: 1,
        head: env.repo.head,
        base: pinnedBase(),
      },
    });
    let open!: () => void;
    env.host.submitGate = new Promise((resolve) => (open = resolve));
    const first = submit();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const next = {
      body: 'One more concern.',
      event: 'request_changes' as const,
      at: 2,
      head: env.repo.head,
      base: pinnedBase(),
    };
    const proposing = env.daemon.reviewSessions.storeProposals(session.id, [], next);
    await new Promise((resolve) => setTimeout(resolve, 50));
    open();
    await first;
    await proposing;
    expect(env.daemon.store.review(session.id)!.proposedReview).toEqual(next);
  });

  it('refuses an overall comment that reviewed another diff, and hides one after the diff changes', async () => {
    const proposal = { body: 'Approve.', event: 'approve' as const, at: 1 };
    const atHead = { ...proposal, head: env.repo.head, base: pinnedBase() };
    for (const stale of [
      { ...atHead, head: env.repo.mergeBase },
      { ...atHead, base: 'c'.repeat(40) },
    ]) {
      expect(await env.daemon.reviewSessions.storeProposals(session.id, [], stale)).toBe(false);
      expect(env.daemon.store.review(session.id)!.proposedReview).toBeNull();
      env.daemon.store.updateReview(session.id, { proposedReview: stale });
      const view = await env.client.request('reviews.get', { sessionId: session.id });
      expect(view.proposedReview).toBeNull();
      env.daemon.store.updateReview(session.id, { proposedReview: null });
    }
    expect(await env.daemon.reviewSessions.storeProposals(session.id, [], atHead)).toBe(true);
  });

  it('refuses a head that is not the pinned head with outdated, before it calls the host', async () => {
    comment();
    env.host.submitFail = new Error('the host was called');
    await expect(submit({ head: env.repo.mergeBase })).rejects.toMatchObject({ code: 'outdated' });
    expect(states()).toEqual(['draft']);
  });

  it('refuses a base that is not the pinned base with outdated, before it calls the host', async () => {
    comment();
    env.host.submitFail = new Error('the host was called');
    await expect(submit({ base: 'c'.repeat(40) })).rejects.toMatchObject({ code: 'outdated' });
    expect(states()).toEqual(['draft']);
    env.host.submitFail = null;
    await submit({ base: pinnedBase() });
    expect(states()).toEqual(['submitted']);
  });

  it.each(['unverified base', 'different base', 'different branch', 'new head'])(
    'keeps drafts local until the host target matches the pins (%s)',
    async (change) => {
      comment();
      const { store } = env.daemon;
      const { hostData, base, baseRefName, head } = store.review(session.id)!;
      const name = change === 'different branch' ? 'develop' : baseRefName;
      const mergeBase = change === 'different base' ? env.repo.baseTip : base;
      const openTarget = { name, mergeBase: change === 'unverified base' ? null : mergeBase };
      const headRefOid = change === 'new head' ? env.repo.baseTip : head;
      store.updateReview(session.id, { hostData: { ...hostData, headRefOid, openTarget } });
      await expect(submit({ base })).rejects.toMatchObject({ code: 'outdated' });
      expect(env.host.submitted).toEqual([]);
      expect(states()).toEqual(['draft']);
      store.updateReview(session.id, {
        hostData: {
          ...hostData,
          headRefOid: head,
          openTarget: { name: baseRefName, mergeBase: base },
        },
      });
      await submit({ base });
      expect(states()).toEqual(['submitted']);
    },
  );

  it.each(['head', 'branch', 'merge base', 'unknown tip', 'closed'])(
    'refuses a first approval when the live diff cannot be verified (%s)',
    async (change) => {
      const { host, repo } = env;
      const pr = host.reviewable.get('acme/widgets#1')!;
      if (change === 'head') pr.headRefOid = repo.baseTip;
      if (change === 'branch') pr.baseRefName = 'develop';
      if (change === 'merge base') pr.baseRefOid = repo.head;
      if (change === 'unknown tip') pr.baseRefOid = 'c'.repeat(40);
      if (change === 'closed') pr.state = 'closed';
      await expect(submit()).rejects.toMatchObject({ code: 'outdated' });
      expect(host.submitted).toEqual([]);
      expect(env.daemon.store.review(session.id)!.reviewedHead).toBeNull();
    },
  );

  it.each(['comment', 'request_changes'] as const)(
    'checks the live target for an overall-only %s before recording a review',
    async (event) => {
      const { daemon, host } = env;
      const pr = host.reviewable.get('acme/widgets#1')!;
      pr.baseRefName = 'develop';
      await expect(
        submit({ event, base: pinnedBase(), baseRefName: 'main' }),
      ).rejects.toMatchObject({
        code: 'outdated',
      });
      expect(host.submitted).toEqual([]);
      expect(daemon.store.review(session.id)!.reviewedHead).toBeNull();
    },
  );

  it.each(['comment', 'request_changes'] as const)(
    'requires the displayed target after a retarget for an overall-only %s',
    async (event) => {
      const { daemon, host } = env;
      const { following, base } = daemon.store.review(session.id)!;
      host.reviewable.get('acme/widgets#1')!.baseRefName = 'develop';
      daemon.store.updateReview(session.id, {
        baseRefName: 'develop',
        following: { ...following, retargetedAt: Date.now() },
      });
      for (const seen of [{ base, baseRefName: 'main' }, { base }, { baseRefName: 'develop' }])
        await expect(submit({ event, ...seen })).rejects.toMatchObject({ code: 'outdated' });
      expect(host.submitted).toEqual([]);
      expect(daemon.store.review(session.id)!.reviewedHead).toBeNull();
      const sent = await submit({ event, base, baseRefName: 'develop' });
      expect(daemon.store.review(session.id)!.coveredReview).toBe(sent.reviewId);
    },
  );

  it('accepts a new target tip when the live diff still matches the pins', async () => {
    env.host.reviewable.get('acme/widgets#1')!.baseRefOid = pinnedBase();
    await submit();
    expect(env.host.submitted).toHaveLength(1);
  });

  it.each(['comment', 'reply', 'request_changes'] as const)(
    'blocks approval but allows %s while the discussion is pending',
    async (kind) => {
      const { daemon, host } = env;
      const { hostData } = daemon.store.review(session.id)!;
      daemon.store.updateReview(session.id, { hostData: { ...hostData, discussionPending: true } });
      if (kind === 'reply') comment({ replyTo: 'PRRT_1', toLine: null });
      else comment();
      await expect(submit()).rejects.toThrow(/discussion/i);
      expect(host.submitted).toEqual([]);
      expect(states()).toEqual(['draft']);
      const event = kind === 'request_changes' ? kind : 'comment';
      await submit({ event, body: kind === 'reply' ? '' : 'Check empty rows.' });
      expect(host.submitted).toMatchObject([{ event }]);
      expect(states()).toEqual(['submitted']);
    },
  );

  it('keeps new inline comments local if the live pull request cannot be read', async () => {
    comment();
    env.host.reviewFail = new Error('GitHub is down');
    await expect(submit({ event: 'request_changes' })).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(env.host.submitted).toEqual([]);
    expect(states()).toEqual(['draft']);
  });

  it.each(['before poll', 'during fetch'] as const)(
    'holds back new inline comments after a retarget (%s)',
    async (when) => {
      comment();
      const { host, daemon } = env;
      if (when === 'before poll') host.reviewable.get('acme/widgets#1')!.baseRefName = 'develop';
      else {
        const { hostData } = daemon.store.review(session.id)!;
        daemon.store.updateReview(session.id, {
          hostData: { ...hostData, openTarget: { name: 'develop', mergeBase: null } },
        });
      }
      await expect(submit({ event: 'comment' })).rejects.toMatchObject({ code: 'outdated' });
      expect(host.submitted).toEqual([]);
      expect(states()).toEqual(['draft']);
    },
  );

  it.each([
    ['approve', 'branch'],
    ['approve', 'merge base'],
    ['approve', 'new tip with the same merge base'],
    ['comment', 'head'],
    ['comment', 'missing target'],
    ['comment', 'branch'],
    ['request_changes', 'branch'],
  ] as const)(
    'rechecks the diff in the final pending review read (%s, %s)',
    async (event, change) => {
      const { host, repo } = env;
      comment({ replyTo: 'PRRT_1', toLine: null });
      const inline = event === 'comment' && change !== 'branch';
      if (inline) comment();
      const send = host.submitReview.bind(host);
      vi.spyOn(host, 'submitReview').mockImplementationOnce((input) =>
        send({
          ...input,
          beforePublish: async () => {
            await input.beforePublish?.();
            const pr = host.reviewable.get('acme/widgets#1')!;
            if (change === 'branch') pr.baseRefName = 'develop';
            if (change === 'merge base') pr.baseRefOid = repo.head;
            if (change === 'new tip with the same merge base') pr.baseRefOid = repo.mergeBase;
            if (change === 'head') pr.headRefOid = repo.baseTip;
            if (change === 'missing target') host.reviewable.delete('acme/widgets#1');
          },
        }),
      );
      await expect(submit({ event })).rejects.toMatchObject({ code: 'outdated' });
      expect(host.submitted).toEqual([]);
      expect(host.unpublished).toBeNull();
      expect(env.daemon.store.review(session.id)!.following.approvedDiff).toBeUndefined();
      expect(states()).toEqual(inline ? ['draft', 'draft'] : ['draft']);
    },
  );

  it('allows a reply by thread ID while a changed target needs verification', async () => {
    comment({ replyTo: 'PRRT_1', toLine: null });
    const { host, daemon } = env;
    const { hostData } = daemon.store.review(session.id)!;
    daemon.store.updateReview(session.id, {
      hostData: { ...hostData, openTarget: { name: 'develop', mergeBase: null } },
    });
    host.reviewFail = new Error('The target is unavailable.');
    await submit({ event: 'comment', body: '' });
    expect(host.submitted[0]!.replies).toEqual([
      { threadId: 'PRRT_1', body: 'Keep it lower case.' },
    ]);
  });

  it('takes only a Comment review on the own pull request of the owner', async () => {
    env.daemon.store.updateReview(session.id, { isOwn: true });
    for (const event of ['approve', 'request_changes'] as const)
      await expect(submit({ event })).rejects.toMatchObject({ code: 'invalid' });
    expect(env.host.submitted).toEqual([]);
    expect(await submit({ event: 'comment' })).toMatchObject({ submitted: 0 });
  });

  it('refuses a merged or a closed pull request', async () => {
    for (const state of ['merged', 'closed'] as const) {
      env.daemon.store.updateReview(session.id, { state });
      await expect(submit()).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(env.host.submitted).toEqual([]);
  });

  it('keeps the drafts and the review when the owner has a pending review', async () => {
    comment();
    env.host.submitFail = new RpcError(
      'You have a pending review on this pull request on GitHub. Submit or discard it there first.',
      'pending_review',
    );
    await expect(submit()).rejects.toMatchObject({ code: 'pending_review' });
    expect(states()).toEqual(['draft']);
    expect(env.daemon.store.review(session.id)!.reviewedHead).toBeNull();
  });

  it('refuses a second Submit while the first runs', async () => {
    comment();
    let open!: () => void;
    env.host.submitGate = new Promise((resolve) => (open = resolve));
    const first = submit();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(submit()).rejects.toMatchObject({ code: 'invalid' });
    open();
    expect(await first).toMatchObject({ submitted: 1 });
    expect(env.host.submitted).toHaveLength(1);
  });

  it('makes an edit, a delete and a new draft wait for a running Submit', async () => {
    const sent = comment({ body: 'Sent as written.' });
    const other = comment({ body: 'Also sent.' });
    let open!: () => void;
    env.host.submitGate = new Promise((resolve) => (open = resolve));
    const first = submit();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const update = (params: Omit<ParamsOf<'reviews.updateComment'>, 'sessionId'>) =>
      env.client.request('reviews.updateComment', { sessionId: session.id, ...params });
    const edit = update({ id: sent.id, action: 'edit', body: 'Changed while it went out.' });
    const remove = update({ id: other.id, action: 'delete' });
    // They can be refused before the Submit answers, because it reads the host again first.
    const refused = Promise.all([
      expect(edit).rejects.toMatchObject({ code: 'invalid' }),
      expect(remove).rejects.toMatchObject({ code: 'invalid' }),
    ]);
    const added = env.client.request('reviews.addDraft', {
      sessionId: session.id,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      head: env.repo.head,
      body: 'Written while it went out.',
      origin: 'you',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    open();
    expect(await first).toMatchObject({ submitted: 2 });
    await refused;
    expect(await added).toMatchObject({ state: 'draft' });
    expect(env.host.submitted[0]!.threads.map((thread) => thread.body)).toEqual([
      'Sent as written.',
      'Also sent.',
    ]);
    expect(
      env.daemon.store.reviewComments(session.id).map(({ body, state }) => ({ body, state })),
    ).toEqual([
      { body: 'Sent as written.', state: 'submitted' },
      { body: 'Also sent.', state: 'submitted' },
      { body: 'Written while it went out.', state: 'draft' },
    ]);
  });
});
