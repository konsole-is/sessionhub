import { describe, expect, it } from 'vitest';
import type { HostComment, HostReview, HostReviewThread } from '@sessionhub/protocol';
import { reviewRecord } from '../../test/helpers.ts';
import type { ReviewRecord } from '../store/store.ts';
import { attentionAlert, attentionOf } from './attention.ts';
import { concernParts, concernsOf, markOf, markOfPoint } from './concerns.ts';
import {
  aroundLastOwnIn,
  authorDone,
  commentKey,
  NOT_FOLLOWED,
  stateOfThread,
  type Assessment,
  type ConcernAssessment,
  type Following,
  type Point,
} from './following.ts';
import { heardOf, reviewEvents } from './review-events.ts';

const MINUTE = 60_000;
const NOW = 1000 * MINUTE;
const unsent = { comments: 0, suggestions: 0 };

const comment = (login: string, at: number, patch: Partial<HostComment> = {}): HostComment => ({
  id: `${login}-${at}`,
  author: { login, bot: false },
  body: `From ${login}`,
  createdAt: at,
  editedAt: null,
  ...patch,
});
const asked = comment('owner', 1);
const answer = comment('mona', 2);
const thread = (
  comments: HostComment[] = [asked],
  patch: Partial<HostReviewThread> = {},
): HostReviewThread => ({
  id: 'T1',
  path: 'retry.go',
  startLine: null,
  line: 2,
  resolved: false,
  resolvedBy: null,
  outdated: false,
  comments,
  reviewId: 'R1',
  ...patch,
});
const sent = (at: number, patch: Partial<HostReview> = {}): HostReview => ({
  id: `R${at}`,
  author: { login: 'owner', bot: false },
  state: 'commented',
  body: '',
  submittedAt: at,
  commitOid: 'a'.repeat(40),
  ...patch,
});

/** A review by `owner` of a pull request of `mona`, from minute 0. */
const review = (
  threads: HostReviewThread[],
  following: Partial<Following> = {},
  patch: Partial<ReviewRecord> = {},
  host: Partial<ReviewRecord['hostData']> = {},
) =>
  reviewRecord({
    reviewedHead: 'a'.repeat(40),
    hostThreads: threads,
    hostData: { viewer: 'owner', comments: [], reviews: [], sentReviews: [sent(1)], ...host },
    following: { ...NOT_FOLLOWED, headAt: NOW, ...following },
    ...patch,
  });
const ownerReview = review([]);
/** What the agent decided about `at` as it was. */
const decided = (
  at: HostReviewThread,
  decision: ConcernAssessment['decision'],
  patch: Partial<ConcernAssessment> = {},
): Partial<Following> => ({
  concerns: {
    [at.id]: {
      ...stateOfThread(at, ownerReview),
      decision,
      note: 'Capped at 5.',
      authorAsks: false,
      own: 'owner-1@',
      code: '',
      at: 10,
      ...patch,
    },
  },
});
const said = (outcome: Assessment['outcome'], patch: Partial<Assessment> = {}): Assessment => ({
  head: 'a'.repeat(40),
  base: 'b'.repeat(40),
  baseRefName: 'main',
  outcome,
  reason: 'Because.',
  authorAsks: false,
  authorDone: false,
  asked: [],
  comments: [],
  ownReplies: [],
  at: 10,
  ...patch,
});
const concern = (record: ReviewRecord, agentRuns = true, now = NOW) =>
  concernsOf(record, { agentRuns, now })[0];
const due = { owedSince: NOW - MINUTE };

describe('a concern that waits for an assessment', () => {
  it('stays in its group with a mark, and shows no old note', () => {
    const answered = thread([asked, answer]);
    expect(concern(review([answered], due))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'waiting',
      checking: true,
    });
    const again = thread([asked, answer, comment('mona', 5)]);
    const question = decided(answered, 'ask_owner', { authorAsks: true });
    expect(concern(review([again], { ...due, ...question }))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'needs_you',
      checking: true,
    });
  });

  it('needs the owner as before when the agent is stopped or does not answer in ten minutes', () => {
    const answered = review([thread([asked, answer])], due);
    expect(concern(answered, false)).toEqual({ id: 'T1', kind: 'thread', group: 'needs_you' });
    expect(concern(answered, true, NOW + 8 * MINUTE)?.checking).toBe(true);
    expect(concern(answered, true, NOW + 9 * MINUTE)).toMatchObject({ group: 'needs_you' });
    const sentLate = review([thread([asked, answer])], { ...due, askedAt: NOW });
    expect(concern(sentLate, true, NOW + 9 * MINUTE)?.checking).toBe(true);
  });

  it('is checked again after a change of the pull request itself, also when it was settled', () => {
    const settled = decided(thread(), 'settled');
    const changed = review([thread()], { ...due, ...settled, code: 'new' });
    expect(concern(changed)).toMatchObject({ group: 'settled', checking: true });
    expect(concern(review([thread()], { ...due, ...settled }))).toMatchObject({
      group: 'settled',
      settledBy: 'agent',
      note: 'Capped at 5.',
    });
  });

  it('keeps the decision about older code while the agent is stopped', () => {
    const settled = decided(thread(), 'settled');
    expect(concern(review([thread()], { ...due, ...settled, code: 'new' }), false)).toMatchObject({
      group: 'settled',
      note: 'Capped at 5.',
    });
  });

  it('is not checked when the owner resolved it on GitHub, until someone answers after that', () => {
    const resolved = { resolved: true, resolvedBy: 'owner' };
    const settled = { id: 'T1', kind: 'thread', group: 'settled', settledBy: 'you' };
    const changed = { ...due, code: 'new' };
    expect(concern(review([thread([asked], resolved)], changed))).toEqual(settled);
    const own = thread([asked, answer, comment('owner', 3)], resolved);
    expect(concern(review([own], changed))).toEqual(settled);
    expect(concern(review([thread([asked, answer], resolved)], changed))).toMatchObject({
      group: 'settled',
      checking: true,
    });
  });

  it('is not checked while nothing happened in it since the review', () => {
    expect(concern(review([thread()], due))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'waiting',
    });
  });

  it('is not checked when the owner settled it, until someone else writes in it', () => {
    const settled = { concernMarks: { T1: markOf(thread(), ownerReview, 'settled') } };
    const changed = { ...due, code: 'new' };
    expect(concern(review([thread()], changed, settled))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'settled',
      settledBy: 'you',
    });
    expect(concern(review([thread([asked, answer])], changed, settled))).toMatchObject({
      group: 'waiting',
      checking: true,
    });
  });
});

