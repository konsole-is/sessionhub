import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  reviewProposeMessage,
  type HostReviewThread,
  type Notifications,
  type ParamsOf,
  type Session,
} from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { reviewDaemon, waitFor } from '../../test/review-daemon.ts';

const thread = (patch: Partial<HostReviewThread> = {}): HostReviewThread => ({
  id: 'PRRT_1',
  path: 'changed.txt',
  startLine: 1,
  line: 2,
  resolved: false,
  outdated: false,
  comments: [
    {
      id: 'C_1',
      author: { login: 'hubot', bot: false },
      body: 'Why upper case?',
      createdAt: 1,
      editedAt: null,
    },
  ],
  reviewId: 'R_1',
  ...patch,
});

describe('drafts and comment actions', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;
  let changes: Notifications['changed'][];

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
    changes = [];
    env.daemon.notifier.on('changed', (change) => changes.push(change));
  });

  afterEach(() => env.close());

  const draft = (patch: Partial<Extract<ParamsOf<'reviews.addDraft'>, { path: string }>> = {}) =>
    env.client.request('reviews.addDraft', {
      sessionId: session.id,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      head: env.repo.head,
      body: 'Keep this lower case.',
      origin: 'you',
      ...patch,
    });
  const update = (params: Omit<ParamsOf<'reviews.updateComment'>, 'sessionId'>) =>
    env.client.request('reviews.updateComment', { sessionId: session.id, ...params });
  const view = () => env.client.request('reviews.get', { sessionId: session.id });
  /** A proposal of the review session, as propose_review_comments stores it. */
  const proposal = () =>
    env.daemon.store.insertReviewComment(session.id, {
      sessionId: session.id,
      path: 'changed.txt',
      fromLine: 1,
      toLine: 3,
      replyTo: null,
      body: 'Name the constant.',
      origin: 'agent',
      state: 'proposed',
      outdated: false,
      writtenAt: env.repo.head,
    });
  const reviewsChanged = () =>
    waitFor(() =>
      changes.some((change) => change.topic === 'reviews' && change.sessionId === session.id),
    );

  it('stores a line comment as a draft at the pinned head, and notifies reviews', async () => {
    const comment = await draft({ fromLine: 1, toLine: 3, origin: 'answer' });
    expect(comment).toMatchObject({
      path: 'changed.txt',
      fromLine: 1,
      toLine: 3,
      replyTo: null,
      body: 'Keep this lower case.',
      origin: 'answer',
      state: 'draft',
      outdated: false,
    });
    expect(env.daemon.store.reviewComments(session.id)[0]!.writtenAt).toBe(env.repo.head);
    expect((await view()).comments).toEqual([comment]);
    await reviewsChanged();
  });

  it('refuses a line comment picked at another head with outdated, and stores nothing', async () => {
    await expect(draft({ head: env.repo.mergeBase })).rejects.toMatchObject({ code: 'outdated' });
    expect(env.daemon.store.reviewComments(session.id)).toEqual([]);
  });

  it('refuses lines that are not in one hunk of the diff, and a range that runs backward', async () => {
    for (const patch of [
      { toLine: 4 },
      { path: 'image.bin', toLine: 1 },
      { path: 'gone.txt', toLine: 1 },
      { path: 'nowhere.txt', toLine: 1 },
      { fromLine: 2, toLine: 2 },
      { fromLine: 3, toLine: 1 },
      { toLine: 0 },
      { toLine: 1.5 },
    ])
      await expect(draft(patch)).rejects.toMatchObject({ code: 'invalid' });
    await expect(draft({ body: '  ' })).rejects.toMatchObject({ code: 'invalid' });
    expect(env.daemon.store.reviewComments(session.id)).toEqual([]);
  });

  it('copies the path and lines of the host thread into a reply', async () => {
    env.daemon.store.updateReview(session.id, {
      hostThreads: [thread(), thread({ id: 'PRRT_2', startLine: null, line: null })],
    });
    const reply = await env.client.request('reviews.addDraft', {
      sessionId: session.id,
      replyTo: 'PRRT_1',
      body: 'Because the export wants it.',
      origin: 'you',
    });
    expect(reply).toMatchObject({
      path: 'changed.txt',
      fromLine: 1,
      toLine: 2,
      replyTo: 'PRRT_1',
      state: 'draft',
    });
    const lineless = await env.client.request('reviews.addDraft', {
      sessionId: session.id,
      replyTo: 'PRRT_2',
      body: 'Still true.',
      origin: 'you',
    });
    expect(lineless).toMatchObject({ path: 'changed.txt', fromLine: null, toLine: null });
  });

  it('refuses a reply to a thread that the review does not have with invalid', async () => {
    await expect(
      env.client.request('reviews.addDraft', {
        sessionId: session.id,
        replyTo: 'PRRT_9',
        body: 'Hello',
        origin: 'you',
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('accepts a proposal as a draft, and shows a rejected one until the next Submit', async () => {
    const accepted = proposal();
    const rejected = proposal();
    expect(await update({ id: accepted.id, action: 'accept' })).toMatchObject({
      state: 'draft',
      origin: 'agent',
    });
    expect(await update({ id: rejected.id, action: 'reject' })).toMatchObject({
      state: 'rejected',
    });
    expect((await view()).comments.map(({ id, state }) => [id, state])).toEqual([
      [accepted.id, 'draft'],
      [rejected.id, 'rejected'],
    ]);
    await reviewsChanged();
    await env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'comment',
      body: '',
      head: env.repo.head,
    });
    expect((await view()).comments.map((comment) => comment.id)).toEqual([accepted.id]);
    await expect(update({ id: rejected.id, action: 'undo' })).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('gives a rejected comment its earlier state back on undo', async () => {
    const own = await draft();
    const proposed = proposal();
    for (const { id } of [own, proposed]) await update({ id, action: 'reject' });
    expect(await update({ id: own.id, action: 'undo' })).toMatchObject({ state: 'draft' });
    expect(await update({ id: proposed.id, action: 'undo' })).toMatchObject({ state: 'proposed' });
    await expect(update({ id: own.id, action: 'undo' })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('marks a comment outdated on undo when its lines left the diff meanwhile', async () => {
    const { id } = proposal();
    await update({ id, action: 'reject' });
    env.daemon.store.updateReviewComment(id, { path: 'nowhere.txt' });
    expect(await update({ id, action: 'undo' })).toMatchObject({
      state: 'proposed',
      outdated: true,
    });
  });

  it('turns an edited proposal into a draft with the new body', async () => {
    const edited = await update({ id: proposal().id, action: 'edit', body: 'Name it LIMIT.' });
    expect(edited).toMatchObject({
      state: 'draft',
      body: 'Name it LIMIT.',
      fromLine: 1,
      toLine: 3,
    });
  });

  it('keeps an edited proposal to decide on request, and an edited draft in the review', async () => {
    const { id } = proposal();
    const edit = (body: string) => update({ id, action: 'edit', body, proposed: true });
    expect(await edit('Name it LIMIT.')).toMatchObject({
      state: 'proposed',
      body: 'Name it LIMIT.',
    });
    await update({ id, action: 'accept' });
    expect(await edit('Name it MAX.')).toMatchObject({ state: 'draft', body: 'Name it MAX.' });
  });

  it('edits the lines picked at the pinned head, and refuses them without a head or at another', async () => {
    const { id } = await draft();
    await expect(update({ id, action: 'edit', fromLine: 1, toLine: 2 })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      update({ id, action: 'edit', fromLine: 1, toLine: 2, head: env.repo.mergeBase }),
    ).rejects.toMatchObject({ code: 'outdated' });
    expect(
      await update({ id, action: 'edit', fromLine: 1, toLine: 2, head: env.repo.head }),
    ).toMatchObject({ fromLine: 1, toLine: 2, body: 'Keep this lower case.' });
  });

  it('deletes a draft', async () => {
    const { id } = await draft();
    expect(await update({ id, action: 'delete' })).toBeNull();
    expect(env.daemon.store.reviewComments(session.id)).toEqual([]);
  });

  it('takes accept only for a proposal, delete only for a draft, and undo only for a rejection', async () => {
    const own = await draft();
    const proposed = proposal();
    for (const params of [
      { id: own.id, action: 'accept' as const },
      { id: own.id, action: 'undo' as const },
      { id: proposed.id, action: 'delete' as const },
    ])
      await expect(update(params)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses every action on a submitted comment with invalid', async () => {
    const { id } = await draft();
    env.daemon.store.updateReviewComment(id, { state: 'submitted' });
    for (const action of ['accept', 'reject', 'undo', 'delete', 'edit'] as const)
      await expect(update({ id, action, body: 'Later' })).rejects.toMatchObject({
        code: 'invalid',
      });
    expect(env.daemon.store.reviewComments(session.id)[0]).toMatchObject({
      state: 'submitted',
      body: 'Keep this lower case.',
    });
  });

  it('refuses a comment of another review with invalid', async () => {
    const other = await env.client.request('sessions.create', { cwd: env.repo.dir });
    const { id } = await draft();
    await expect(
      env.client.request('reviews.updateComment', { sessionId: other.id, id, action: 'delete' }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('asks a running review session to propose comments, and records it', async () => {
    env.daemon.store.updateReview(session.id, { hostThreads: [thread()] });
    const [terminal] = await env.client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => env.daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    expect(await env.client.request('reviews.propose', { sessionId: session.id })).toBe(true);
    await waitFor(() => env.daemon.host.buffer(terminal!.id).includes('changed.txt:2 by hubot'));
    expect(await view()).toMatchObject({
      proposedOnce: true,
      suggestions: { state: 'asked', found: 0 },
    });
  });

  describe('the request for suggestions', () => {
    const hook = (event: string, payload: Record<string, unknown> = {}) =>
      env.client.request('hooks.event', {
        agent: 'claude',
        event,
        payload: { session_id: 'agent-1', cwd: session.cwd, ...payload },
        ancestors: [],
        configDir: null,
        sessionEnv: session.id,
        at: Date.now(),
      });
    const row = () => ({
      sessionId: session.id,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      replyTo: null,
      body: 'Name the constant.',
      origin: 'agent' as const,
      state: 'proposed' as const,
      outdated: false,
      writtenAt: env.repo.head,
    });
    const requested = async () => (await view()).suggestions;
    const request = async () => reviewProposeMessage((await view()).pullRequest, []);

    beforeEach(async () => {
      await env.client.request('reviews.propose', { sessionId: session.id });
    });

    it('keeps completed proposals from a new request across a delayed inbox acknowledgment', async () => {
      const reviews = env.daemon.reviewSessions;
      await reviews.storeProposals(session.id, [row(), row()]);
      reviews.turnEnded(session.id, false);
      const previous = await requested();
      const started = Promise.withResolvers<void>();
      const ack = Promise.withResolvers<boolean>();
      env.daemon.sessions.setInbox(session.id, {
        open: async () => ({
          send: async () => {
            started.resolve();
            return ack.promise;
          },
          close: vi.fn(),
        }),
      });
      const sent = reviews.propose(session.id);
      await started.promise;
      reviews.promptStarted(session.id, await request());
      await reviews.storeProposals(session.id, [row()]);
      reviews.turnEnded(session.id, false);
      const completed = await requested();
      ack.resolve(true);
      expect(await sent).toBe(true);
      expect(await requested()).toEqual(completed);
      expect(completed).toMatchObject({ state: 'done', found: 1 });
      expect(completed!.at).toBeGreaterThan(previous!.at);
    });

    it('restores the previous suggestion count on a refused handoff', async () => {
      await env.daemon.reviewSessions.storeProposals(session.id, [row()]);
      env.daemon.reviewSessions.turnEnded(session.id, false);
      const previous = await requested();
      vi.spyOn(env.daemon.sessions, 'deliverToAgent').mockImplementationOnce(
        async (_id, _text, options) => {
          options.beforeSubmit?.();
          options.onInboxRejected?.();
          return false;
        },
      );
      expect(await env.daemon.reviewSessions.propose(session.id)).toBe(false);
      expect(await requested()).toEqual(previous);
    });

    it('counts what the session proposes, and is done when its turn ends', async () => {
      await env.daemon.reviewSessions.storeProposals(session.id, [row(), row()]);
      expect(await requested()).toMatchObject({ state: 'asked', found: 2 });
      await hook('UserPromptSubmit', { prompt: 'x' });
      // The first Stop of a turn can answer with a reminder, which keeps the turn going.
      await hook('Stop');
      await hook('Stop', { stop_hook_active: true });
      expect(await requested()).toMatchObject({ state: 'done', found: 2 });
    });

    it('opens again when the turn that ended did not hold the request', async () => {
      env.daemon.reviewSessions.turnEnded(session.id, false);
      await hook('UserPromptSubmit', { prompt: 'How does the export work?' });
      expect(await requested()).toMatchObject({ state: 'done', found: 0 });
      await hook('UserPromptSubmit', { prompt: await request() });
      expect(await requested()).toMatchObject({ state: 'asked', found: 0 });
    });

    it('opens again when the owner interrupted the turn that it waited behind', async () => {
      await hook('Interrupt');
      expect(await requested()).toBeNull();
      await hook('UserPromptSubmit', { prompt: await request() });
      expect(await requested()).toMatchObject({ state: 'asked', found: 0 });
    });

    it('counts an overall comment as found', async () => {
      const { head, base } = env.daemon.store.review(session.id)!;
      const overall = { body: 'Too slow.', event: 'comment' as const, at: 5, head, base };
      await env.daemon.reviewSessions.storeProposals(session.id, [], overall);
      expect(await requested()).toMatchObject({ found: 1 });
    });

    it('does not open again when its turn ends while a Submit runs', async () => {
      let open!: () => void;
      env.host.submitGate = new Promise((resolve) => (open = resolve));
      const submitting = env.client.request('reviews.submit', {
        sessionId: session.id,
        event: 'approve',
        body: '',
        head: env.repo.head,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      env.daemon.reviewSessions.turnEnded(session.id, false);
      open();
      await submitting;
      expect(await requested()).toBeNull();
    });

    it('is gone when the owner interrupts the agent before it proposes', async () => {
      await hook('Interrupt');
      expect(await requested()).toBeNull();
    });

    it('still says that it found nothing after the session stops', async () => {
      env.daemon.reviewSessions.turnEnded(session.id, false);
      await env.client.request('sessions.stop', { sessionId: session.id });
      expect(await requested()).toMatchObject({ state: 'done', found: 0 });
    });

    it('is gone when the session stops before the agent proposes', async () => {
      await env.client.request('sessions.stop', { sessionId: session.id });
      expect(await requested()).toBeNull();
    });
  });

  it('needs the owner while suggestions wait and can go out, whatever the idle session says', async () => {
    const shown = async () =>
      (await env.client.request('sessions.list', {})).find(({ id }) => id === session.id)!;
    env.daemon.store.updateSession(session.id, { state: 'idle' });
    await env.daemon.reviewSessions.storeProposals(session.id, [
      {
        sessionId: session.id,
        path: 'changed.txt',
        fromLine: null,
        toLine: 2,
        replyTo: null,
        body: 'Name the constant.',
        origin: 'agent',
        state: 'proposed',
        outdated: false,
        writtenAt: env.repo.head,
      },
    ]);
    expect(await shown()).toMatchObject({
      state: 'needs_you',
      attention: '1 suggestion to decide',
    });
    await waitFor(() => changes.some((change) => change.topic === 'sessions'));
    env.daemon.store.updateSession(session.id, { state: 'working' });
    expect((await shown()).state).toBe('working');
    env.daemon.store.updateSession(session.id, { state: 'idle' });
    env.daemon.store.updateReview(session.id, { state: 'merged', endedAt: Date.now() });
    expect((await shown()).state).toBe('idle');
    env.daemon.store.updateReview(session.id, { state: 'open', endedAt: null });
    expect((await shown()).state).toBe('needs_you');
    await update({ id: (await view()).comments[0]!.id, action: 'reject' });
    expect((await shown()).state).toBe('idle');
  });

  describe('the overall comment', () => {
    const proposed = (at: number, body: string) => {
      const { head, base } = env.daemon.store.review(session.id)!;
      return { body, event: 'request_changes' as const, at, head, base };
    };
    const set = (
      body: string,
      more: { proposal?: number; head?: string; base?: string; proposed?: true } = {},
    ) => env.client.request('reviews.setOverall', { sessionId: session.id, body, ...more });

    it('counts as a suggestion to decide while the owner has no text of their own', async () => {
      const attention = async () =>
        (await env.client.request('sessions.list', {})).find(({ id }) => id === session.id)!
          .attention;
      env.daemon.store.updateSession(session.id, { state: 'idle' });
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(5, 'Too slow.'));
      expect(await attention()).toBe('1 suggestion to decide');
      await set('Mine.');
      expect(await attention()).toBeNull();
      await set('');
      expect(await attention()).toBe('1 suggestion to decide');
      env.daemon.store.updateReview(session.id, { base: 'newer' });
      expect(await attention()).toBeNull();
    });

    it('keeps the text and the verdict of a proposal that the owner changed', async () => {
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(5, 'Too slow.'));
      await set('Too slow for large exports.', { proposal: 5 });
      expect(await view()).toMatchObject({
        overall: { body: 'Too slow for large exports.', event: 'request_changes', by: 'you' },
        proposedReview: null,
      });
    });

    it('stays a suggestion to decide after an edit that asks for that', async () => {
      const unsent = () => env.daemon.reviewSessions.momentOf(session.id).unsent;
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(5, 'Too slow.'));
      await set('Too slow for large exports.', { proposal: 5, proposed: true });
      const { overall, proposedReview } = await view();
      expect(overall).toMatchObject({
        body: 'Too slow for large exports.',
        event: 'request_changes',
        by: 'you',
        proposed: true,
      });
      expect(proposedReview).toBeNull();
      expect(unsent()).toEqual({ comments: 0, suggestions: 1 });
      await set('Too slow for large exports.');
      expect(unsent()).toEqual({ comments: 1, suggestions: 0 });
    });

    it('keeps a proposal that arrived while the owner wrote, beside the text of the owner', async () => {
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(5, 'Too slow.'));
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(6, 'Good.'));
      await set('Mine.', { proposal: 5 });
      expect(await view()).toMatchObject({
        overall: { body: 'Mine.', by: 'you' },
        proposedReview: { body: 'Good.' },
      });
    });

    it('takes the newer proposal only when it is the one that the owner saw', async () => {
      await set('Mine.');
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(6, 'Good.'));
      const use = (proposal: number) =>
        env.client.request('reviews.useProposedOverall', { sessionId: session.id, proposal });
      await expect(use(5)).rejects.toMatchObject({ code: 'outdated' });
      await use(6);
      expect(await view()).toMatchObject({
        overall: { body: 'Good.', by: 'agent', event: 'request_changes' },
        proposedReview: null,
      });
    });

    it('keeps the head that the owner wrote at, without a verdict on another one', async () => {
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(5, 'Too slow.'));
      await set('Mine.', { proposal: 5, head: env.repo.mergeBase });
      expect((await view()).overall).toMatchObject({ head: env.repo.mergeBase, event: null });
    });

    it('keeps the choice of no text while a proposal waits', async () => {
      await set('Mine.');
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(6, 'Good.'));
      await set(' ');
      expect(await view()).toMatchObject({
        overall: { body: '', by: 'you' },
        proposedReview: { body: 'Good.' },
      });
      await env.client.request('reviews.useProposedOverall', {
        sessionId: session.id,
        proposal: 6,
      });
      expect((await view()).overall).toMatchObject({ body: 'Good.' });
    });

    it('drops the verdict of a text that the owner wrote at another base', async () => {
      await env.daemon.reviewSessions.storeProposals(session.id, [], proposed(5, 'Good.'));
      const { head, base } = await view();
      env.daemon.store.updateReview(session.id, { base: head });
      await set('Fine.', { proposal: 5, head, base: head });
      expect((await view()).overall).toMatchObject({ event: null, head, base: head });
      expect(base).not.toBe(head);
    });

    it('goes away with a blank text, and after a Submit', async () => {
      await set('Mine.');
      await set('  ');
      expect((await view()).overall).toBeNull();
      await set('Mine again.');
      await env.client.request('reviews.submit', {
        sessionId: session.id,
        event: 'comment',
        body: 'Mine again.',
        head: env.repo.head,
      });
      expect((await view()).overall).toBeNull();
    });
  });

  it('leaves proposals unrequested when delivery fails after queueing', async () => {
    vi.spyOn(env.daemon.sessions, 'deliverToAgent').mockResolvedValue(false);
    expect(await env.client.request('reviews.propose', { sessionId: session.id })).toBe(false);
    expect((await view()).proposedOnce).toBe(false);
  });

  it('says false, and records no proposal request, when the agent of the review session stopped', async () => {
    await env.client.request('sessions.stop', { sessionId: session.id });
    expect(await env.client.request('reviews.propose', { sessionId: session.id })).toBe(false);
    expect((await view()).proposedOnce).toBe(false);
  });
});
