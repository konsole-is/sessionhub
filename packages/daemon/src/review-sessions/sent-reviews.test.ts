import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config, ParamsOf, Session, ThreadAbout } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { prNode } from '../../test/github-answers.ts';
import { reviewDaemon } from '../../test/review-daemon.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { toSnapshot, type PullRequestNode } from '../hosts/github/pull-requests.ts';
import { ReviewPoller } from './review-poller.ts';

const at = '2026-12-17T10:00:00Z';
const comment = (id: string, login: string, body: string) => ({
  id,
  body,
  createdAt: at,
  lastEditedAt: null,
  author: { login, __typename: 'User' },
});
const review = (id: string, login: string, state: string, body: string, oid: string) => ({
  id,
  state,
  body,
  submittedAt: at,
  createdAt: at,
  commit: { oid },
  viewerDidAuthor: login === 'owner',
  author: { login, __typename: 'User' },
});
const thread = (id: string, reviewId: string, patch: Record<string, unknown> = {}) => ({
  id,
  isResolved: false,
  isOutdated: false,
  path: 'changed.txt',
  line: 2 as number | null,
  startLine: null,
  originalLine: 2,
  originalStartLine: null,
  comments: { nodes: [comment(`${id}_1`, 'owner', 'Keep it lower case.')] },
  reviewOf: { nodes: [{ pullRequestReview: { id: reviewId } }] },
  ...patch,
});