describe('a concern that the agent assessed', () => {
  const answered = thread([asked, answer]);

  it('needs the owner once the author asked, answered or resolved it, and else when the author is done', () => {
    const question = decided(answered, 'ask_owner', { authorAsks: true, suggestedReply: 'Yes.' });
    expect(concern(review([answered], question))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'needs_you',
      note: 'Capped at 5.',
      assessedAt: question.concerns!.T1!.at,
      suggestedReply: 'Yes.',
    });
    // Another concern without an answer changes nothing.
    const open = thread([asked], { id: 'T2' });
    const resolved = thread([asked], { resolved: true, resolvedBy: 'mona' });
    for (const each of [answered, resolved]) {
      const record = review([each, open], decided(each, 'ask_owner'));
      expect(concernsOf(record, { now: NOW }).map(({ group }) => group)).toEqual([
        'needs_you',
        'waiting',
      ]);
    }
    const pushed = decided(thread(), 'ask_owner');
    expect(concern(review([thread()], pushed))).toMatchObject({ group: 'waiting', held: true });
    const done = { ...pushed, assessment: said('wait', { authorDone: true }) };
    expect(concern(review([thread()], done))).toMatchObject({ group: 'needs_you' });
    expect(concern(review([thread()], done))).not.toHaveProperty('held');
  });

  it('holds no decision after the end of the pull request, and none that is not of the owner', () => {
    const pushed = decided(thread(), 'ask_owner');
    expect(concern(review([thread()], pushed, { endedAt: NOW }))).not.toHaveProperty('held');
    expect(concern(review([thread()], decided(thread(), 'waiting')))).not.toHaveProperty('held');
  });

  it('counts an answer only as the agent knew it, while it is checked again', () => {
    const pushed = decided(thread(), 'ask_owner');
    expect(concern(review([answered], { ...due, ...pushed }))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'waiting',
      checking: true,
      held: true,
    });
    const more = thread([asked, answer, comment('mona', 5)]);
    expect(concern(review([more], { ...due, ...decided(answered, 'ask_owner') }))).toMatchObject({
      group: 'needs_you',
      checking: true,
    });
  });

  it('needs the owner once the author resolved it without a fix', () => {
    const resolved = thread([asked], { resolved: true, resolvedBy: 'mona' });
    expect(concern(review([resolved], decided(resolved, 'waiting')))?.group).toBe('needs_you');
    const open = decided(answered, 'waiting');
    expect(concern(review([answered], open), true, NOW + 30 * MINUTE)?.group).toBe('waiting');
  });

  it('waits for the author after the owner answered, without the old note', () => {
    const question = decided(answered, 'ask_owner', { authorAsks: true });
    const replied = thread([asked, answer, comment('owner', 20)]);
    expect(concern(review([replied], question))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'waiting',
    });
    const marked = { concernMarks: { T1: markOf(answered, ownerReview, 'waiting') } };
    expect(concern(review([answered], question, marked))).toMatchObject({ group: 'waiting' });
  });

  it('is checked again after a reply of the owner, and waits for the author until then', () => {
    const replied = thread([asked, answer, comment('owner', 20)]);
    const checking = { id: 'T1', kind: 'thread', group: 'waiting', checking: true };
    const marked = { concernMarks: { T1: markOf(replied, ownerReview, 'waiting') } };
    for (const decision of ['ask_owner', 'settled'] as const) {
      const found = { ...due, ...decided(answered, decision, { authorAsks: true }) };
      expect(concern(review([replied], found))).toEqual(checking);
      expect(concern(review([replied], found, marked))).toEqual(checking);
    }
  });

  it('needs the owner when it was resolved again after the owner answered', () => {
    const resolved = { resolved: true, resolvedBy: 'mona' };
    const found = decided(thread([asked, answer], resolved), 'ask_owner');
    const again = thread([asked, answer, comment('owner', 3)], resolved);
    expect(concern(review([again], found))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'needs_you',
    });
  });

  it('does not count a resolve from before the last answer of the owner', () => {
    const before = thread([asked, answer], { resolved: true, resolvedBy: 'mona' });
    const replied = { ...before, comments: [...before.comments, comment('owner', 20)] };
    const marked = { concernMarks: { T1: { ...markOf(before, ownerReview, 'waiting'), at: 5 } } };
    const found = decided(replied, 'waiting', { own: 'owner-1@ owner-20@' });
    expect(concern(review([replied], found, marked))?.group).toBe('waiting');
  });

  it('does not count that resolve either after an edit of an earlier answer', () => {
    const resolved = { resolved: true, resolvedBy: 'mona' };
    const reply = comment('owner', 20);
    const mark = markOf(thread([asked, answer, reply], resolved), ownerReview, 'waiting');
    const edited = thread([asked, { ...answer, editedAt: 30 }, reply], resolved);
    const marked = { concernMarks: { T1: mark } };
    const own = { own: 'owner-1@ owner-20@' };
    expect(concern(review([edited], decided(edited, 'waiting', own), marked))).toMatchObject({
      group: 'waiting',
    });
    expect(concern(review([edited], decided(edited, 'ask_owner', own), marked))).toMatchObject({
      held: true,
    });
  });

  it('does not count that resolve while the agent checks why the thread is open again', () => {
    const comments = [asked, answer, comment('owner', 20)];
    const resolved = thread(comments, { resolved: true, resolvedBy: 'mona' });
    const own = { own: 'owner-1@ owner-20@' };
    const waits = decided(resolved, 'waiting', { ...own, answered: false });
    expect(concern(review([thread(comments)], { ...due, ...waits }))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'waiting',
      checking: true,
    });
    const edited = [asked, answer, comment('owner', 20, { editedAt: 30 })];
    expect(concern(review([thread(edited)], { ...due, ...waits }))?.group).toBe('waiting');
  });

  it('needs the owner only when the author was ready after they asked for more', () => {
    const resolved = thread([asked, comment('owner', 20)], { resolved: true, resolvedBy: 'mona' });
    const waits = decided(resolved, 'waiting', { own: 'owner-1@ owner-20@', answered: false });
    const marked = { concernMarks: { T1: { ...markOf(resolved, ownerReview, 'waiting'), at: 5 } } };
    const groups = (at: (time: number) => ReviewRecord) =>
      [10, 30].map((time) => concern(at(time))?.group);
    const both = ['waiting', 'needs_you'];
    expect(groups((readyAt) => review([resolved], waits, marked, { readyAt }))).toEqual(both);
    const asks = (at: number) => {
      const host = { reviewRequest: { by: 'mona', at } };
      const heard = heardOf(review([resolved], waits, marked, host));
      return review([resolved], { ...waits, heard }, marked, host);
    };
    expect(groups(asks)).toEqual(both);
    const assessment = said('wait', { authorDone: true, at: 40 });
    const wrote = (each: HostComment) =>
      review([resolved], { ...waits, assessment }, marked, { comments: [each] });
    expect(groups((at) => wrote(comment('mona', at)))).toEqual(both);
    expect(groups((editedAt) => wrote(comment('mona', 2, { editedAt })))).toEqual(both);
    // The agent did not see it yet.
    expect(concern(wrote(comment('mona', 50)))?.group).toBe('waiting');
    const other = (editedAt: number) => thread([comment('mona', 2, { editedAt })], { id: 'T2' });
    expect(
      groups((editedAt) => review([resolved, other(editedAt)], { ...waits, assessment }, marked)),
    ).toEqual(both);
  });

  it('goes by the later one of the agent and the owner', () => {
    const marked = { concernMarks: { T1: { ...markOf(answered, ownerReview, 'waiting'), at: 5 } } };
    const question = decided(answered, 'ask_owner', { authorAsks: true });
    expect(concern(review([answered], question, marked))?.group).toBe('needs_you');
  });
});

