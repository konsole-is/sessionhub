import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HostReviewThread, Notifications, ParamsOf, Session } from '@sessionhub/protocol';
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

  it('accepts a proposal as a draft, and hides a rejected one', async () => {
    const accepted = proposal();
    const rejected = proposal();
    expect(await update({ id: accepted.id, action: 'accept' })).toMatchObject({
      state: 'draft',
      origin: 'agent',
    });
    expect(await update({ id: rejected.id, action: 'reject' })).toMatchObject({
      state: 'rejected',
    });
    expect((await view()).comments.map((comment) => comment.id)).toEqual([accepted.id]);
    await reviewsChanged();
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

  it('takes accept and reject only for a proposal, and delete only for a draft', async () => {
    const own = await draft();
    const proposed = proposal();
    for (const params of [
      { id: own.id, action: 'accept' as const },
      { id: own.id, action: 'reject' as const },
      { id: proposed.id, action: 'delete' as const },
    ])
      await expect(update(params)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses every action on a submitted comment with invalid', async () => {
    const { id } = await draft();
    env.daemon.store.updateReviewComment(id, { state: 'submitted' });
    for (const action of ['accept', 'reject', 'delete', 'edit'] as const)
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
    expect((await view()).proposedOnce).toBe(true);
  });

  it('says false, and records no proposal request, when the agent of the review session stopped', async () => {
    await env.client.request('sessions.stop', { sessionId: session.id });
    expect(await env.client.request('reviews.propose', { sessionId: session.id })).toBe(false);
    expect((await view()).proposedOnce).toBe(false);
  });
});
