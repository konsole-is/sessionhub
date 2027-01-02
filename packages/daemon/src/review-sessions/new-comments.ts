import type {
  HostComment,
  HostReview,
  HostReviewThread,
  ReviewEntry,
  SessionAlert,
} from '@sessionhub/protocol';
import { firstLine } from '../review/alerts.ts';
import type { ReviewRecord } from '../store/store.ts';
import { commentKey, ownApproval, shownAt, writtenByOwner } from './following.ts';

/** A comment of someone else on the pull request that the owner did not see yet. */
export interface NewComment {
  id: string;
  author: string;
  body: string;
  at: number;
  key: string;
  opensAuthorThread?: true;
  /** The entry of the Reviews tab that shows it. */
  entry: ReviewEntry;
  /** What its author did, such as "commented". */
  did: string;
  /** True for a person's answer to the owner, and for each comment of the author. */
  notifies: boolean;
}

/** When the pull request merged or closed, or null while it is open. */
export const endOf = ({ endedAt, hostData }: ReviewRecord): number | null =>
  // `endedAt` is when sessionhub noticed, and a comment can come between the two.
  endedAt === null ? null : (hostData.closedAt ?? endedAt);

export function authorThreadKeys({ author, hostThreads }: ReviewRecord) {
  return hostThreads.flatMap(({ comments: [first] }) =>
    first && !first.pending && !first.author.bot && first.author.login === author
      ? [commentKey(first)]
      : [],
  );
}

export function authorThreadAfterApproval(
  key: string,
  at: number,
  approval: HostReview,
  { approvalThreads }: ReviewRecord['following'],
) {
  if (at !== approval.submittedAt) return at > approval.submittedAt;
  return approvalThreads?.reviewId !== approval.id || !approvalThreads.known.includes(key);
}

/** The entry of the Reviews tab that shows `thread`. */
export function entryOfThread(
  { reviewId }: HostReviewThread,
  { hostData }: Pick<ReviewRecord, 'hostData'>,
): ReviewEntry {
  return reviewId && hostData.sentReviews.some(({ id }) => id === reviewId)
    ? { kind: 'sent', id: reviewId }
    : { kind: 'others' };
}

/**
 * The comments of `review` that are new to the owner, oldest first. None is from a bot or from
 * before `newSince`. An answer that the owner wrote on the host clears what came before it in
 * its thread, or on the whole pull request. A reply from sessionhub is in `seenComments`, with
 * what the owner could see then. An approval of the owner and the end of the pull request clear
 * everything before them.
 */
export function newComments(review: ReviewRecord): NewComment[] {
  const { viewer, comments, reviews } = review.hostData;
  // Without the login, the comments of the owner look like those of someone else.
  if (viewer === null) return [];
  const seen = new Set(review.seenComments);
  const { updates } = review.following;
  const approval = ownApproval(review);
  const ended = endOf(review) ?? 0;
  const ownAt = Math.max(
    0,
    ...comments
      .filter(({ id, author }) => author.login === viewer && !seen.has(id) && !(id in updates))
      .map(shownAt),
  );
  const found: NewComment[] = [];
  const publishedAt = (comment: HostComment | HostReview) =>
    'submittedAt' in comment ? comment.submittedAt : shownAt(comment);
  const feedbackAt = (comment: HostComment | HostReview) =>
    Math.max(publishedAt(comment), comment.editedAt ?? 0);
  const add = (
    comment: HostComment | HostReview,
    place: Pick<NewComment, 'entry' | 'did'>,
    thread?: HostReviewThread,
  ) => {
    const { login, bot } = comment.author;
    if (login === viewer || bot || seen.has(comment.id)) return;
    const at = feedbackAt(comment);
    if (publishedAt(comment) < review.newSince || at <= ended) return;
    const opensAuthorThread = login === review.author && thread?.comments[0]?.id === comment.id;
    const key = commentKey(comment);
    if (approval) {
      const newer = opensAuthorThread
        ? authorThreadAfterApproval(key, at, approval, review.following)
        : at > approval.submittedAt;
      if (!newer) return;
    }
    found.push({
      id: comment.id,
      author: login,
      body: comment.body,
      at,
      key,
      ...(opensAuthorThread && { opensAuthorThread }),
      ...place,
      notifies: thread?.comments[0]?.author.login === viewer || login === review.author,
    });
  };
  for (const comment of comments)
    if (feedbackAt(comment) > ownAt) add(comment, { entry: { kind: 'others' }, did: 'commented' });
  for (const sent of reviews)
    if (feedbackAt(sent) > ownAt) add(sent, { entry: { kind: 'others' }, did: 'reviewed' });
  for (const thread of review.hostThreads) {
    const entry = entryOfThread(thread, review);
    const owners = thread.comments[0]?.author.login === viewer;
    const own = new Set(writtenByOwner(thread, review).map(({ id }) => id));
    const at = (comment: HostComment) =>
      own.has(comment.id) ? shownAt(comment) : feedbackAt(comment);
    const shown = thread.comments.filter(({ pending }) => !pending).sort((a, b) => at(a) - at(b));
    const answered = shown.findLastIndex(({ id }) => own.has(id) && !seen.has(id));
    for (const comment of shown.slice(answered + 1))
      add(comment, { entry, did: `${owners ? 'answered' : 'wrote'} on ${thread.path}` }, thread);
  }
  return found.sort((a, b) => a.at - b.at);
}

/** One notification about the comments `due` of `review`, oldest first. */
export function commentAlert(review: ReviewRecord, due: NewComment[]): SessionAlert | null {
  const [oldest] = due;
  if (!oldest) return null;
  const label = `${review.slug} #${review.number}`;
  const { sessionId } = review;
  const names = [...new Set(due.map(({ author }) => author))];
  return {
    sessionId,
    review: { comments: due.map(({ id, entry }) => ({ id, entry })) },
    ...(due.length === 1
      ? { title: `${label}: ${oldest.author} ${oldest.did}`, body: firstLine(oldest.body) }
      : { title: `${label}: ${due.length} new comments`, body: `From ${names.join(', ')}.` }),
  };
}