describe('when the author is done', () => {
  const other = thread([asked, answer]);
  const waits = decided(other, 'ask_owner');
  const isDone = (record: ReviewRecord, now = NOW) => authorDone(record, concernParts(record), now);
  const done = (
    host: Partial<ReviewRecord['hostData']>,
    following: Partial<Following> = {},
    now = NOW,
    threads = [other],
  ) => isDone(review(threads, { ...waits, ...following }, {}, host), now);

  it('is after the agent went through a new request of the author, and of nobody else', () => {
    const asks = (by: string, at: number, isHeard = true) => {
      const host = { reviewRequest: { by, at } };
      const heard = isHeard ? heardOf(review([other], waits, {}, host)) : null;
      return done(host, { heard });
    };
    expect(asks('mona', 2)).toBe(true);
    expect(asks('mona', 2, false)).toBe(false);
    expect(asks('lee', 2)).toBe(false);
    // It asked for the review that the owner sent.
    expect(asks('mona', 1)).toBe(false);
  });

  it('is after the draft is ready', () => {
    expect(done({ readyAt: 2 })).toBe(true);
    expect(done({ readyAt: 1 })).toBe(false);
  });

  it('is 30 minutes after the last push when every concern has an answer', () => {
    const later = NOW + 30 * MINUTE;
    expect(done({}, {}, later - 1)).toBe(false);
    expect(done({}, {}, later)).toBe(true);
    expect(done({}, {}, later, [other, thread([asked], { id: 'T2' })])).toBe(false);
  });

  it('does not count a resolved thread where the owner asked for more after that', () => {
    const later = NOW + 30 * MINUTE;
    const resolved = thread([asked, comment('owner', 20)], { resolved: true, resolvedBy: 'mona' });
    const marked = { concernMarks: { T1: markOf(resolved, ownerReview, 'waiting') } };
    expect(isDone(review([resolved]), later)).toBe(true);
    expect(isDone(review([resolved], {}, marked), later)).toBe(false);
    const [first, reply] = resolved.comments;
    const between = thread([first!, { ...answer, editedAt: 30 }, reply!], {
      resolved: true,
      resolvedBy: 'mona',
    });
    expect(isDone(review([between], {}, marked), later)).toBe(false);
    const again = { ...resolved, comments: [...resolved.comments, comment('mona', 30)] };
    expect(isDone(review([again], {}, marked), later)).toBe(true);
  });

  it('counts a settled concern only while the owner asked for nothing more in it', () => {
    const later = NOW + 30 * MINUTE;
    const second = thread([asked], { id: 'T2' });
    const settled = {
      concerns: { ...waits.concerns, ...decided(second, 'settled').concerns },
    };
    expect(done({}, settled, later, [other, second])).toBe(true);
    const asksMore = thread([asked, comment('owner', 20)], { id: 'T2' });
    expect(done({}, settled, later, [other, asksMore])).toBe(false);
  });

  it('counts what the owner settled only until someone answers in it', () => {
    const later = NOW + 30 * MINUTE;
    const second = thread([asked], { id: 'T2' });
    const marked = { concernMarks: { T2: markOf(second, ownerReview, 'settled') } };
    const first = (at: HostReviewThread) => isDone(review([other, at], waits, marked), later);
    expect(first(second)).toBe(true);
    const asksMore = thread([asked, answer, comment('owner', 20)], { id: 'T2' });
    expect(first(asksMore)).toBe(false);
  });
});

