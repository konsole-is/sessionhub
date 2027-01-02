import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, SessionAlert } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { prNode } from '../../test/github-answers.ts';
import { reviewDaemon } from '../../test/review-daemon.ts';
import { toSnapshot, type PullRequestNode } from '../hosts/github/pull-requests.ts';

const person = (login: string) => ({ login, __typename: login.endsWith('bot') ? 'Bot' : 'User' });

describe('new comments', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;
  let alerts: SessionAlert[];
  let author: string;
  /** Each comment is later than the one before it. */
  let clock: number;

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
    clock = Date.now();
    alerts = [];
    author = env.daemon.store.review(session.id)!.author;
    env.client.on('session.alert', (alert) => alerts.push(alert));
    // A running agent assesses a comment before the owner hears of it.
    vi.spyOn(env.daemon.sessions, 'agentRunning').mockReturnValue(false);
  });
  afterEach(() => env.close());

  const comment = (id: string, login: string, body = `${id}.`, at = (clock += 1000)) => ({
    id,
    body,
    createdAt: new Date(at).toISOString(),
    publishedAt: null as string | null,
    lastEditedAt: null as string | null,
    author: person(login),
  });
  type Comment = ReturnType<typeof comment>;
  const thread = (id: string, reviewId: string, nodes: Comment[]) => ({
    id,
    isResolved: false,
    isOutdated: false,
    path: 'changed.txt',
    line: 2,
    startLine: null,
    originalLine: 2,
    originalStartLine: null,
    comments: { nodes },
    reviewOf: { nodes: [{ pullRequestReview: { id: reviewId } }] },
  });
  const poll = async (comments: Comment[], threads: Array<ReturnType<typeof thread>> = []) => {
    env.host.answer = () =>
      toSnapshot(
        {
          ...prNode(),
          headRefOid: env.repo.head,
          baseRefOid: env.repo.baseTip,
          comments: { totalCount: comments.length, nodes: comments },
          reviews: {
            nodes: [
              {
                id: 'R_1',
                state: 'COMMENTED',
                body: 'Mine.',
                submittedAt: new Date(0).toISOString(),
                createdAt: new Date(0).toISOString(),
                commit: { oid: env.repo.head },
                viewerDidAuthor: true,
                author: person('owner'),
              },
            ],
          },
          reviewThreads: { nodes: threads },
        } as PullRequestNode,
        Date.now(),
      );
    await env.daemon.reviewPoller.poll();
    // A request after the poll answers after the alerts of the poll arrived.
    return (await env.client.request('reviews.get', { sessionId: session.id })).newComments;
  };
  const notifications = async (enabled: boolean) => {
    const config = await env.client.request('config.get', {});
    const { reviews } = config;
    await env.client.request('config.set', {
      config: {
        ...config,
        reviews: { ...reviews, notifications: { ...reviews.notifications, enabled } },
      },
    });
  };
  const seen = (...ids: string[]) =>
    env.client.request('reviews.markSeen', { sessionId: session.id, ids });
  const shown = () => {
    env.daemon.store.updateSession(session.id, { state: 'idle' });
    const [only] = env.daemon.reviewSessions.asShown([env.daemon.store.getSession(session.id)!]);
    return [only!.state, only!.attention];
  };

  it('leaves out bots, the owner, and comments from before the session', async () => {
    const early = comment('early', author, 'Before.', session.createdAt - 60_000);
    expect(
      await poll([
        early,
        comment('bot', 'review-bot'),
        comment('mine', 'owner'),
        comment('a', author),
      ]),
    ).toEqual(['a']);
  });

  it('takes an answer from a review as new from when it was submitted, not written', async () => {
    const drafted = (id: string, submitted: number) => ({
      ...comment(id, author, `${id}.`, session.createdAt - 60_000),
      publishedAt: new Date(submitted).toISOString(),
    });
    const thread1 = thread('T_1', 'R_1', [
      comment('q', 'owner', 'Why?', session.createdAt - 120_000),
      drafted('before', session.createdAt - 30_000),
      drafted('after', session.createdAt + 30_000),
    ]);
    expect(await poll([], [thread1])).toEqual(['after']);
    expect(alerts).toHaveLength(1);
  });

  it('shows edits made after the owner answered an earlier comment', async () => {
    const early = comment('early', author);
    const answer = comment('mine', 'owner');
    const question = comment('question', author);
    const reply = comment('reply', 'owner');
    const read = () => poll([early, answer], [thread('T_1', 'R_1', [question, reply])]);
    expect(await poll([early], [thread('T_1', 'R_1', [question])])).toEqual(['early', 'question']);
    expect(alerts).toHaveLength(1);
    expect(await read()).toEqual([]);
    early.body = 'What about the fallback?';
    early.lastEditedAt = comment('edit', author).createdAt;
    question.body = 'Can we also export this?';
    question.lastEditedAt = comment('edit2', author).createdAt;
    expect(await read()).toEqual(['early', 'question']);
    await seen('early', 'question');
    expect(await read()).toEqual([]);
    expect(alerts).toHaveLength(1);
  });

  it('keeps an edit unread when a late read receipt covers the earlier text', async () => {
    const same = comment('same', author);
    const first = comment('edited', author);
    const sessionId = session.id;
    await poll([same], [thread('T_1', 'R_1', [first])]);
    const displayed = await env.client.request('reviews.get', { sessionId });
    const edited = { ...first, body: 'Does that handle empty rows?' };
    await poll([same], [thread('T_1', 'R_1', [edited])]);
    await env.client.request('reviews.markSeen', {
      sessionId,
      ids: displayed.newComments!,
      versions: displayed.newCommentVersions!,
    });
    const latest = await env.client.request('reviews.get', { sessionId });
    expect(latest.newComments).toEqual(['edited']);
    await env.client.request('reviews.markSeen', {
      sessionId,
      ids: latest.newComments!,
      versions: latest.newCommentVersions!,
    });
    expect((await env.client.request('reviews.get', { sessionId })).newComments).toEqual([]);
  });

  it('keeps an answer new while the reply of the owner is a draft on the host', async () => {
    const [q, a] = [comment('q', 'owner'), comment('a', author)];
    const draft = { ...comment('draft', 'owner'), state: 'PENDING' as const };
    expect(await poll([], [thread('T_1', 'R_1', [q, a, draft])])).toEqual(['a']);
    expect(alerts).toHaveLength(1);
    const sent = { ...draft, state: 'SUBMITTED' as const };
    expect(await poll([], [thread('T_1', 'R_1', [q, a, sent])])).toEqual([]);
  });

  it('compares an answer of the owner with others by when each was submitted', async () => {
    const start = clock;
    const at = (id: string, login: string, written: number, submitted: number) => ({
      ...comment(id, login, `${id}.`, start + written),
      publishedAt: new Date(start + submitted).toISOString(),
    });
    const late = [
      comment('q', 'owner'),
      at('late', author, 2000, 5000),
      at('mine', 'owner', 3000, 3000),
    ];
    expect(await poll([], [thread('T_1', 'R_1', late)])).toEqual(['late']);
    const before = [
      comment('q', 'owner'),
      at('mine2', 'owner', 2000, 6000),
      at('before', author, 4000, 4000),
    ];
    expect(await poll([], [thread('T_2', 'R_1', before)])).toEqual([]);
  });

  it('notifies of the author and of answers to the owner, and only counts other reviewers', async () => {
    const mine = comment('q', 'owner');
    const ids = await poll(
      [comment('other', 'lee')],
      [
        thread('T_1', 'R_1', [mine, comment('answer', 'lee', 'It is the default.\nReally.')]),
        thread('T_2', 'R_9', [comment('theirs', 'lee')]),
      ],
    );
    expect(ids).toEqual(['other', 'answer', 'theirs']);
    expect(alerts).toEqual([
      {
        sessionId: session.id,
        title: expect.stringMatching(/ #\d+: lee answered on changed\.txt$/),
        body: 'It is the default.',
        review: { comments: [{ id: 'answer', entry: { kind: 'sent', id: 'R_1' } }] },
      },
    ]);
    expect(shown()).toEqual(['needs_you', '1 new comment']);
    await seen('answer');
    expect(shown()).toEqual(['idle', null]);
  });

  it('covers one read with one notification, which opens the oldest comment', async () => {
    const first = comment('a', author);
    const mine = comment('q', 'owner');
    await poll([first], [thread('T_1', 'R_1', [mine, comment('b', 'lee')])]);
    expect(alerts).toMatchObject([
      {
        title: expect.stringMatching(/: 2 new comments$/),
        body: `From ${author}, lee.`,
        review: {
          comments: [
            { id: 'a', entry: { kind: 'others' } },
            { id: 'b', entry: { kind: 'sent', id: 'R_1' } },
          ],
        },
      },
    ]);
  });

  it('notifies once, also after an edit, and not later of what came while it was off', async () => {
    const first = comment('a', author);
    await poll([first]);
    await poll([{ ...first, body: 'Edited.', lastEditedAt: new Date(clock).toISOString() }]);
    expect(alerts).toHaveLength(1);
    await notifications(false);
    const second = comment('b', author);
    expect(await poll([first, second])).toEqual(['a', 'b']);
    await notifications(true);
    await poll([first, second]);
    expect(alerts).toHaveLength(1);
  });

  it('takes what the owner saw or answered as no longer new', async () => {
    const [q, a, b, c] = [
      comment('q', 'owner'),
      comment('a', 'lee'),
      comment('b', author),
      comment('c', author),
    ];
    expect(await poll([b, c], [thread('T_1', 'R_1', [q, a])])).toEqual(['a', 'b', 'c']);
    await env.client.request('reviews.reply', {
      sessionId: session.id,
      target: { kind: 'thread', threadId: 'T_1' },
      body: 'Thanks.',
    });
    await env.client.request('reviews.reply', {
      sessionId: session.id,
      target: { kind: 'comment', commentId: 'b' },
      body: 'Good.',
    });
    const left = async () =>
      (await env.client.request('reviews.get', { sessionId: session.id })).newComments;
    expect(await left()).toEqual(['c']);
    await seen('c', 'nothing');
    expect(await left()).toEqual([]);
    expect(
      await env.client.request('reviews.newComments', { sessionIds: [session.id, 'gone'] }),
    ).toEqual([
      { sessionId: session.id, ids: [], concerns: [], advice: null },
      { sessionId: 'gone', ids: [], concerns: [], advice: null },
    ]);
  });

  it('keeps an answer new that came before a reply from the app without the owner seeing it', async () => {
    const [q, a] = [comment('q', 'owner'), comment('a', 'lee')];
    await poll([], [thread('T_1', 'R_1', [q, a])]);
    const unseen = comment('unseen', 'lee');
    await env.client.request('reviews.reply', {
      sessionId: session.id,
      target: { kind: 'thread', threadId: 'T_1' },
      body: 'Thanks.',
    });
    const posted = comment('C_posted', 'owner');
    expect(await poll([], [thread('T_1', 'R_1', [q, a, unseen, posted])])).toEqual(['unseen']);
    const onHost = comment('later', 'owner');
    expect(await poll([], [thread('T_1', 'R_1', [q, a, unseen, posted, onHost])])).toEqual([]);
  });

  it('keeps what the owner saw while a reply went out', async () => {
    const [a, b] = [comment('a', author), comment('b', author)];
    await poll([a, b]);
    const post = env.host.addComment.bind(env.host);
    env.host.addComment = async (...args) => {
      await seen('b');
      return post(...args);
    };
    await env.client.request('reviews.reply', {
      sessionId: session.id,
      target: { kind: 'comment', commentId: 'a' },
      body: 'Good.',
    });
    expect(env.daemon.store.review(session.id)!.seenComments).toEqual([
      'b',
      'a',
      expect.any(String),
    ]);
  });

  it('takes a comment of the owner on GitHub as an answer to the ones before it', async () => {
    const [a, mine, b] = [comment('a', author), comment('mine', 'owner'), comment('b', author)];
    const q = comment('q', 'owner');
    const threads = [thread('T_1', 'R_1', [q, comment('c', 'lee')])];
    expect(await poll([a, mine, b], threads)).toEqual(['b', 'c']);
  });

  it('announces nothing from before the version that watches comments', async () => {
    env.daemon.store.updateReview(session.id, { newSince: clock + 1500 });
    expect(await poll([comment('old', author), comment('new', author)])).toEqual(['new']);
    expect(alerts).toHaveLength(1);
  });
});
