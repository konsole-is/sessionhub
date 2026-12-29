import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ParamsOf, Session } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { reviewDaemon } from '../../test/review-daemon.ts';
import type { ReviewCommentRecord } from '../store/store.ts';

describe('a discussion about a comment of the review', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;
  let sent: string[];
  let lastId: string;
  const idIn = (text: string) => /text_id (?:is now )?([0-9a-f]{8})/.exec(text)?.[1];

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
    sent = [];
    lastId = '';
    const send = env.daemon.sessions.deliverToAgent.bind(env.daemon.sessions);
    env.daemon.sessions.deliverToAgent = (id, text, options) => {
      sent.push(text);
      lastId = idIn(text) ?? lastId;
      return send(id, text, options);
    };
  });

  afterEach(() => env.close());

  const comment = (patch: Partial<ReviewCommentRecord> = {}) =>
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
      ...patch,
    });
  const discuss = (
    about: NonNullable<ParamsOf<'threads.create'>['about']>,
    body = 'Is this worth it?',
  ) =>
    env.client.request('threads.create', {
      sessionId: session.id,
      root: session.cwd,
      path: '',
      fromLine: null,
      toLine: null,
      body,
      about,
    });
  /** Calls the tool with the text_id that the agent got last, or with `read`. */
  const agent = async (threadId: number, body: string, read = lastId) => {
    const answer = await env.daemon.mcp.call(
      { sessionEnv: session.id, parentPid: 0 },
      'update_review_comment',
      { comment_id: threadId, text_id: read, body },
    );
    lastId = idIn(JSON.stringify(answer)) ?? lastId;
    return answer;
  };
  const update = (params: Omit<ParamsOf<'reviews.updateComment'>, 'sessionId'>) =>
    env.client.request('reviews.updateComment', { sessionId: session.id, ...params });
  const setOverall = (body: string, replaces?: string) =>
    env.client.request('reviews.setOverall', {
      sessionId: session.id,
      body,
      head: env.repo.head,
      ...(replaces !== undefined ? { replaces } : {}),
    });
  const view = () => env.client.request('reviews.get', { sessionId: session.id });
  const stored = (id: number) => env.daemon.store.reviewComment(id)!;

  it('gives the agent the comment, its lines and the message of the owner', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    expect(thread).toMatchObject({
      about: { kind: 'comment', id },
      path: 'changed.txt',
      fromLine: 1,
      toLine: 3,
    });
    expect(sent[0]).toContain(`[sessionhub comment ${thread.id} · changed.txt lines 1-3]`);
    expect(sent[0]).toContain('> Name the constant.');
    expect(sent[0]).toContain('Is this worth it?');
    expect(sent[0]).toContain(`update_review_comment, comment_id ${thread.id} and text_id `);
    expect((await view()).threads).toEqual([thread]);
  });

  it('tells the agent that the lines of an outdated comment are old, and keeps updating it', async () => {
    const { id } = comment({ outdated: true });
    const thread = await discuss({ kind: 'comment', id });
    expect(sent[0]).toContain('its lines are those of an earlier commit');
    await agent(thread.id, 'Name it LIMIT.');
    expect((await view()).comments).toMatchObject([{ body: 'Name it LIMIT.', outdated: true }]);
  });

  it('keeps one discussion for a comment, and sends its text as it is now', async () => {
    const { id } = comment();
    const first = await discuss({ kind: 'comment', id });
    await update({ id, action: 'edit', body: 'Name it LIMIT.' });
    const second = await discuss({ kind: 'comment', id }, 'And now?');
    expect(second.id).toBe(first.id);
    const third = await env.client.request('threads.reply', {
      threadId: first.id,
      body: 'Well?',
      sessionId: session.id,
    });
    expect(third.messages.map((message) => message.body)).toEqual([
      'Is this worth it?',
      'And now?',
      'Well?',
    ]);
    expect(sent[1]).toContain('> Name it LIMIT.');
    expect(sent[2]).toContain('> Name it LIMIT.');
  });

  it('replaces the text of an accepted comment, which is then a proposal again', async () => {
    const { id } = comment({ state: 'draft' });
    const thread = await discuss({ kind: 'comment', id });
    await agent(thread.id, 'Name it LIMIT.');
    expect((await view()).comments).toMatchObject([
      {
        body: 'Name it LIMIT.',
        previous: 'Name the constant.',
        state: 'proposed',
        fromLine: 1,
        toLine: 3,
      },
    ]);
    await agent(thread.id, 'Name it MAX.');
    expect(stored(id)).toMatchObject({ body: 'Name it MAX.', previous: 'Name the constant.' });
    expect((await view()).threads[0]!.appliedAt).toEqual(expect.any(Number));
    await update({ id, action: 'accept' });
    await agent(thread.id, 'Name it TOP.');
    expect(stored(id)).toMatchObject({ state: 'proposed', previous: 'Name it MAX.' });
  });

  it('gives the old text back, and refuses a second restore', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    await agent(thread.id, 'Name it LIMIT.');
    expect(await update({ id, action: 'restore' })).toMatchObject({
      body: 'Name the constant.',
      previous: null,
    });
    await expect(update({ id, action: 'restore' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(agent(thread.id, 'Name it MAX.')).rejects.toMatchObject({ code: 'outdated' });
  });

  it('refuses to restore the text before an update that the owner did not see', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    await agent(thread.id, 'Name it LIMIT.');
    await update({ id, action: 'accept' });
    await agent(thread.id, 'Name it MAX.');
    await expect(
      update({ id, action: 'restore', replaces: 'Name it LIMIT.' }),
    ).rejects.toMatchObject({ code: 'outdated' });
    expect(stored(id)).toMatchObject({ body: 'Name it MAX.', previous: 'Name it LIMIT.' });
  });

  it('sends nothing when the overall comment or a proposal changed since the owner saw it', async () => {
    await setOverall('My concerns.');
    const thread = await discuss({ kind: 'overall' });
    await agent(thread.id, 'One concern.');
    const submit = (seen: { overall: string | null; proposal: string | null }) =>
      env.client.request('reviews.submit', {
        sessionId: session.id,
        event: 'comment',
        body: 'My concerns.',
        head: env.repo.head,
        ...seen,
      });
    await expect(submit({ overall: 'My concerns.', proposal: null })).rejects.toMatchObject({
      code: 'outdated',
    });
    await expect(submit({ overall: 'One concern.', proposal: 'Another.' })).rejects.toMatchObject({
      code: 'outdated',
    });
    expect((await view()).overall).toMatchObject({ body: 'One concern.' });
    await expect(submit({ overall: 'One concern.', proposal: null })).resolves.toBeTruthy();
  });

  it('does not write a removed overall comment again for a restore that started before', async () => {
    await setOverall('My concerns.');
    await setOverall('', 'My concerns.');
    await expect(setOverall('Old concerns.', 'My concerns.')).rejects.toMatchObject({
      code: 'outdated',
    });
    expect((await view()).overall).toBeNull();
    await setOverall('New concerns.', '');
    expect((await view()).overall).toMatchObject({ body: 'New concerns.' });
  });

  it('keeps an overall comment that another edit of the same proposal did not see', async () => {
    const { head, base } = env.daemon.store.review(session.id)!;
    await env.daemon.reviewSessions.storeProposals(session.id, [], {
      body: 'Too slow.',
      event: 'comment',
      at: 5,
      head,
      base,
    });
    const save = (body: string, replaces: string) =>
      env.client.request('reviews.setOverall', {
        sessionId: session.id,
        body,
        proposal: 5,
        replaces,
      });
    await setOverall('Mine.', '');
    await expect(save('Too slow for exports.', 'Too slow.')).rejects.toMatchObject({
      code: 'outdated',
    });
    expect((await view()).overall).toMatchObject({ body: 'Mine.' });
    await save('Too slow for exports.', 'Mine.');
    expect(await view()).toMatchObject({
      overall: { body: 'Too slow for exports.' },
      proposedReview: null,
    });
  });

  it('does not write a proposal again that went out during its edit', async () => {
    const { head, base } = env.daemon.store.review(session.id)!;
    await env.daemon.reviewSessions.storeProposals(session.id, [], {
      body: 'Too slow.',
      event: 'comment',
      at: 5,
      head,
      base,
    });
    await env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'comment',
      body: 'Too slow.',
      head: env.repo.head,
    });
    const save = (replaces: string) =>
      env.client.request('reviews.setOverall', {
        sessionId: session.id,
        body: 'Too slow for exports.',
        proposal: 5,
        replaces,
      });
    await expect(save('Too slow.')).rejects.toMatchObject({ code: 'outdated' });
    expect((await view()).overall).toBeNull();
    await save('');
    expect((await view()).overall).toMatchObject({ body: 'Too slow for exports.' });
  });

  it('keeps the agreed overall comment when a newer text was taken in place of the old one', async () => {
    await setOverall('My concerns.');
    const { head, base } = env.daemon.store.review(session.id)!;
    await env.daemon.reviewSessions.storeProposals(session.id, [], {
      body: 'Too slow.',
      event: 'comment',
      at: 5,
      head,
      base,
    });
    const thread = await discuss({ kind: 'overall' });
    await agent(thread.id, 'One concern.');
    const use = (replaces: string) =>
      env.client.request('reviews.useProposedOverall', {
        sessionId: session.id,
        proposal: 5,
        replaces,
      });
    await expect(use('My concerns.')).rejects.toMatchObject({ code: 'outdated' });
    expect((await view()).overall).toMatchObject({ body: 'One concern.' });
    await use('One concern.');
    expect((await view()).overall).toMatchObject({ body: 'Too slow.' });
  });

  it.each(['reject', 'delete'] as const)(
    'refuses to %s a comment with a text that the owner did not see',
    async (action) => {
      const { id } = comment({ state: 'draft' });
      await update({ id, action: 'edit', body: 'Name it MAX.' });
      await expect(update({ id, action, replaces: 'Name the constant.' })).rejects.toMatchObject({
        code: 'outdated',
      });
      expect(stored(id)).toMatchObject({ state: 'draft', body: 'Name it MAX.' });
      await update({ id, action, replaces: 'Name it MAX.' });
    },
  );

  it('sends nothing when a comment that the owner saw as ready changed', async () => {
    const { id } = comment({ state: 'draft' });
    const thread = await discuss({ kind: 'comment', id });
    await agent(thread.id, 'Name it LIMIT.');
    const submit = (comments: Array<{ id: number; body: string }>) =>
      env.client.request('reviews.submit', {
        sessionId: session.id,
        event: 'comment',
        body: 'Thanks.',
        head: env.repo.head,
        comments,
      });
    await expect(submit([{ id, body: 'Name the constant.' }])).rejects.toMatchObject({
      code: 'outdated',
    });
    expect(stored(id)).toMatchObject({ state: 'proposed', body: 'Name it LIMIT.' });
    await update({ id, action: 'accept' });
    await expect(submit([])).rejects.toMatchObject({ code: 'outdated' });
    await update({ id, action: 'edit', body: 'Name it MAX.' });
    await expect(submit([{ id, body: 'Name it LIMIT.' }])).rejects.toMatchObject({
      code: 'outdated',
    });
    await expect(submit([{ id, body: 'Name it MAX.' }])).resolves.toMatchObject({ submitted: 1 });
  });

  it('keeps a text that the owner wrote after their last message, and tells the agent', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    await update({ id, action: 'edit', body: 'My own words.' });
    await expect(agent(thread.id, 'Name it LIMIT.')).rejects.toMatchObject({
      code: 'outdated',
      message: expect.stringContaining('My own words.') as string,
    });
    expect(stored(id)).toMatchObject({ body: 'My own words.', state: 'draft' });
    await discuss({ kind: 'comment', id }, 'Shorten mine.');
    await agent(thread.id, 'My words.');
    expect(stored(id).body).toBe('My words.');
  });

  it('refuses an update from an earlier message when the owner changed the text since', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    const first = lastId;
    await update({ id, action: 'edit', body: 'My own words.' });
    await discuss({ kind: 'comment', id }, 'I changed it.');
    await expect(agent(thread.id, 'Name it LIMIT.', first)).rejects.toMatchObject({
      code: 'outdated',
    });
    expect(stored(id).body).toBe('My own words.');
  });

  it('refuses a save of the owner that started from the text before an update', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    await agent(thread.id, 'Name it LIMIT.');
    const save = (replaces: string) => update({ id, action: 'edit', body: 'Mine.', replaces });
    await expect(save('Name the constant.')).rejects.toMatchObject({ code: 'outdated' });
    expect(stored(id).body).toBe('Name it LIMIT.');
    await save('Name it LIMIT.');
    expect(stored(id)).toMatchObject({ body: 'Mine.', previous: null });
  });

  it('refuses to accept a text that the owner did not see', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    await agent(thread.id, 'Name it LIMIT.');
    const accept = (replaces: string) => update({ id, action: 'accept', replaces });
    await expect(accept('Name the constant.')).rejects.toMatchObject({ code: 'outdated' });
    expect(stored(id).state).toBe('proposed');
    await accept('Name it LIMIT.');
    expect(stored(id).state).toBe('draft');
  });

  it('gives a restored overall comment its author back, and refuses a save from an old text', async () => {
    await setOverall('My concerns.');
    const thread = await discuss({ kind: 'overall' });
    await agent(thread.id, 'One concern.');
    await agent(thread.id, 'A concern.');
    expect((await view()).overall).toMatchObject({
      by: 'agent',
      previous: { body: 'My concerns.', by: 'you' },
    });
    await expect(setOverall('More.', 'My concerns.')).rejects.toMatchObject({ code: 'outdated' });
    await setOverall('My concerns.', 'A concern.');
    expect((await view()).overall).toMatchObject({ body: 'My concerns.', by: 'you' });
    env.daemon.store.updateReview(session.id, {
      overall: { ...(await view()).overall!, by: 'agent' },
    });
    await discuss({ kind: 'overall' });
    await agent(thread.id, 'None.');
    await setOverall('My concerns.');
    expect((await view()).overall).toMatchObject({ by: 'agent' });
  });

  it('refuses an update of a comment that the owner rejected or sent, or of another thread', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    await update({ id, action: 'reject' });
    await expect(agent(thread.id, 'New.')).rejects.toMatchObject({ code: 'invalid' });
    env.daemon.store.updateReviewComment(id, { state: 'submitted' });
    await expect(agent(thread.id, 'New.')).rejects.toMatchObject({ code: 'invalid' });
    expect(stored(id).body).toBe('Name the constant.');
    const plain = env.daemon.store.createThread({
      sessionId: session.id,
      root: session.cwd,
      path: 'changed.txt',
      fromLine: 1,
      toLine: 1,
    });
    await expect(agent(plain, 'New.')).rejects.toMatchObject({ code: 'invalid' });
    await expect(agent(thread.id, '  ')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses to discuss a comment that is not in the review, or a reply', async () => {
    const reply = comment({ replyTo: 'PRRT_1', state: 'draft' });
    const gone = comment({ state: 'submitted' });
    for (const id of [reply.id, gone.id, 9999])
      await expect(discuss({ kind: 'comment', id })).rejects.toMatchObject({ code: 'invalid' });
    await expect(discuss({ kind: 'overall' })).rejects.toMatchObject({ code: 'invalid' });
    expect((await view()).threads).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('keeps the discussion open when the agent answers with resolved', async () => {
    const { id } = comment();
    const thread = await discuss({ kind: 'comment', id });
    await env.daemon.threads.agentReply(session.id, thread.id, 'I think so.', true);
    expect((await view()).threads[0]).toMatchObject({ resolved: false });
  });

  it('deletes the discussion with its comment', async () => {
    const { id } = comment({ state: 'draft' });
    await discuss({ kind: 'comment', id });
    await update({ id, action: 'delete' });
    expect((await view()).threads).toEqual([]);
  });

  it('discards the unsent review with its discussions, and nothing that went out', async () => {
    const sentOne = comment({ state: 'draft' });
    const kept = await discuss({ kind: 'comment', id: sentOne.id });
    env.daemon.store.updateReviewComment(sentOne.id, { state: 'submitted' });
    const draft = comment({ state: 'draft' });
    comment();
    const rejected = comment({ state: 'rejected', rejectedFrom: 'proposed' });
    const at = { head: env.repo.head, base: env.daemon.store.review(session.id)!.base };
    env.daemon.store.updateReview(session.id, {
      overall: { body: 'Mine.', event: null, by: 'you', at: 1, ...at },
      proposedReview: { body: 'Another text.', event: 'comment', at: 2, ...at },
      suggestions: { state: 'done', at: 3, found: 2 },
    });
    await discuss({ kind: 'comment', id: draft.id });
    await discuss({ kind: 'overall' });
    await env.client.request('reviews.discard', { sessionId: session.id });
    expect(env.daemon.store.reviewComments(session.id)).toMatchObject([
      { id: sentOne.id, state: 'submitted' },
      { id: rejected.id, state: 'rejected', rejectedFrom: null },
    ]);
    expect(env.daemon.store.threadsOf(session.id).map(({ id }) => id)).toEqual([kept.id]);
    expect(env.daemon.store.review(session.id)).toMatchObject({
      overall: null,
      proposedReview: null,
      suggestions: null,
    });
  });

  it('keeps a request for suggestions that runs when the owner discards the review', async () => {
    env.daemon.store.updateReview(session.id, { suggestions: { state: 'asked', at: 3, found: 1 } });
    await env.client.request('reviews.discard', { sessionId: session.id });
    expect(env.daemon.store.review(session.id)!.suggestions?.state).toBe('asked');
  });

  describe('a proposed overall comment that the owner discusses', () => {
    const propose = async (body = 'Two concerns.', at = 1) => {
      const { head, base } = env.daemon.store.review(session.id)!;
      const event = 'request_changes' as const;
      await env.daemon.reviewSessions.storeProposals(session.id, [], {
        body,
        event,
        at,
        head,
        base,
      });
    };
    const attention = async () =>
      (await env.client.request('sessions.list', {})).find(({ id }) => id === session.id)!
        .attention;

    it('stays a proposal, also after an update of the agent and a push', async () => {
      await propose();
      const thread = await discuss({ kind: 'overall' });
      expect(sent[0]).toContain('overall comment of the review');
      expect(sent[0]).toContain('> Two concerns.');
      const text = { event: 'request_changes', by: 'agent', proposed: true };
      expect(await view()).toMatchObject({
        proposedReview: null,
        overall: { body: 'Two concerns.', ...text },
      });
      await agent(thread.id, 'One concern.');
      expect((await view()).overall).toMatchObject({
        body: 'One concern.',
        previous: { body: 'Two concerns.', by: 'agent' },
        ...text,
      });
      env.daemon.store.updateReview(session.id, {
        overall: { ...(await view()).overall!, head: env.repo.mergeBase },
      });
      await agent(thread.id, 'No concern left.');
      expect((await view()).overall).toMatchObject({ head: env.repo.mergeBase, proposed: true });
      env.daemon.store.updateSession(session.id, { state: 'idle' });
      expect(await attention()).toBe('1 suggestion to decide');
    });

    it('holds the approval back as one suggestion, and as one comment after a save', async () => {
      const unsent = () => env.daemon.reviewSessions.momentOf(session.id).unsent;
      await propose();
      await discuss({ kind: 'overall' });
      expect(unsent()).toEqual({ comments: 0, suggestions: 1 });
      await setOverall('Two concerns.');
      expect(unsent()).toEqual({ comments: 1, suggestions: 0 });
    });

    it('joins the review with a save, and keeps its author and its verdict', async () => {
      await propose();
      const thread = await discuss({ kind: 'overall' });
      await agent(thread.id, 'One concern.');
      await setOverall('One concern.', 'One concern.');
      const { overall } = await view();
      expect(overall).toMatchObject({
        body: 'One concern.',
        by: 'agent',
        event: 'request_changes',
      });
      expect(overall).not.toHaveProperty('proposed');
      expect(overall).not.toHaveProperty('previous');
      await setOverall('Mine.');
      await expect(agent(thread.id, 'No concern.')).rejects.toMatchObject({ code: 'outdated' });
    });

    it('stays a proposal when the owner restores its old text', async () => {
      await propose();
      const thread = await discuss({ kind: 'overall' });
      await agent(thread.id, 'One concern.');
      await env.client.request('reviews.setOverall', {
        sessionId: session.id,
        body: 'Two concerns.',
        replaces: 'One concern.',
        proposed: true,
      });
      expect((await view()).overall).toMatchObject({
        body: 'Two concerns.',
        by: 'agent',
        proposed: true,
      });
    });

    it('makes no proposal of a text that is in the review', async () => {
      await setOverall('Mine.');
      await env.client.request('reviews.setOverall', {
        sessionId: session.id,
        body: 'Mine now.',
        proposed: true,
      });
      expect((await view()).overall).not.toHaveProperty('proposed');
    });

    it('goes away with a Submit that did not send it', async () => {
      await propose();
      await discuss({ kind: 'overall' });
      await env.client.request('reviews.submit', {
        sessionId: session.id,
        event: 'approve',
        body: '',
        head: env.repo.head,
        overall: 'Two concerns.',
        proposal: null,
      });
      expect(await view()).toMatchObject({ overall: null, proposedReview: null });
    });
  });

  it('does not bring back an overall comment that the owner removed while a proposal waits', async () => {
    await setOverall('My concerns.');
    const thread = await discuss({ kind: 'overall' });
    const { head, base } = env.daemon.store.review(session.id)!;
    await env.daemon.reviewSessions.storeProposals(session.id, [], {
      body: 'Good.',
      event: 'approve',
      at: 6,
      head,
      base,
    });
    await setOverall('');
    await expect(agent(thread.id, 'Mine again.')).rejects.toThrow('no longer in the review');
    expect(await view()).toMatchObject({
      overall: { body: '' },
      proposedReview: { body: 'Good.' },
    });
  });

  describe('a proposal that waits after the owner removed their overall comment', () => {
    beforeEach(async () => {
      const { head, base } = env.daemon.store.review(session.id)!;
      const event = 'approve' as const;
      await setOverall('My concerns.');
      await env.daemon.reviewSessions.storeProposals(session.id, [], {
        body: 'Good.',
        event,
        at: 6,
        head,
        base,
      });
      await setOverall('');
    });

    it('can be discussed, and stays a proposal', async () => {
      await discuss({ kind: 'overall' });
      expect(sent.at(-1)).toContain('> Good.');
      expect(await view()).toMatchObject({
        overall: { body: 'Good.', proposed: true },
        proposedReview: null,
      });
    });

    it('joins the review with the text that the owner gives it', async () => {
      await env.client.request('reviews.setOverall', {
        sessionId: session.id,
        body: 'Good, mostly.',
        proposal: 6,
        replaces: 'Good.',
      });
      const { overall, proposedReview } = await view();
      expect(overall).toMatchObject({ body: 'Good, mostly.', event: 'approve' });
      expect(overall).not.toHaveProperty('proposed');
      expect(proposedReview).toBeNull();
    });
  });

  it('keeps the discussion of an overall comment that the owner removed before the Submit', async () => {
    await setOverall('Two concerns.');
    const thread = await discuss({ kind: 'overall' });
    await setOverall('');
    await env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'approve',
      body: '',
      head: env.repo.head,
    });
    expect((await view()).threads).toMatchObject([{ id: thread.id, about: { kind: 'overall' } }]);
  });

  it('gives the agent the concern from a comment on the whole pull request', async () => {
    const { hostData } = env.daemon.store.review(session.id)!;
    const own = {
      id: 'IC_1',
      author: { login: 'owner', bot: false },
      body: 'Please add a test.',
      createdAt: 1,
      editedAt: null,
    };
    env.daemon.store.updateReview(session.id, {
      hostData: { ...hostData, viewer: 'owner', comments: [own] },
    });
    await env.client.request('reviews.markConcern', { sessionId: session.id, commentId: 'IC_1' });
    const about = { kind: 'point' as const, id: (await view()).points![0]!.id };
    const thread = await discuss(about);
    expect(thread).toMatchObject({ about });
    expect(sent.at(-1)).toContain('> Please add a test.');
    expect(sent.at(-1)).toContain('Is this worth it?');
    await expect(discuss({ kind: 'point', id: 'point-9' })).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('gives the discussion of the overall comment to the review that went out', async () => {
    await setOverall('Two concerns.');
    const thread = await discuss({ kind: 'overall' });
    await env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'comment',
      body: 'Two concerns.',
      head: env.repo.head,
    });
    expect((await view()).threads).toMatchObject([
      { id: thread.id, about: { kind: 'hostReview', id: 'PRR_1' } },
    ]);
    await setOverall('A second review.');
    expect((await discuss({ kind: 'overall' })).id).not.toBe(thread.id);
  });
});
