import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostComment, HostReviewThread, Session } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { reviewRecord } from '../../test/helpers.ts';
import { reviewDaemon } from '../../test/review-daemon.ts';
import { concernsOf, markOf, marksAfterRead, type ConcernMarks } from './concerns.ts';

const comment = (login: string, at: number, patch: Partial<HostComment> = {}): HostComment => ({
  id: `${login}-${at}`,
  author: { login, bot: false },
  body: `From ${login}`,
  createdAt: at,
  editedAt: null,
  ...patch,
});

const thread = (
  comments: HostComment[],
  patch: Partial<HostReviewThread> = {},
): HostReviewThread => ({
  id: 'T1',
  path: 'changed.txt',
  startLine: null,
  line: 2,
  resolved: false,
  resolvedBy: null,
  outdated: false,
  comments,
  reviewId: 'R1',
  ...patch,
});

const asked = comment('owner', 1);
const answer = comment('mona', 2);
const ownerReview = reviewRecord({
  hostData: { viewer: 'owner', comments: [], reviews: [], sentReviews: [] },
});

const group = (
  hostThread: HostReviewThread,
  concernMarks: ConcernMarks = {},
  viewer: string | null = 'owner',
) =>
  concernsOf(
    reviewRecord({
      hostData: { viewer, comments: [], reviews: [], sentReviews: [] },
      hostThreads: [hostThread],
      concernMarks,
    }),
  )[0]?.group;

describe('concernsOf', () => {
  it('waits for the author until someone answers, and again after the owner answers', () => {
    expect(group(thread([asked]))).toBe('waiting');
    expect(group(thread([asked, answer]))).toBe('needs_you');
    expect(group(thread([asked, answer, comment('owner', 3)]))).toBe('waiting');
  });

  it('goes by when others could see a comment, not by when its author began it', () => {
    const late = comment('mona', 2, { publishedAt: 9 });
    expect(group(thread([asked, late, comment('owner', 3)]))).toBe('needs_you');
  });

  it('goes by the order in the thread when two comments came in the same second', () => {
    const own = comment('owner', 2);
    expect(group(thread([asked, answer, own]))).toBe('waiting');
    expect(group(thread([asked, own, answer]))).toBe('needs_you');
  });

  it('does not take a comment of a bot, or one that is not submitted, for an answer', () => {
    const bot = comment('ci', 2, { author: { login: 'ci', bot: true } });
    expect(group(thread([asked, bot]))).toBe('waiting');
    expect(group(thread([asked, comment('mona', 2, { pending: true })]))).toBe('waiting');
  });

  it('needs the owner when someone else resolved it, and not when the owner did', () => {
    expect(group(thread([asked], { resolved: true, resolvedBy: 'mona' }))).toBe('needs_you');
    expect(group(thread([asked], { resolved: true, resolvedBy: null }))).toBe('needs_you');
    expect(group(thread([asked, answer], { resolved: true, resolvedBy: 'owner' }))).toBe('settled');
  });

  it('stays settled for data that does not say who resolved it', () => {
    const { resolvedBy: _, ...old } = thread([asked], { resolved: true });
    expect(group(old)).toBe('settled');
  });

  it('keeps a decision of an older version, which has the ids of the comments only', () => {
    const mark = { ...markOf(thread([asked, answer]), ownerReview, 'settled'), known: [answer.id] };
    expect(group(thread([asked, answer]), { T1: mark })).toBe('settled');
    expect(group(thread([asked, answer, comment('mona', 3)]), { T1: mark })).toBe('needs_you');
  });

  it('lists only the threads that the owner started, and none before the login is known', () => {
    expect(group(thread([answer, asked]))).toBeUndefined();
    expect(group(thread([comment('owner', 1, { pending: true })]))).toBeUndefined();
    expect(group(thread([asked]), {}, null)).toBeUndefined();
  });

  describe('a concern that the owner settled', () => {
    const settled = (at: HostReviewThread) => ({ T1: markOf(at, ownerReview, 'settled') });

    it('stays settled until someone else writes in it', () => {
      const before = thread([asked, answer]);
      expect(group(before, settled(before))).toBe('settled');
      const own = thread([asked, answer, comment('owner', 3)]);
      expect(group(own, settled(before))).toBe('settled');
      expect(group(thread([asked, answer, comment('mona', 4)]), settled(before))).toBe('needs_you');
    });

    it('needs the owner when someone else writes in it after the owner resolved it', () => {
      const resolved = { resolved: true, resolvedBy: 'owner' };
      const marks = settled(thread([asked, answer], resolved));
      const later = [asked, answer, comment('mona', 4)];
      expect(group(thread(later, resolved), marks)).toBe('needs_you');
      expect(group(thread([...later, comment('owner', 5)], resolved), marks)).toBe('settled');
      const open = settled(thread([asked, answer]));
      expect(group(thread(later, resolved), open)).toBe('settled');
    });

    it('stays settled when it is resolved, and opens when it is reopened', () => {
      const open = thread([asked]);
      const resolved = thread([asked], { resolved: true, resolvedBy: 'mona' });
      expect(group(resolved, settled(open))).toBe('settled');
      expect(group(open, settled(resolved))).toBe('waiting');
    });
  });

  it('waits after the owner answered in a resolved thread, until it changes again', () => {
    const resolved = thread([asked], { resolved: true, resolvedBy: 'mona' });
    const marks = { T1: markOf(resolved, ownerReview, 'waiting') };
    expect(group(resolved, marks)).toBe('waiting');
    expect(group(thread([asked, answer], { resolved: true, resolvedBy: 'mona' }), marks)).toBe(
      'needs_you',
    );
  });
});