describe('what needs the owner', () => {
  const calls = (record: ReviewRecord, now = NOW) =>
    attentionOf(record, { agentRuns: true, now, unsent }).map(
      ({ concern: called, advice }) => called?.id ?? advice?.outcome,
    );

  it('is a question of the author at once, and one thing for a concern and the outcome', () => {
    const answered = thread([asked, answer]);
    const question = decided(answered, 'ask_owner', { authorAsks: true });
    expect(calls(review([answered], { ...question, assessment: said('ask_owner') }))).toEqual([
      'T1',
    ]);
    expect(calls(review([], { assessment: said('ask_owner', { authorAsks: true }) }))).toEqual([
      'ask_owner',
    ]);
  });

  it('is no question any more once the owner answered it on the whole pull request', () => {
    const wrote = (each: HostComment, ownReplies: string[] = []) => {
      const question = { assessment: said('ask_owner', { authorAsks: true, ownReplies }) };
      return calls(review([], question, {}, { comments: [each] }));
    };
    const reply = comment('owner', 9);
    expect(wrote(reply)).toEqual([]);
    expect(wrote(reply, [commentKey(reply)])).toEqual(['ask_owner']);
    expect(wrote(comment('mona', 11))).toEqual(['ask_owner']);
  });

  it('is nothing more once the owner answered each concern that the outcome was about', () => {
    const answered = thread([asked, answer]);
    const question = decided(answered, 'ask_owner', { authorAsks: true });
    const replied = thread([asked, answer, comment('owner', 20)]);
    const done = { authorDone: true, asked: ['T1'] };
    const asks = { ...question, assessment: said('ask_owner', done) };
    expect(calls(review([replied], asks))).toEqual([]);
    const marked = { concernMarks: { T1: markOf(answered, ownerReview, 'settled') } };
    expect(calls(review([answered], asks, marked))).toEqual([]);
    const both = { ...question, assessment: said('ask_owner', { ...done, authorAsks: true }) };
    expect(calls(review([replied], both))).toEqual(['ask_owner']);
  });

  it('notifies about several concerns also after a new review cleared the outcome', () => {
    const threads = [thread([asked, answer]), thread([asked, answer], { id: 'T2' })];
    const concerns = Object.assign(
      {},
      ...threads.map((each) => decided(each, 'ask_owner', { authorAsks: true }).concerns),
    ) as Following['concerns'];
    const record = review(threads, { concerns, assessment: null });
    const due = attentionOf(record, { agentRuns: true, now: NOW, unsent });
    expect(attentionAlert(record, due)).toMatchObject({
      title: expect.stringMatching(/2 concerns need you$/),
      body: 'Capped at 5.',
    });
  });

  it('is a new review only when the author was ready after the owner asked for more', () => {
    const resolved = thread([asked, comment('owner', 20)], { resolved: true, resolvedBy: 'mona' });
    const own = { own: 'owner-1@ owner-20@', answered: false };
    const marked = { concernMarks: { T1: { ...markOf(resolved, ownerReview, 'waiting'), at: 5 } } };
    const again = (decision: ConcernAssessment['decision'], readyAt: number) => {
      const found = { ...decided(resolved, decision, own), assessment: said('review_again') };
      return calls(review([resolved], found, marked, { readyAt }));
    };
    expect(again('waiting', 10)).toEqual([]);
    expect(again('waiting', 30)).toContain('review_again');
    expect(again('settled', 10)).toEqual(['review_again']);
  });

  it('is a decision on another concern although the owner asked for more in one', () => {
    const more = thread([asked, comment('owner', 20)], { resolved: true, resolvedBy: 'mona' });
    const other = thread([asked], { id: 'T2' });
    const waits = decided(more, 'waiting', { own: 'owner-1@ owner-20@', answered: false });
    const differs = decided(other, 'ask_owner', { answered: false });
    const concerns = { ...waits.concerns, ...differs.concerns };
    const marked = { concernMarks: { T1: { ...markOf(more, ownerReview, 'waiting'), at: 5 } } };
    expect(calls(review([more, other], { concerns }, marked, { readyAt: 10 }))).toEqual(['T2']);
  });

  it('is a new review only when the author is done', () => {
    const again = review([], { assessment: said('review_again') });
    expect(calls(again)).toEqual([]);
    expect(calls(again, NOW + 30 * MINUTE)).toEqual(['review_again']);
  });

  it('waits for the assessment of other commits, but not with a question of the author', () => {
    const moved = { head: 'c'.repeat(40) };
    const later = NOW + 30 * MINUTE;
    const shown = (assessment: Assessment, owedSince: number | null) =>
      calls(review([], { assessment, owedSince, headAt: NOW }, moved), later);
    for (const outcome of ['review_again', 'ask_owner'] as const) {
      expect(shown(said(outcome), null)).toEqual([]);
      expect(shown(said(outcome), later - 9 * MINUTE)).toEqual([]);
      expect(shown(said(outcome), later - 10 * MINUTE)).toEqual([outcome]);
    }
    expect(shown(said('ask_owner', { authorAsks: true }), null)).toEqual(['ask_owner']);
  });

  it('is no approval once the owner opened a settled concern again', () => {
    const settled = { ...decided(thread(), 'settled'), assessment: said('approve') };
    expect(calls(review([thread()], settled))).toEqual(['approve']);
    const open = { T1: { ...markOf(thread(), ownerReview, 'waiting'), at: 20 } };
    expect(calls(review([thread()], settled, { concernMarks: open }))).toEqual([]);
  });

  it('is an approval at once, for the assessed commits only', () => {
    const ready = { assessment: said('approve') };
    expect(calls(review([], ready))).toEqual(['approve']);
    expect(calls(review([], ready, { head: 'c'.repeat(40) }))).toEqual([]);
    expect(calls(review([], ready, { base: 'c'.repeat(40) }))).toEqual([]);
    expect(calls(review([], ready, { baseRefName: 'next' }))).toEqual([]);
    expect(calls(review([], ready, { isOwn: true }))).toEqual([]);
    const approved = { sentReviews: [sent(1, { state: 'approved' })] };
    expect(calls(review([], ready, {}, approved))).toEqual([]);
  });

  it('is nothing after a new review of the owner or the end of the pull request', () => {
    const ready = { assessment: said('approve') };
    expect(calls(review([], ready, {}, { sentReviews: [sent(11)] }))).toEqual([]);
    expect(calls(review([], ready, { endedAt: 5 }))).toEqual([]);
  });

  it('has another key after an edit of any answer or comment of the author', () => {
    const later = comment('mona', 5);
    const edited = { ...answer, editedAt: 9 };
    const key = (record: ReviewRecord) =>
      attentionOf(record, { agentRuns: true, now: NOW + 30 * MINUTE, unsent })[0]?.key;
    const inThread = (comments: HostComment[]) => {
      const at = thread([asked, ...comments]);
      return key(review([at], decided(at, 'ask_owner')));
    };
    expect(inThread([edited, later])).not.toBe(inThread([answer, later]));
    const onWhole = (comments: HostComment[]) => {
      const heard = heardOf(review([], {}, {}, { comments }));
      const known = { authorAsks: true, comments: heard.comments };
      return key(review([], { assessment: said('ask_owner', known) }));
    };
    expect(onWhole([edited, later])).not.toBe(onWhole([answer, later]));
    expect(onWhole([answer, later])).toBe(onWhole([answer, later]));
  });

  it('keeps its key when another assessment finds the same', () => {
    const answered = thread([asked, answer]);
    const key = (record: ReviewRecord) =>
      attentionOf(record, { agentRuns: true, now: NOW + 30 * MINUTE, unsent })[0]?.key;
    const first = decided(answered, 'ask_owner');
    const second = decided(answered, 'ask_owner', { note: 'Still 5.', code: 'new', at: 20 });
    expect(key(review([answered], first))).toBe(
      key(review([answered], { ...second, code: 'new' })),
    );
    const more = thread([asked, answer, comment('mona', 5)]);
    expect(key(review([more], decided(more, 'ask_owner')))).not.toBe(
      key(review([answered], first)),
    );
  });
});