describe('a review that went out', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;
  let sent: string[];

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
    sent = [];
    const send = env.daemon.sessions.deliverToAgent.bind(env.daemon.sessions);
    env.daemon.sessions.deliverToAgent = (id, text, options) => {
      sent.push(text);
      return send(id, text, options);
    };
  });

  afterEach(() => env.close());

  const answer = (patch: Record<string, unknown>, head = env.repo.head) => {
    env.host.answer = () =>
      toSnapshot(
        {
          ...prNode(),
          headRefOid: head,
          baseRefOid: env.repo.baseTip,
          comments: { totalCount: 0, nodes: [] },
          reviews: { nodes: [] },
          reviewThreads: { nodes: [] },
          ...patch,
        } as PullRequestNode,
        Date.now(),
      );
  };
  const poll = () => env.daemon.reviewPoller.poll();
  const view = () => env.client.request('reviews.get', { sessionId: session.id });
  const submit = (patch: Partial<ParamsOf<'reviews.submit'>> = {}) =>
    env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'comment',
      body: '',
      head: env.repo.head,
      ...patch,
    });
  const reply = (target: ParamsOf<'reviews.reply'>['target'], body = 'Fixed?') =>
    env.client.request('reviews.reply', { sessionId: session.id, target, body });
  const discuss = (about: ThreadAbout) =>
    env.client.request('threads.create', {
      sessionId: session.id,
      root: session.cwd,
      path: '',
      fromLine: null,
      toLine: null,
      body: 'Is this right?',
      about,
    });
  const draft = () =>
    env.client.request('reviews.addDraft', {
      sessionId: session.id,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      head: env.repo.head,
      body: 'Keep it lower case.',
      origin: 'you',
    });

  it('shows the reviews of the owner, without those that GitHub made for replies', async () => {
    const { head } = env.repo;
    answer({
      comments: { totalCount: 1, nodes: [comment('IC_1', 'mona', 'Thanks.')] },
      reviews: {
        nodes: [
          review('R_1', 'owner', 'COMMENTED', '', head),
          review('R_2', 'owner', 'COMMENTED', '', 'c'.repeat(40)),
          review('R_3', 'owner', 'APPROVED', '', head),
          review('R_4', 'lee', 'COMMENTED', 'One more thing.', head),
          review('R_5', 'owner', 'COMMENTED', '', 'c'.repeat(40)),
        ],
      },
      reviewThreads: { nodes: [thread('T_1', 'R_1')] },
    });
    await poll();
    const { host, reviewedHead } = await view();
    expect(host).toMatchObject({
      viewer: 'owner',
      comments: [{ id: 'IC_1' }],
      reviews: [{ id: 'R_4' }],
      sentReviews: [
        { id: 'R_1', state: 'commented', body: '' },
        { id: 'R_3', state: 'approved', body: '' },
      ],
    });
    // A reply at a newer commit is no review of that commit.
    expect(reviewedHead).toBe(head);
  });

  it('reads a file at the commit of a sent review, and says when the commit is gone', async () => {
    const gone = 'd'.repeat(40);
    const { head, mergeBase } = env.repo;
    answer({
      reviews: {
        nodes: [
          review('R_1', 'owner', 'APPROVED', '', gone),
          review('R_2', 'owner', 'APPROVED', '', head),
        ],
      },
    });
    await poll();
    const read = (commit: string, path = 'changed.txt') =>
      env.client.request('reviews.readCommitFile', { sessionId: session.id, path, commit });
    expect(await read(head)).toEqual({ content: 'one\nTWO\nthree\n', gone: false });
    expect(await read(head, 'none.txt')).toEqual({ content: null, gone: false });
    expect(await read(gone)).toEqual({ content: null, gone: true });
    await expect(read(mergeBase)).rejects.toMatchObject({ code: 'invalid' });
    for (const answered of [true, new Error('timeout')]) {
      env.host.commitThere = answered;
      await expect(read(gone)).rejects.toMatchObject({ code: 'unavailable' });
    }
  });

  it('gives the id of the sent review with its threads, and none for replies alone', async () => {
    await draft();
    answer({
      reviews: { nodes: [review('PRR_1', 'owner', 'COMMENTED', '', env.repo.head)] },
      reviewThreads: { nodes: [thread('T_1', 'PRR_1')] },
    });
    expect(await submit()).toEqual({ submitted: 1, reviewId: 'PRR_1' });
    expect(await view()).toMatchObject({
      host: { sentReviews: [{ id: 'PRR_1' }] },
      hostThreads: [{ id: 'T_1', reviewId: 'PRR_1' }],
    });
    await env.client.request('reviews.addDraft', {
      sessionId: session.id,
      replyTo: 'T_1',
      body: 'And now?',
      origin: 'you',
    });
    expect(await submit()).toEqual({ submitted: 1, reviewId: null });
  });

  it('does not wait long for a slow host, and stops only after the read', async () => {
    answer({ comments: { totalCount: 1, nodes: [comment('IC_1', 'mona', 'Thanks.')] } });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const fetch = env.host.fetchItems.bind(env.host);
    env.host.fetchItems = async (refs) => {
      await gate;
      return fetch(refs);
    };
    const { store, sessions, notifier, reviewSessions } = env.daemon;
    const poller = new ReviewPoller({
      store,
      sessions,
      notifier,
      hosts: new HostRegistry([env.host]),
      reviews: reviewSessions,
      config: () => ({}) as Config,
      follower: env.daemon.reviewFollower,
      senders: [env.daemon.reviewApprover],
      readWaitMs: 10,
    });
    await poller.read(session.id);
    expect((await view()).host!.comments).toEqual([]);
    let stopped = false;
    const stopping = poller.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    open();
    await stopping;
    expect((await view()).host!.comments).toHaveLength(1);
  });

  it('moves the discussion of a comment to its thread, also when a later read brings it', async () => {
    const { id } = (await draft())!;
    const discussion = await discuss({ kind: 'comment', id });
    answer({});
    await submit();
    expect((await view()).threads).toMatchObject([{ about: { kind: 'comment', id } }]);
    answer({
      reviews: {
        nodes: [
          review('PRR_1', 'owner', 'COMMENTED', '', env.repo.head),
          review('R_9', 'lee', 'COMMENTED', '', env.repo.head),
        ],
      },
      // The second one has the same words, from someone else.
      reviewThreads: { nodes: [thread('T_1', 'PRR_1'), thread('T_2', 'R_9')] },
    });
    await poll();
    expect((await view()).threads).toMatchObject([
      { id: discussion.id, about: { kind: 'hostThread', id: 'T_1' } },
    ]);
    expect((await discuss({ kind: 'hostThread', id: 'T_1' })).id).toBe(discussion.id);
  });

  it('waits for the thread of its own review when an earlier one has the same words', async () => {
    const { id } = (await draft())!;
    await discuss({ kind: 'comment', id });
    const reviews = (...ids: string[]) => ({
      reviews: { nodes: ids.map((each) => review(each, 'owner', 'COMMENTED', '', env.repo.head)) },
    });
    const earlier = thread('T_0', 'PRR_0');
    answer({ ...reviews('PRR_0'), reviewThreads: { nodes: [earlier] } });
    await submit();
    await poll();
    expect((await view()).threads).toMatchObject([{ about: { kind: 'comment', id } }]);
    answer({
      ...reviews('PRR_0', 'PRR_1'),
      reviewThreads: { nodes: [earlier, thread('T_1', 'PRR_1')] },
    });
    await poll();
    expect((await view()).threads).toMatchObject([{ about: { kind: 'hostThread', id: 'T_1' } }]);
  });

  it('discusses a thread and a comment with the agent, and posts nothing', async () => {
    answer({
      comments: { totalCount: 1, nodes: [comment('IC_1', 'mona', 'I will split it.')] },
      reviews: { nodes: [review('R_4', 'lee', 'COMMENTED', 'One more thing.', env.repo.head)] },
      reviewThreads: {
        nodes: [
          thread('T_1', 'R_1', {
            line: null,
            comments: {
              nodes: [comment('C_1', 'owner', 'Lower case.'), comment('C_2', 'mona', 'Why?')],
            },
          }),
        ],
      },
    });
    await poll();
    const about = { kind: 'hostThread', id: 'T_1' } as const;
    expect(await discuss(about)).toMatchObject({ about, path: 'changed.txt', toLine: 2 });
    expect(sent[0]).toContain('changed.txt line 2]');
    expect(sent[0]).toContain('by owner:\n> Lower case.\n> \n> mona answered: Why?');
    expect(sent[0]).toContain('its lines are those of an earlier commit');
    expect(sent[0]).toContain('Do not post anything on the pull request.');
    expect(sent[0]).not.toContain('update_review_comment');
    await discuss({ kind: 'hostComment', id: 'IC_1' });
    expect(sent[1]).toContain('comment on the pull request]');
    expect(sent[1]).toContain('by mona:\n> I will split it.');
    await discuss({ kind: 'hostReview', id: 'R_4' });
    expect(sent[2]).toContain('> One more thing.');
    await expect(discuss({ kind: 'hostComment', id: 'IC_9' })).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(env.host.writes).toEqual([]);
  });

  it('posts a public reply at once and shows it before the next read', async () => {
    answer({
      comments: { totalCount: 1, nodes: [comment('IC_1', 'mona', 'I will split it.')] },
      reviewThreads: { nodes: [thread('T_1', 'R_1')] },
    });
    await poll();
    await reply({ kind: 'thread', threadId: 'T_1' });
    await reply({ kind: 'comment', commentId: 'IC_1' }, 'Good.');
    await reply({ kind: 'pullRequest' }, 'Done with my pass.');
    const quoted = '> @mona: I will split it.\n\nGood.';
    expect(env.host.writes).toEqual([
      'reply T_1: Fixed?',
      `comment ${env.host.reads[0]!.map((ref) => `${ref.host}:${ref.owner}/${ref.repo}#${ref.number}`)[0]}: ${quoted}`,
      expect.stringMatching(/^comment .*: Done with my pass\.$/),
    ]);
    const { hostThreads, host } = await view();
    expect(hostThreads[0]!.comments.at(-1)).toMatchObject({
      body: 'Fixed?',
      author: { login: 'owner' },
    });
    expect(host!.comments.map((each) => each.body)).toEqual([
      'I will split it.',
      quoted,
      'Done with my pass.',
    ]);
    await expect(reply({ kind: 'thread', threadId: 'T_9' })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(reply({ kind: 'pullRequest' }, ' ')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses a reply in a thread that would wait in a pending review on GitHub', async () => {
    answer({
      ownPending: { totalCount: 1 },
      reviewThreads: { nodes: [thread('T_1', 'R_1')] },
    });
    await poll();
    await expect(reply({ kind: 'thread', threadId: 'T_1' })).rejects.toMatchObject({
      code: 'pending_review',
    });
    expect(env.host.writes).toEqual([]);
    await reply({ kind: 'pullRequest' }, 'Done.');
    expect(env.host.writes).toHaveLength(1);
  });

  it('refuses a reply in a thread when a review started on GitHub after the last read', async () => {
    answer({ reviewThreads: { nodes: [thread('T_1', 'R_1')] } });
    await poll();
    env.host.pendingReview = true;
    await expect(reply({ kind: 'thread', threadId: 'T_1' })).rejects.toMatchObject({
      code: 'pending_review',
    });
    expect(env.host.writes).toEqual([]);
  });

  it.each<ParamsOf<'reviews.reply'>['target']>([
    { kind: 'thread', threadId: 'T_1' },
    { kind: 'pullRequest' },
  ])('posts a reply of kind $kind once when the answer of GitHub is lost', async (target) => {
    answer({ reviewThreads: { nodes: [thread('T_1', 'R_1')] } });
    await poll();
    env.host.loseAnswer = true;
    await expect(reply(target)).rejects.toThrow('timeout');
    await reply(target);
    expect(env.host.writes).toHaveLength(1);
    const { hostThreads, host } = await view();
    const shown = target.kind === 'thread' ? hostThreads[0]!.comments : host!.comments;
    expect(shown.filter(({ body }) => body === 'Fixed?')).toHaveLength(1);
    env.host.loseAnswer = false;
    await reply(target);
    expect(env.host.writes).toHaveLength(2);
  });

  it.each<ParamsOf<'reviews.reply'>['target']>([
    { kind: 'thread', threadId: 'T_1' },
    { kind: 'pullRequest' },
  ])('finds a lost reply of kind $kind that a read brought before the retry', async (target) => {
    answer({ reviewThreads: { nodes: [thread('T_1', 'R_1')] } });
    await poll();
    env.host.loseAnswer = true;
    await expect(reply(target)).rejects.toThrow('timeout');
    answer({
      comments: { totalCount: 1, nodes: [comment('IC_posted', 'owner', 'Fixed?')] },
      reviewThreads: {
        nodes: [
          thread('T_1', 'R_1', {
            comments: {
              nodes: [comment('T_1_1', 'owner', 'Lower.'), comment('C_posted', 'owner', 'Fixed?')],
            },
          }),
        ],
      },
    });
    await poll();
    await reply(target);
    expect(env.host.writes).toHaveLength(1);
    const { hostThreads, host } = await view();
    const shown = target.kind === 'thread' ? hostThreads[0]!.comments : host!.comments;
    expect(shown.filter(({ body }) => body === 'Fixed?')).toHaveLength(1);
  });

  it('finds a lost answer after an edit of the comment that it quotes', async () => {
    const asked = (body: string, ...more: ReturnType<typeof comment>[]) =>
      answer({ comments: { totalCount: 1, nodes: [comment('IC_1', 'mona', body), ...more] } });
    asked('Split it?');
    await poll();
    env.host.loseAnswer = true;
    const target = { kind: 'comment', commentId: 'IC_1' } as const;
    await expect(reply(target, 'Yes.')).rejects.toThrow('timeout');
    const posted = '> @mona: Split it?\n\nYes.';
    asked('Split it in two?', comment('IC_posted', 'owner', posted));
    await poll();
    await reply(target, 'Yes.');
    expect(env.host.writes).toHaveLength(1);
    expect((await view()).host!.comments.map(({ body }) => body)).toEqual([
      'Split it in two?',
      posted,
    ]);
  });

  it('tells the agent when the lines of a thread are on the old side', async () => {
    answer({ reviewThreads: { nodes: [thread('T_1', 'R_1', { diffSide: 'LEFT' })] } });
    await poll();
    await discuss({ kind: 'hostThread', id: 'T_1' });
    expect(sent[0]).toContain(`the file at the base commit ${env.repo.mergeBase}`);
  });

  const push = () => {
    const { fork, git } = env.repo;
    writeFileSync(join(fork, 'changed.txt'), 'zero\none\nTWO\nthree\n');
    git(fork, 'commit', '-q', '-am', 'more');
    git(fork, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/1/head');
    return git(fork, 'rev-parse', 'HEAD');
  };

  it('keeps a reply that went out while a read with a new head ran', async () => {
    answer({ reviewThreads: { nodes: [thread('T_1', 'R_1')] } });
    await poll();
    const head = push();
    answer({ reviewThreads: { nodes: [thread('T_1', 'R_1', { line: 3 })] } }, head);
    const fetch = env.host.fetchItems.bind(env.host);
    env.host.fetchItems = async (refs) => {
      const read = await fetch(refs);
      await reply({ kind: 'thread', threadId: 'T_1' });
      return read;
    };
    await poll();
    const now = await view();
    expect(now.head).toBe(head);
    expect(now.hostThreads[0]).toMatchObject({ line: 3 });
    expect(now.hostThreads[0]!.comments.map(({ body }) => body)).toEqual([
      'Keep it lower case.',
      'Fixed?',
    ]);
  });

  it('keeps the merged state when a read that began earlier ends later', async () => {
    const fetch = env.host.fetchItems.bind(env.host);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    env.host.fetchItems = async (refs) => {
      const read = await fetch(refs);
      await gate;
      return read;
    };
    answer({});
    const early = poll();
    env.host.fetchItems = fetch;
    answer({
      state: 'MERGED',
      comments: { totalCount: 1, nodes: [comment('IC_1', 'mona', 'Thanks.')] },
    });
    await env.daemon.reviewPoller.read(session.id);
    open();
    await early;
    const { pullRequest, host } = await view();
    expect(pullRequest.state).toBe('merged');
    expect(host!.comments).toHaveLength(1);
  });

  it('reads a merged pull request again when a reply went out during the read', async () => {
    const thanks = comment('IC_1', 'mona', 'Thanks.');
    answer({ state: 'MERGED', comments: { totalCount: 1, nodes: [thanks] } });
    const fetch = env.host.fetchItems.bind(env.host);
    env.host.fetchItems = async (refs) => {
      const read = await fetch(refs);
      await reply({ kind: 'pullRequest' });
      return read;
    };
    await poll();
    env.host.fetchItems = fetch;
    await poll();
    expect((await view()).host!.comments.map(({ id }) => id)).toEqual(['IC_1']);
  });

  it('takes the answers that came with the last push of a merged pull request', async () => {
    answer({ reviewThreads: { nodes: [thread('T_1', 'R_1')] } });
    await poll();
    const answered = {
      line: 3,
      isResolved: true,
      comments: {
        nodes: [comment('T_1_1', 'owner', 'Lower case.'), comment('C_2', 'mona', 'Done.')],
      },
    };
    answer(
      {
        state: 'MERGED',
        reviewThreads: { nodes: [thread('T_1', 'R_1', answered), thread('T_2', 'R_9')] },
      },
      'e'.repeat(40),
    );
    await poll();
    // The lines stay those of the head that the review shows.
    expect((await view()).hostThreads).toMatchObject([
      { id: 'T_1', line: 2, resolved: true, comments: [{}, { body: 'Done.' }] },
      { id: 'T_2', line: null, outdated: true },
    ]);
  });
});