describe('marksAfterRead', () => {
  const byMona = { resolved: true, resolvedBy: 'mona' };
  const after = (before: HostReviewThread, now: HostReviewThread, marks: ConcernMarks = {}) => {
    const hostData = { viewer: 'owner', comments: [], reviews: [], sentReviews: [] };
    return marksAfterRead(reviewRecord({ hostData, hostThreads: [before], concernMarks: marks }), [
      now,
    ]);
  };

  it('keeps an answer of someone else open that is newer than the one of the owner', () => {
    const own = comment('owner', 3);
    const now = thread([asked, answer, own, comment('mona', 4)], byMona);
    expect(group(now, after(thread([asked, answer], byMona), now))).toBe('needs_you');
  });

  it('goes by the order of the comments that came in the same second', () => {
    const own = comment('owner', 3);
    const before = thread([asked], byMona);
    const answered = thread([asked, comment('mona', 3), own], byMona);
    expect(group(answered, after(before, answered))).toBe('waiting');
    const asksAgain = thread([asked, own, comment('mona', 3)], byMona);
    expect(group(asksAgain, after(before, asksAgain))).toBe('needs_you');
  });

  it('forgets that the owner reopened a thread once it is resolved again', () => {
    const mark = { ...markOf(thread([asked]), ownerReview, 'waiting'), reopened: true as const };
    const open = thread([asked]);
    expect(after(open, open, { T1: mark })).toEqual({ T1: mark });
    const { reopened: _, ...plain } = mark;
    expect(after(open, thread([asked], byMona), { T1: mark })).toEqual({ T1: plain });
  });

  it('does not count an answer that came in the same read as the resolve', () => {
    const now = thread([asked, answer, comment('owner', 3)], byMona);
    expect(after(thread([asked, answer]), now)).toEqual({});
  });

  it('does not count an answer when someone resolved the thread again since', () => {
    const before = thread([asked], { resolved: true, resolvedBy: 'owner' });
    expect(after(before, thread([asked, comment('owner', 3)], byMona))).toEqual({});
  });

  it.each(['waiting', 'settled'] as const)(
    'needs the owner when a %s concern is reopened and resolved again',
    (decision) => {
      const resolved = thread([asked], byMona);
      const marks = { T1: markOf(resolved, ownerReview, decision) };
      const reopened = after(resolved, thread([asked]), marks);
      expect(group(resolved, after(thread([asked]), resolved, reopened))).toBe('needs_you');
      const byLee = thread([asked], { resolved: true, resolvedBy: 'lee' });
      expect(group(byLee, after(resolved, byLee, marks))).toBe('needs_you');
    },
  );

  it('keeps a decision about data that did not say who resolved the thread', () => {
    const { resolvedBy: _, ...old } = thread([asked], { resolved: true });
    const marks = { T1: markOf(old, ownerReview, 'settled') };
    expect(after(old, thread([asked], byMona), marks)).toEqual(marks);
  });

  it('keeps a decision of the owner', () => {
    const before = thread([asked], byMona);
    const marks = { T1: markOf(before, ownerReview, 'settled') };
    expect(after(before, thread([asked, comment('owner', 3)], byMona), marks)).toEqual(marks);
  });
});

