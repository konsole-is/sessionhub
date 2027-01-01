import { describe, expect, it } from 'vitest';
import type { HostComment, HostReview, HostReviewThread } from '@sessionhub/protocol';
import { reviewRecord } from '../../test/helpers.ts';
import type { ReviewRecord } from '../store/store.ts';
import { approvalsAfter, approvalWait, type Moment } from './approval.ts';
import { attentionOf } from './attention.ts';
import { markOf } from './concerns.ts';
import { NOT_FOLLOWED, type Approval, type Assessment, type Following } from './following.ts';
import { heardOf, reviewEvents } from './review-events.ts';

const HEAD = 'a'.repeat(40);
const OLD_HEAD = 'c'.repeat(40);
const NOW = 1000 * 60_000;

const sent = (at: number, patch: Partial<HostReview> = {}): HostReview => ({
  id: `R${at}`,
  author: { login: 'owner', bot: false },
  state: 'commented',
  body: '',
  submittedAt: at,
  commitOid: HEAD,
  ...patch,
});
const comment = (login: string, at: number): HostComment => ({
  id: `${login}-${at}`,
  author: { login, bot: false },
  body: `From ${login}`,
  createdAt: at,
  editedAt: null,
});
const thread = (patch: Partial<HostReviewThread> = {}): HostReviewThread => ({
  id: 'T1',
  path: 'retry.go',
  startLine: null,
  line: 2,
  resolved: false,
  resolvedBy: null,
  outdated: false,
  comments: [comment('owner', 1)],
  reviewId: 'R1',
  ...patch,
});
const ownerReview = reviewRecord({
  hostData: { viewer: 'owner', comments: [], reviews: [], sentReviews: [] },
});
const approve: Assessment = {
  head: HEAD,
  base: 'b'.repeat(40),
  baseRefName: 'main',
  outcome: 'approve',
  reason: 'All is settled.',
  authorAsks: false,
  authorDone: false,
  asked: [],
  comments: [],
  ownReplies: [],
  at: 10,
};
const approval = (patch: Partial<Approval> = {}): Approval => ({
  reviewId: 'R20',
  head: HEAD,
  reason: 'All is settled.',
  assessedAt: 10,
  known: [],
  ...patch,
});

/** A review by `owner` that nothing holds back: the agent said to approve the pinned commits. */
const review = (
  following: Partial<Following> = {},
  patch: Partial<ReviewRecord> = {},
  host: Partial<ReviewRecord['hostData']> = {},
): ReviewRecord => {
  const record = reviewRecord({
    reviewedHead: HEAD,
    hostData: { viewer: 'owner', comments: [], reviews: [], sentReviews: [sent(1)], ...host },
    ...patch,
  });
  return {
    ...record,
    following: {
      ...NOT_FOLLOWED,
      permission: 'after_review',
      heard: heardOf(record),
      assessment: approve,
      ...following,
    },
  };
};
const at: Moment = { agentRuns: true, now: NOW, unsent: { comments: 0, suggestions: 0 } };
const wait = (record: ReviewRecord, moment: Partial<Moment> = {}) =>
  approvalWait(record, { ...at, ...moment });

