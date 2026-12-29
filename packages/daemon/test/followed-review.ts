import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import type { Session, SessionAlert } from '@sessionhub/protocol';
import { toSnapshot, type PullRequestNode } from '../src/hosts/github/pull-requests.ts';
import type { Following } from '../src/review-sessions/following.ts';
import type { AssessmentInput } from '../src/review-sessions/review-follower.ts';
import { prNode } from './github-answers.ts';
import { reviewDaemon } from './review-daemon.ts';

type Decision = AssessmentInput['concerns'][number];

/**
 * A daemon with a review session for each test of the suite that calls it, where the owner
 * requested changes at the first head. No message reaches the agent: `sends` has their texts.
 */
export function followedReview() {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;
  let alerts: SessionAlert[];
  let author: string;
  /** Each comment is later than the one before it. */
  let clock: number;
  /** When the host took each review that the daemon sent. */
  let sentAt: string[];

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
    clock = Date.now();
    alerts = [];
    sentAt = [];
    author = env.daemon.store.review(session.id)!.author;
    env.client.on('session.alert', (alert) => alerts.push(alert));
    vi.spyOn(env.daemon.sessions, 'deliverToAgent').mockImplementation(async (_id, _text, sent) => {
      sent.onSubmitted?.();
      return true;
    });
  });
  afterEach(() => env.close());

  const comment = (id: string, login: string, body = `${id}.`) => ({
    id,
    body,
    createdAt: new Date((clock += 1000)).toISOString(),
    lastEditedAt: null as string | null,
    author: { login, __typename: 'User' },
  });
  const thread = (
    id: string,
    nodes: Array<ReturnType<typeof comment>>,
    resolvedBy: string | null = null,
  ) => ({
    id,
    isResolved: resolvedBy !== null,
    resolvedBy: resolvedBy && { login: resolvedBy },
    isOutdated: false,
    path: 'changed.txt',
    line: 2,
    startLine: null,
    originalLine: 2,
    originalStartLine: null,
    comments: { nodes },
    reviewOf: { nodes: [{ pullRequestReview: { id: 'R_1' } }] },
  });
  /** A submitted review of the owner. */
  const ownReview = (id: string, state: string, oid: string, at: string) => ({
    id,
    state,
    body: '',
    submittedAt: at,
    createdAt: at,
    commit: { oid },
    viewerDidAuthor: true,
    author: { login: 'owner', __typename: 'User' },
  });
  /** The first review of the owner, and each one that the daemon sent. */
  const ownReviews = () => [
    ownReview('R_1', 'CHANGES_REQUESTED', env.repo.head, new Date(session.createdAt).toISOString()),
    ...env.host.submitted.map(({ commit, event }, index) => {
      const state = { approve: 'APPROVED', request_changes: 'CHANGES_REQUESTED' }[event as string];
      sentAt[index] ??= new Date().toISOString();
      return ownReview(`PRR_${index + 1}`, state ?? 'COMMENTED', commit, sentAt[index]);
    }),
  ];
  /** Changes what the host answers from now on. */
  const answer = (
    threads: Array<ReturnType<typeof thread>>,
    patch: Record<string, unknown> = {},
  ) => {
    const node = () =>
      ({
        ...prNode(),
        headRefOid: env.repo.head,
        baseRefOid: env.repo.baseTip,
        comments: { totalCount: 0, nodes: [] },
        reviews: { nodes: ownReviews() },
        reviewThreads: { nodes: threads },
        ...patch,
      }) as PullRequestNode;
    const { headRefOid, baseRefOid, baseRefName, ownRequest } = node();
    const known = env.host.reviewable.get('acme/widgets#1')!;
    env.host.reviewable.set('acme/widgets#1', {
      ...known,
      headRefOid: headRefOid!,
      baseRefOid: baseRefOid!,
      baseRefName,
      reviewRequested: !!ownRequest,
    });
    env.host.answer = () => toSnapshot(node(), Date.now());
  };
  const view = () => env.client.request('reviews.get', { sessionId: session.id });
  /** Changes the answer of the host, and reads the pull request. */
  const poll = async (...params: Parameters<typeof answer>) => {
    answer(...params);
    await env.daemon.reviewPoller.poll();
    return view();
  };
  /** Pushes a commit with `files` to the pull request, and gives its id. */
  const push = (files: Record<string, string>) => {
    const { fork, git } = env.repo;
    for (const [path, text] of Object.entries(files)) writeFileSync(join(fork, path), text);
    git(fork, 'add', '.');
    git(fork, 'commit', '-q', '-m', 'push');
    git(fork, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/1/head');
    return git(fork, 'rev-parse', 'HEAD');
  };
  const sends = () =>
    vi.mocked(env.daemon.sessions.deliverToAgent).mock.calls.map(([, text]) => String(text));
  const record = () => env.daemon.store.review(session.id)!;
  /** Changes what the daemon stored about the time, as if the time went by. */
  const setFollowing = (patch: Partial<Following>) =>
    env.daemon.store.updateReview(session.id, { following: { ...record().following, ...patch } });
  const decide = (id: string, patch: Partial<Decision> = {}): Decision => ({
    id,
    decision: 'settled',
    note: 'The text is lower case now.',
    author_asks: false,
    answers: [],
    commits: [],
    ...patch,
  });
  /** Gives the daemon an answer of the agent about the pinned commits. */
  const assess = (patch: Partial<AssessmentInput> = {}) => {
    const { head, base, baseRefName, following } = record();
    return env.daemon.reviewFollower.assess(session.id, {
      message: following.message,
      head,
      base,
      base_branch: baseRefName,
      concerns: [],
      comments: [],
      outcome: 'wait',
      reason: 'The author still works on it.',
      author_asks: false,
      author_done: false,
      ...patch,
    });
  };
  const asked = () => comment('q', 'owner', 'Keep it lower case.');

  return {
    get env() {
      return env;
    },
    get session() {
      return session;
    },
    /** The notifications so far. */
    get alerts() {
      return alerts;
    },
    get author() {
      return author;
    },
    answer,
    asked,
    assess,
    comment,
    decide,
    ownReview,
    ownReviews,
    poll,
    push,
    record,
    sends,
    setFollowing,
    thread,
    view,
  };
}