describe('the concerns of a review session', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
    const { hostData } = env.daemon.store.review(session.id)!;
    env.daemon.store.updateReview(session.id, {
      newSince: 0,
      hostData: { ...hostData, viewer: 'owner' },
      hostThreads: [
        thread([asked, answer]),
        thread([comment('lee', 1)], { id: 'T2', reviewId: null }),
      ],
    });
  });

  afterEach(() => env.close());

  const view = () => env.client.request('reviews.get', { sessionId: session.id });
  const resolve = (resolved: boolean, threadId = 'T1') =>
    env.client.request('reviews.resolveThread', { sessionId: session.id, threadId, resolved });
  const settle = (settled: boolean, id = 'T1') =>
    env.client.request('reviews.settle', { sessionId: session.id, id, settled });

  it('resolves and reopens the thread on the host', async () => {
    expect((await view()).concerns).toEqual([{ id: 'T1', kind: 'thread', group: 'needs_you' }]);
    await resolve(true);
    expect(await view()).toMatchObject({
      concerns: [{ group: 'settled' }],
      hostThreads: [{ resolved: true, resolvedBy: 'owner' }, {}],
    });
    await resolve(false);
    expect(await view()).toMatchObject({
      concerns: [{ group: 'waiting' }],
      hostThreads: [{ resolved: false }, {}],
    });
    expect(env.host.writes).toEqual(['resolve T1', 'unresolve T1']);
  });

  it('changes nothing when the host refuses', async () => {
    vi.spyOn(env.host, 'setResolved').mockRejectedValueOnce(new Error('No permission'));
    await expect(resolve(true)).rejects.toThrow('No permission');
    expect((await view()).concerns).toMatchObject([{ group: 'needs_you' }]);
  });

  it('settles and opens a concern without a write to the host, and counts it as seen', async () => {
    expect((await view()).newComments).toContain(answer.id);
    await settle(true);
    const settled = await view();
    expect(settled.concerns).toMatchObject([{ group: 'settled' }]);
    expect(settled.newComments).not.toContain(answer.id);
    await settle(false);
    expect((await view()).concerns).toMatchObject([{ group: 'waiting' }]);
    expect(env.host.writes).toEqual([]);
  });

  it('waits for the author after a public reply', async () => {
    await env.client.request('reviews.reply', {
      sessionId: session.id,
      target: { kind: 'thread', threadId: 'T1' },
      body: 'Please also close the file.',
    });
    expect((await view()).concerns).toMatchObject([{ group: 'waiting' }]);
  });

  it('is settled by a reply that settles it, without a change of the thread on the host', async () => {
    const reply = () =>
      env.client.request('reviews.reply', {
        sessionId: session.id,
        target: { kind: 'thread', threadId: 'T1' },
        body: 'This is fine for me.',
        settle: true,
      });
    vi.spyOn(env.host, 'reply').mockRejectedValueOnce(new Error('No permission'));
    await expect(reply()).rejects.toThrow('No permission');
    expect((await view()).concerns).toMatchObject([{ group: 'needs_you' }]);
    await reply();
    expect(await view()).toMatchObject({
      settlesReplies: true,
      concerns: [{ group: 'settled', settledBy: 'you' }],
      hostThreads: [{ resolved: false }, {}],
    });
  });

  it('refuses a thread that the review does not have, and a concern of someone else', async () => {
    await expect(resolve(true, 'T9')).rejects.toMatchObject({ code: 'invalid' });
    await expect(settle(true, 'T2')).rejects.toMatchObject({ code: 'invalid' });
  });
});