describe('what an approval waits on', () => {
  it('is nothing when the agent found nothing left at the pinned commits', () => {
    expect(wait(review())).toBeNull();
    expect(wait(review(), { agentRuns: false })).toBeNull();
  });

  it('is the state of the pull request', () => {
    expect(wait(review({}, { isOwn: true }))).toBe('own');
    expect(wait(review({}, { endedAt: 5, state: 'merged' }))).toBe('ended');
    expect(wait(review({}, { state: 'draft' }))).toBe('draft');
  });

  it('is the first review of the owner, unless they allow an approval without it', () => {
    const none = { sentReviews: [] };
    const before = { reviewedHead: null };
    expect(wait(review({}, before, none))).toBe('review');
    expect(wait(review({ permission: 'without_review' }, before, none))).toBeNull();
  });

  it('is a review of the owner again when they want one after an approval without it', () => {
    const none = { sentReviews: [sent(20, { id: 'R20', state: 'dismissed' })] };
    const assessment = { ...approve, at: 30 };
    const later = (permission: Following['permission']) =>
      review({ permission, approvals: [approval()], assessment }, { reviewedHead: null }, none);
    expect(wait(later('after_review'))).toBe('review');
    expect(wait(later('ask'))).toBe('permission');
    expect(wait(later('without_review'))).toBeNull();
    const open = { ...later('after_review'), hostThreads: [thread()] };
    expect(wait(open)).toBe('concerns');
  });

  it('is a concern that is not settled', () => {
    const open = { hostThreads: [thread()] };
    expect(wait(review({}, open))).toBe('concerns');
    const concernMarks = { T1: markOf(thread(), ownerReview, 'settled') };
    expect(wait(review({}, { ...open, concernMarks }))).toBeNull();
  });

  it('is the agent after a change of the commits, the base branch or the conversation', () => {
    const other = 'd'.repeat(40);
    for (const patch of [{ head: other }, { base: other }, { baseRefName: 'next' }])
      expect(wait(review({}, patch))).toBe('agent');
    expect(wait(review({ owedSince: NOW }))).toBe('agent');
    const said = review();
    for (const login of ['owner', reviewRecord().author]) {
      const hostData = { ...said.hostData, comments: [comment(login, 20)] };
      expect(wait({ ...said, hostData })).toBe('agent');
      expect(wait({ ...said, hostData }, { agentRuns: false })).toBe('stopped');
    }
  });

  it('is what the agent said when it did not say to approve', () => {
    const said = (outcome: Assessment['outcome']) =>
      wait(review({ assessment: { ...approve, outcome } }));
    expect([said('wait'), said('ask_owner'), said('review_again')]).toEqual([
      'author',
      'decision',
      'review_again',
    ]);
    expect(wait(review({ assessment: null }))).toBe('author');
  });

  it('is what the owner did not send, in sessionhub or on the host', () => {
    expect(wait(review(), { unsent: { comments: 1, suggestions: 0 } })).toBe('unfinished');
    expect(wait(review(), { unsent: { comments: 0, suggestions: 1 } })).toBe('unfinished');
    expect(wait(review({}, { pendingReview: true }))).toBe('pending');
  });

  it('is the permission of the owner, last of all', () => {
    expect(wait(review({ permission: 'ask' }))).toBe('permission');
    expect(wait(review({ permission: null }))).toBe('permission');
    expect(wait(review({ permission: 'ask' }), { unsent: { comments: 1, suggestions: 0 } })).toBe(
      'unfinished',
    );
  });

  it('is the owner after the host refused the approval three times', () => {
    const refused = (tries: number) =>
      wait(review({ refused: { assessedAt: 10, tries, error: 'No.' } }));
    expect([refused(2), refused(3)]).toEqual([null, 'failed']);
    expect(wait(review({ refused: { assessedAt: 9, tries: 3, error: 'No.' } }))).toBeNull();
  });
});

describe('an approval of the owner', () => {
  const approved = (
    patch: Partial<HostReview> = {},
    host: Partial<ReviewRecord['hostData']> = {},
  ) => review({}, {}, { sentReviews: [sent(5, { state: 'approved', ...patch })], ...host });

  it('counts until someone dismisses it or requests a review again', () => {
    expect(wait(approved())).toBe('approved');
    expect(wait(approved({ state: 'dismissed' }))).toBeNull();
    const request = (time: number) => approved({}, { reviewRequest: { by: 'mona', at: time } });
    expect([wait(request(4)), wait(request(6))]).toEqual(['approved', null]);
    const comments = [sent(5, { state: 'approved' }), sent(6)];
    expect(wait(approved({}, { sentReviews: comments }))).toBe('approved');
  });

  it('of an earlier commit counts only while the host wants none of the last push', () => {
    const old = { commitOid: OLD_HEAD };
    expect(wait(approved(old, { headNeedsApproval: false }))).toBe('approved');
    expect(wait(approved(old, { headNeedsApproval: true }))).toBeNull();
    expect(wait(approved({}, { headNeedsApproval: true }))).toBe('approved');
  });

  it('goes out once for one answer of the agent, also before the host shows it', () => {
    expect(wait(review({ approvals: [approval({ reviewId: null })] }))).toBe('approved');
    expect(wait(review({ approvals: [approval()] }))).toBe('approved');
    expect(wait(review({ approvals: [approval({ assessedAt: 9 })] }))).toBeNull();
  });
});