describe('reviewEvents', () => {
  const kinds = (before: ReviewRecord, after: ReviewRecord) =>
    reviewEvents(heardOf(before), after).map(({ kind }) => kind);

  it('finds a new head and a new base branch, and no new merge base of a push', () => {
    const before = review([]);
    const head = 'c'.repeat(40);
    expect(kinds(before, before)).toEqual([]);
    expect(kinds(before, review([], {}, { head, base: 'd'.repeat(40) }))).toEqual(['head']);
    expect(kinds(before, review([], {}, { baseRefName: 'next' }))).toEqual(['base']);
    expect(kinds(before, review([], {}, { base: 'd'.repeat(40) }))).toEqual(['base']);
  });

  it('finds an answer, an edit and a changed state of a thread of the owner only', () => {
    const before = review([thread()]);
    const answered = review([thread([asked, answer])]);
    expect(kinds(before, answered)).toEqual(['answered']);
    expect(
      kinds(answered, review([thread([asked, { ...answer, body: 'No.', editedAt: 9 }])])),
    ).toEqual(['edited']);
    expect(
      kinds(
        before,
        review([thread([asked, comment('ci', 3, { author: { login: 'ci', bot: true } })])]),
      ),
    ).toEqual([]);
    const resolved = (resolvedBy: string) =>
      review([thread([asked], { resolved: true, resolvedBy })]);
    expect(kinds(before, resolved('mona'))).toEqual(['resolved']);
    expect(kinds(resolved('mona'), before)).toEqual(['reopened']);
    expect(kinds(before, resolved('owner'))).toEqual(['settled']);
    const theirs = thread([comment('lee', 1)]);
    expect(kinds(review([theirs]), review([thread([comment('lee', 1), answer])]))).toEqual([]);
  });

  it('finds a reply of the owner in a concern that they did not settle', () => {
    const before = review([thread([asked, answer])]);
    const replied = thread([asked, answer, comment('owner', 3)]);
    expect(reviewEvents(heardOf(before), review([replied]))).toEqual([
      { kind: 'replied', concernId: 'T1' },
    ]);
    expect(kinds(review([replied]), review([replied]))).toEqual([]);
    // The first comment of a new thread is no reply.
    expect(kinds(review([]), review([thread()]))).toEqual([]);
    expect(kinds(review([]), review([thread([asked, comment('owner', 3)])]))).toEqual(['replied']);
    const settled = { concernMarks: { T1: markOf(replied, ownerReview, 'settled') } };
    expect(kinds(before, review([replied], {}, settled))).toEqual(['settled']);
    const theirs = [comment('lee', 1), comment('owner', 3)];
    expect(kinds(review([thread([comment('lee', 1)])]), review([thread(theirs)]))).toEqual([]);
  });

  it('finds an edit of the comment that the assessment of a concern is about', () => {
    const heard = heardOf(review([thread()]));
    const rewritten = thread([{ ...asked, editedAt: 5 }]);
    expect(reviewEvents(heard, review([rewritten]))).toEqual([]);
    const settled = decided(thread(), 'settled');
    expect(reviewEvents(heard, review([rewritten], settled))).toEqual([
      { kind: 'rewritten', concernId: 'T1' },
    ]);
    const owed = { ...settled, owedSince: NOW - MINUTE };
    expect(concern(review([rewritten], owed))).toMatchObject({ group: 'settled', checking: true });
    expect(concern(review([rewritten], settled))).toEqual({
      id: 'T1',
      kind: 'thread',
      group: 'waiting',
    });
  });

  it('finds no event in what the owner reopened from sessionhub', () => {
    const resolved = thread([asked], { resolved: true, resolvedBy: 'mona' });
    const mark = markOf(thread(), ownerReview, 'waiting');
    const reopened = (patch: object) =>
      kinds(
        review([resolved]),
        review([thread()], {}, { concernMarks: { T1: { ...mark, ...patch } } }),
      );
    expect(reopened({ reopened: true })).toEqual([]);
    // The owner only answered there, before the author resolved it.
    expect(reopened({})).toEqual(['reopened']);
  });

  it('finds a comment of the author, a dismissed review and a request for a review', () => {
    const before = review([]);
    const host = (patch: Partial<ReviewRecord['hostData']>) => review([], {}, {}, patch);
    expect(kinds(before, host({ comments: [answer] }))).toEqual(['comment']);
    expect(kinds(before, host({ comments: [comment('lee', 2)] }))).toEqual([]);
    expect(kinds(before, host({ sentReviews: [sent(1, { state: 'dismissed' })] }))).toEqual([
      'dismissed',
    ]);
    const request = { reviewRequest: { by: 'mona', at: 5 } };
    expect(kinds(before, host(request))).toEqual(['request']);
    expect(kinds(host(request), host(request))).toEqual([]);
    expect(kinds(host(request), before)).toEqual([]);
  });

  it('starts with everything that happened since the review', () => {
    const first = (record: ReviewRecord) => reviewEvents(null, record).map(({ kind }) => kind);
    const host = (patch: Partial<ReviewRecord['hostData']>) => first(review([], {}, {}, patch));
    expect(first(review([thread()]))).toEqual([]);
    expect(first(review([thread([asked, answer])]))).toEqual(['first', 'answered']);
    expect(first(review([thread([asked, comment('owner', 3)])]))).toEqual(['first', 'replied']);
    expect(first(review([], {}, { head: 'c'.repeat(40) }))).toEqual(['first', 'head']);
    expect(host({ comments: [answer] })).toEqual(['first', 'comment']);
    expect(host({ reviews: [sent(2, { author: answer.author })] })).toEqual(['first', 'comment']);
    expect(host({ reviewRequest: { by: 'mona', at: 5 } })).toEqual(['first', 'request']);
    expect(host({ sentReviews: [sent(1, { state: 'dismissed' })] })).toEqual([
      'first',
      'dismissed',
    ]);
  });

  it('starts with nothing from before the last review', () => {
    const before = {
      comments: [answer],
      reviewRequest: { by: 'mona', at: 2 },
      sentReviews: [sent(1, { state: 'dismissed' }), sent(3)],
    };
    expect(reviewEvents(null, review([], {}, {}, before))).toEqual([]);
    const answered = (patch: Partial<HostComment>, more: HostComment[] = []) =>
      reviewEvents(
        null,
        review([thread([asked, { ...answer, ...patch }, ...more])], {}, {}, before),
      ).map(({ kind }) => kind);
    expect(answered({})).toEqual([]);
    expect(answered({ editedAt: 5 })).toEqual(['first', 'edited']);
    expect(answered({}, [comment('mona', 5)])).toEqual(['first', 'answered']);
    const rewritten = { ...before, comments: [{ ...answer, editedAt: 5 }] };
    expect(reviewEvents(null, review([], {}, {}, rewritten)).map(({ kind }) => kind)).toEqual([
      'first',
      'comment',
    ]);
  });
});

