import type { HostReview, ProposedReview } from '@sessionhub/protocol';
import type { ReviewCommentRecord, ReviewRecord } from '../store/store.ts';
import { confirmed, MAX_TRIES } from './approval.ts';
import { isAutoreview, lastReviewAt, type Round } from './following.ts';

/** What the agent proposed for its next review, and the owner left alone. */
export interface UnsentRound {
  comments: ReviewCommentRecord[];
  overall: ProposedReview | null;
}

/**
 * Whether a comment that the agent proposes now goes out without the owner: it answers a message
 * to an agent that runs the review, and no request of the owner for suggestions.
 */
export const takesProposals = ({ following, suggestions }: ReviewRecord) =>
  isAutoreview(following) &&
  following.askedAt !== null &&
  following.round.assessedAt === null &&
  suggestions?.state !== 'asked';

export const isEmptyRound = ({ comments, overall }: UnsentRound) =>
  comments.length === 0 && overall === null;

/** The part of `unsent` that is about the pinned diff of `review`. */
export const atPins = (unsent: UnsentRound, { head, base }: ReviewRecord): UnsentRound => ({
  comments: unsent.comments.filter(({ outdated, writtenAt }) => !outdated && writtenAt === head),
  overall: unsent.overall?.head === head && unsent.overall.base === base ? unsent.overall : null,
});

/**
 * What of `unsent` can go out as the next review of the agent, or null: the assessment that came
 * after it must be about the pinned commits, and no review went out for that assessment.
 */
export function dueRound(review: ReviewRecord, unsent: UnsentRound): UnsentRound | null {
  const { following, head, base, baseRefName } = review;
  const { assessment, round, rounds, roundRefused: refused } = following;
  if (!isAutoreview(following) || review.endedAt !== null || review.pendingReview) return null;
  if (!assessment || round.assessedAt !== assessment.at || assessment.at <= lastReviewAt(review))
    return null;
  if (
    assessment.head !== head ||
    assessment.base !== base ||
    assessment.baseRefName !== baseRefName
  )
    return null;
  if (rounds.some(({ assessedAt }) => assessedAt === assessment.at)) return null;
  if (refused?.assessedAt === assessment.at && refused.tries >= MAX_TRIES) return null;
  const due = atPins(unsent, review);
  return isEmptyRound(due) ? null : due;
}

const plain = (text: string) => text.replace(/\r\n?/g, '\n').trim();

/** `rounds` after the host listed `listed`, as `confirmed` says. */
export const roundsAfter = (rounds: Round[], listed: HostReview[]) =>
  confirmed(
    rounds,
    listed,
    ({ state, body }, round) => state === 'commented' && plain(body) === plain(round.body),
  );