describe('an approval that has no answer of the host', () => {
  const open = approval({ reviewId: null, known: ['R1'] });

  it('takes the new approval of the same commit that the host lists', () => {
    const listed = [sent(1, { state: 'approved' }), sent(30, { state: 'approved' })];
    expect(approvalsAfter([open], listed)).toEqual([{ ...open, reviewId: 'R30' }]);
  });

  it('takes it also after a push dismissed it, but no dismissed review with a text', () => {
    const dismissed = sent(30, { state: 'dismissed' });
    const written = sent(29, { state: 'dismissed', body: 'Please fix.' });
    expect(approvalsAfter([open], [written, dismissed])).toEqual([{ ...open, reviewId: 'R30' }]);
    expect(approvalsAfter([open], [written])).toEqual([]);
  });

  it('leaves an approval with a text or with comments to the owner, who wrote it', () => {
    const written = sent(30, { state: 'approved', body: 'Nice work.' });
    const commented = sent(31, { state: 'approved', commentCount: 1 });
    const dismissed = sent(32, { state: 'dismissed', commentCount: 2 });
    expect(approvalsAfter([open], [written, commented, dismissed])).toEqual([]);
    const empty = sent(33, { state: 'approved', commentCount: 0 });
    expect(approvalsAfter([open], [commented, empty])).toEqual([{ ...open, reviewId: 'R33' }]);
  });

  it('did not go out when the host lists none', () => {
    const others = [
      sent(1, { state: 'approved' }),
      sent(30),
      sent(31, { state: 'approved', commitOid: OLD_HEAD }),
    ];
    expect(approvalsAfter([approval(), open], others)).toEqual([approval()]);
  });
});

describe('what the owner must do after the agent said to approve', () => {
  const advice = (record: ReviewRecord, moment: Partial<Moment> = {}) =>
    attentionOf(record, { ...at, ...moment }).map((each) => each.advice);

  it('is nothing while sessionhub approves on its own', () => {
    expect(advice(review())).toEqual([]);
  });

  it('is to approve when sessionhub is not allowed to, or when the host refused it', () => {
    expect(advice(review({ permission: 'ask' }))).toMatchObject([
      { outcome: 'approve', reason: 'All is settled.' },
    ]);
    expect(
      advice(review({ refused: { assessedAt: 10, tries: 3, error: 'No access.' } })),
    ).toMatchObject([
      { outcome: 'approve', reason: 'sessionhub could not approve it: No access.' },
    ]);
  });

  it('is to finish the review, with what is in it', () => {
    expect(advice(review(), { unsent: { comments: 2, suggestions: 1 } })).toMatchObject([
      {
        outcome: 'finish_review',
        reason:
          'Nothing else holds the approval back. Finish your review: 2 comments not sent, 1 suggestion to decide.',
      },
    ]);
    const settled = {
      hostThreads: [thread()],
      concernMarks: { T1: markOf(thread(), ownerReview, 'settled') },
    };
    expect(advice(review({}, settled), { unsent: { comments: 1, suggestions: 0 } })).toMatchObject([
      { reason: 'Every concern is settled. Finish your review: 1 comment not sent.' },
    ]);
    expect(advice(review({}, { ...settled, pendingReview: true }))).toMatchObject([
      {
        reason:
          'Every concern is settled. You have a review on GitHub that is not submitted. Submit or discard it there.',
      },
    ]);
  });

  it('is not to finish the review while a concern is open', () => {
    const open = review({}, { hostThreads: [thread()] });
    expect(advice(open, { unsent: { comments: 2, suggestions: 0 } })).toEqual([]);
  });
});

describe('the last open concern that the owner settles', () => {
  const asks: Partial<Following> = { assessment: { ...approve, outcome: 'ask_owner' } };
  const mark = () => ({ T1: { ...markOf(thread(), ownerReview, 'settled'), at: 20 } });
  const events = (record: ReviewRecord) => reviewEvents(record.following.heard, record);

  it('goes to the agent once, so that it can say to approve', () => {
    const open = review(asks, { hostThreads: [thread()] });
    expect(events(open)).toEqual([]);
    const settled = { ...open, concernMarks: mark() };
    expect(events(settled)).toEqual([{ kind: 'settled' }]);
    expect(wait(settled)).toBe('agent');
    const heard = { ...settled, following: { ...settled.following, heard: heardOf(settled) } };
    expect(events(heard)).toEqual([]);
  });

  it('is not news while another one is open, or after the agent said to approve', () => {
    const two = review(asks, { hostThreads: [thread(), thread({ id: 'T2' })] });
    expect(events({ ...two, concernMarks: mark() })).toEqual([]);
    const approves = review({}, { hostThreads: [thread()] });
    expect(events({ ...approves, concernMarks: mark() })).toEqual([]);
  });
});