describe('a point of a comment of the owner', () => {
  const request = comment('owner', 1, { id: 'IC1', body: 'Use the queue.' });
  const point = (patch: Partial<Point> = {}): Point => ({
    id: 'P1',
    commentId: 'IC1',
    text: 'Use the queue.',
    quote: 'Use the queue.',
    by: 'agent',
    since: [],
    unmatched: [],
    changedAt: null,
    ...patch,
  });
  const withPoint = (
    following: Partial<Following> = {},
    comments: HostComment[] = [request],
    patch: Partial<ReviewRecord> = {},
  ) => review([], { points: [point()], ...following }, patch, { comments });
  const found = (patch: Partial<ConcernAssessment> = {}): Partial<Following> => ({
    concerns: {
      P1: {
        replies: [],
        resolved: false,
        decision: 'waiting',
        note: 'Not yet.',
        authorAsks: false,
        own: null,
        code: '',
        at: 10,
        ...patch,
      },
    },
  });
  const later = comment('mona', 20, { id: 'IC2' });

  it('waits for the author, and is no concern without its comment or on a pull request of the owner', () => {
    expect(concern(withPoint())).toEqual({ id: 'P1', kind: 'point', group: 'waiting' });
    expect(concern(withPoint({}, []))).toBeUndefined();
    expect(concern(withPoint({}, [request], { author: 'owner' }))).toBeUndefined();
  });

  it('is checked again after a comment of the author, and keeps the last finding without the agent', () => {
    const answered = [request, later];
    expect(concern(withPoint({ ...found(), ...due }, answered))).toMatchObject({
      group: 'waiting',
      checking: true,
    });
    expect(concern(withPoint(found(), answered), false)).toMatchObject({
      group: 'waiting',
      note: 'Not yet.',
    });
  });

  it('needs the owner once a comment of the author is matched to it, and not after a commit', () => {
    const commit = { kind: 'commit' as const, oid: 'c'.repeat(40), subject: 'Use it', at: 5 };
    const asks = found({ decision: 'ask_owner', replies: ['IC2@'] });
    const pushed = withPoint({ ...asks, points: [point({ since: [commit] })] }, [request, later]);
    expect(concern(pushed)).toMatchObject({ group: 'waiting', held: true });
    const since = [{ kind: 'comment' as const, id: 'IC2' }];
    const matched = withPoint(
      { ...found({ decision: 'ask_owner', replies: ['IC2@'] }), points: [point({ since })] },
      [request, later],
    );
    expect(concern(matched)).toMatchObject({ group: 'needs_you' });
  });

  it('does not count what the author wrote before the request as an answer', () => {
    const earlier = comment('mona', 0, { id: 'IC0' });
    const since = [{ kind: 'comment' as const, id: 'IC0' }];
    const about = {
      ...found({ decision: 'ask_owner', replies: ['IC0@'] }),
      points: [point({ since })],
    };
    const inComment = withPoint(about, [earlier, { ...request, createdAt: 3 }]);
    expect(concern(inComment)).toMatchObject({ group: 'waiting', held: true });
    expect(authorDone(inComment, concernParts(inComment), NOW + 31 * MINUTE)).toBe(false);
    const inReview = review(
      [],
      { ...about, points: [point({ since, commentId: 'R1' })] },
      {},
      { comments: [earlier], sentReviews: [sent(1, { body: request.body })] },
    );
    expect(concern(inReview)).toMatchObject({ group: 'waiting', held: true });
  });

  it('counts an assessment and an answer only while the owner asked for nothing more in it', () => {
    const since = ['IC2', 'IC3'].map((id) => ({ kind: 'comment' as const, id }));
    const asksMore = comment('owner', 30, { id: 'IC3' });
    const settled = found({ decision: 'settled', replies: ['IC2@'] });
    const record = withPoint({ ...settled, points: [point({ since })] }, [
      request,
      later,
      asksMore,
    ]);
    expect(concern(record, false)).toEqual({ id: 'P1', kind: 'point', group: 'waiting' });
    const parts = concernParts(record);
    expect(authorDone(record, parts, NOW + 31 * MINUTE)).toBe(false);
  });

  it('is no question any more once the owner answered it or said that it is no concern', () => {
    const reply = comment('owner', 30, { id: 'IC3' });
    const calls = (patch: Partial<Point>, comments: HostComment[], authorAsks = false) =>
      attentionOf(
        withPoint(
          {
            ...found({ decision: 'ask_owner' }),
            points: [point(patch)],
            assessment: said('ask_owner', {
              authorDone: true,
              authorAsks,
              asked: ['P1'],
              ownReplies: [commentKey(request)],
            }),
          },
          [request, ...comments],
        ),
        { agentRuns: true, now: NOW, unsent },
      ).map(({ concern: called, advice }) => called?.id ?? advice?.outcome);
    const since = [{ kind: 'comment' as const, id: 'IC3' }];
    expect(calls({}, [])).toEqual(['P1']);
    expect(calls({ since }, [reply])).toEqual([]);
    expect(calls({ removed: true }, [])).toEqual([]);
    // The author asked something else on the whole pull request.
    expect(calls({ since }, [reply], true)).toEqual(['ask_owner']);
  });

  it('keeps the key of its notification until a new comment answers it', () => {
    const asks = (since: Point['since'], comments: HostComment[], at = 10) =>
      withPoint(
        {
          ...found({
            decision: 'ask_owner',
            authorAsks: true,
            at,
            replies: comments.map(commentKey),
          }),
          points: [point({ since })],
        },
        [request, ...comments],
      );
    const key = (record: ReviewRecord) =>
      attentionOf(record, { agentRuns: true, now: NOW, unsent })[0]?.key;
    const first = key(asks([{ kind: 'comment', id: 'IC2' }], [later]));
    expect(first).toBeDefined();
    const third = comment('mona', 30, { id: 'IC3' });
    expect(key(asks([{ kind: 'comment', id: 'IC2' }], [later, third], 11))).toBe(first);
    expect(
      key(
        asks(
          [
            { kind: 'comment', id: 'IC2' },
            { kind: 'comment', id: 'IC3' },
          ],
          [later, third],
        ),
      ),
    ).not.toBe(first);
  });

  it('stays settled by the owner until the author edits a comment about it', () => {
    const settledWith = (since: Point['since'], comments: HostComment[]) => {
      const points = [point({ since })];
      const before = withPoint({ points }, [request, later]);
      const concernMarks = { P1: markOfPoint(before, points[0]!, 'settled') };
      return withPoint({ points, ...due }, [request, ...comments], { concernMarks });
    };
    const about = [{ kind: 'comment' as const, id: 'IC2' }];
    const edited = { ...later, editedAt: 40 };
    const settled = { group: 'settled', settledBy: 'you' };
    expect(concern(settledWith(about, [later, comment('mona', 30)]))).toMatchObject(settled);
    expect(concern(settledWith([], [edited]))).toMatchObject(settled);
    expect(concern(settledWith(about, [edited]))).toMatchObject({ checking: true });
  });

  it('is open for the agent again after the owner settled it and edited a reply about it', () => {
    const reply = comment('owner', 30, { id: 'IC3' });
    const points = [point({ since: [{ kind: 'comment', id: 'IC3' }] })];
    const before = withPoint({ points }, [request, reply]);
    const concernMarks = { P1: markOfPoint(before, points[0]!, 'settled') };
    const settledWith = (...comments: HostComment[]) =>
      withPoint({ points }, [request, ...comments], { concernMarks });
    expect(concern(settledWith(reply, later))).toMatchObject({ group: 'settled' });
    const edited = settledWith({ ...reply, editedAt: 40 });
    expect(concern(edited, false)).toEqual({ id: 'P1', kind: 'point', group: 'waiting' });
    expect(reviewEvents(heardOf(settledWith(reply)), edited)).toEqual([
      { kind: 'rewritten', concernId: 'P1' },
    ]);
  });

  it('is checked again, and can notify again, after an edit of a comment about it', () => {
    const since = ['IC2', 'IC3'].map((id) => ({ kind: 'comment' as const, id }));
    const reply = comment('owner', 30, { id: 'IC3' });
    const asks = (comments: HostComment[], patch: Partial<Following> = {}) =>
      withPoint(
        {
          ...found({ decision: 'ask_owner', authorAsks: true, replies: ['IC2@'], own: 'IC3@' }),
          points: [point({ since })],
          ...patch,
        },
        [request, ...comments],
      );
    const rewritten = asks([later, { ...reply, editedAt: 40 }]);
    const heard = heardOf(asks([later, reply]));
    expect(reviewEvents(heard, rewritten)).toEqual([{ kind: 'rewritten', concernId: 'P1' }]);
    expect(concern(rewritten, false)).toEqual({ id: 'P1', kind: 'point', group: 'waiting' });
    const key = (comments: HostComment[], replies: string[]) => {
      const now = found({ decision: 'ask_owner', authorAsks: true, replies, own: 'IC3@' });
      return attentionOf(asks(comments, now), { agentRuns: true, now: NOW, unsent })[0]?.key;
    };
    const first = key([later, reply], ['IC2@']);
    expect(first).toBeDefined();
    expect(key([{ ...later, editedAt: 40 }, reply], ['IC2@40'])).not.toBe(first);
  });

  it('can notify again after an edit of the comment that the owner marked as a whole', () => {
    const points = [point({ by: 'you' })];
    const key = (body: string) => {
      const comments = [{ ...request, body }];
      const { own } = aroundLastOwnIn(points[0]!, withPoint({}, comments));
      const asks = found({ decision: 'ask_owner', authorAsks: true, own });
      const now = withPoint({ ...asks, points }, comments);
      return attentionOf(now, { agentRuns: true, now: NOW, unsent })[0]?.key;
    };
    const first = key(request.body);
    expect(first).toBeDefined();
    expect(key('Use the queue for restores too.')).not.toBe(first);
  });

  it('is not settled by the agent any more after an edit of the comment that answered it', () => {
    const points = [point({ since: [{ kind: 'comment', id: 'IC2' }] })];
    const settled = { ...found({ decision: 'settled', replies: ['IC2@'] }), points };
    const groupOf = (...comments: HostComment[]) =>
      concern(withPoint(settled, [request, ...comments]), false)?.group;
    expect(groupOf(later)).toBe('settled');
    expect(groupOf(later, comment('mona', 30))).toBe('settled');
    expect(groupOf({ ...later, editedAt: 40 })).toBe('waiting');
  });

  it('is not settled by the agent any more after an edit of the review that answered it', () => {
    const answered = sent(2, { id: 'R2', author: later.author, body: 'Done.' });
    const points = [point({ since: [{ kind: 'comment', id: 'R2' }] })];
    const settled = found({ decision: 'settled', replies: [commentKey(answered)] });
    const withReview = (patch: Partial<HostReview> = {}) =>
      review(
        [],
        { ...settled, points },
        {},
        {
          comments: [request],
          reviews: [{ ...answered, ...patch }],
        },
      );
    expect(concern(withReview(), false)?.group).toBe('settled');
    const edited = withReview({ body: 'Done, but not for restores.' });
    expect(concern(edited, false)?.group).toBe('waiting');
    expect(reviewEvents(heardOf(withReview()), edited)).toEqual([{ kind: 'comment', id: 'R2' }]);
  });

  it('is checked again after an edit of any reply of the owner about it', () => {
    const replies = [30, 31].map((at) => comment('owner', at, { id: `IC${at}` }));
    const points = [point({ since: replies.map(({ id }) => ({ kind: 'comment' as const, id })) })];
    const own = replies.map(commentKey).join(' ');
    const settled = { ...found({ decision: 'settled', own }), points };
    const [first, last] = replies;
    const before = withPoint(settled, [request, first!, last!]);
    const edited = withPoint(settled, [request, { ...first!, editedAt: 40 }, last!]);
    expect(concern(before, false)?.group).toBe('settled');
    expect(concern(edited, false)?.group).toBe('waiting');
    expect(reviewEvents(heardOf(before), edited)).toEqual([{ kind: 'rewritten', concernId: 'P1' }]);
  });

  it('makes an event of a reply of the owner about it', () => {
    const reply = comment('owner', 30, { id: 'IC3' });
    const since = [{ kind: 'comment' as const, id: 'IC3' }];
    const events = (before: ReviewRecord) =>
      reviewEvents(heardOf(before), withPoint({ points: [point({ since })] }, [request, reply]));
    const replied = { kind: 'replied', concernId: 'P1' };
    expect(events(withPoint())).toContainEqual(replied);
    expect(events(withPoint({ points: [point({ by: 'you' })] }))).toContainEqual(replied);
    expect(events(withPoint({ points: [point({ since })] }, [request, reply]))).toEqual([]);
  });

  it('makes an event of a new, an edited and a marked comment, and of the last removed point', () => {
    const before = withPoint();
    const heard = heardOf(before);
    expect(reviewEvents(null, before)).toEqual([
      { kind: 'first' },
      { kind: 'own', id: 'IC1', edited: false },
    ]);
    expect(reviewEvents(heard, before)).toEqual([]);
    const next = comment('owner', 5, { id: 'IC3', body: 'One more.' });
    const edited = { ...request, body: 'Use a queue.' };
    expect(reviewEvents(heard, withPoint({}, [edited, next]))).toEqual([
      { kind: 'own', id: 'IC1', edited: true },
      { kind: 'own', id: 'IC3', edited: false },
    ]);
    const marked = (patch: Partial<Point>) =>
      reviewEvents(heard, withPoint({ points: [point({ changedAt: 7, ...patch })] }));
    expect(marked({})).toEqual([{ kind: 'point', pointId: 'P1' }]);
    expect(marked({ removed: true })).toEqual([{ kind: 'settled' }]);
  });

  it('finds every comment of the owner in what an older version stored', () => {
    const { ownComments: _own, points: _points, ...older } = heardOf(withPoint());
    expect(reviewEvents(older, withPoint())).toEqual([{ kind: 'own', id: 'IC1', edited: false }]);
  });
});
