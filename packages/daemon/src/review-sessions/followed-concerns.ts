import type { FollowedConcern, HostReviewThread } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { concernThreads } from './concerns.ts';
import {
  authorComments,
  isAutoreviewComment,
  isOwnAutoreview,
  isReviewerComment,
  isSentReply,
  matchedAnswers,
  published,
  resolvedByReviewer,
  stateOfThread,
  type Point,
  type ThreadState,
} from './following.ts';
import { hasQuote, matchesNow, openPoints, stateOfPoint } from './points.ts';

/** A concern as the agent hears of it: a thread of the owner or a point of a comment. */
export interface OpenConcern {
  id: string;
  /** Where it is, for the agent. */
  place: string;
  state: ThreadState;
  thread?: HostReviewThread;
  point?: Point;
}

/** The file and the line of a thread, for the agent. */
export const placeOf = ({ path, line, originalLine }: HostReviewThread) => {
  const at = line ?? originalLine ?? null;
  return at === null ? path : `${path}:${at}`;
};

/** The comment of a point and its first words, which no read of the host gives for its id. */
function placeOfPoint({ commentId, text }: Point): string {
  const words = text.replace(/\s+/g, ' ').trim();
  const start = words.length > 60 ? `${words.slice(0, 60)}…` : words;
  return `from the comment ${commentId} of the owner: "${start}"`;
}

/** Each thread that the owner started, and each point of their comments. */
export const allConcerns = (review: ReviewRecord): OpenConcern[] => [
  ...concernThreads(review).map((thread) => ({
    id: thread.id,
    place: placeOf(thread),
    state: stateOfThread(thread, review),
    thread,
  })),
  ...openPoints(review).map((point) => ({
    id: point.id,
    place: placeOfPoint(point),
    state: stateOfPoint(review),
    point,
  })),
];

/** The ids and the places of `concerns`, for a refusal. */
export const namesOf = (concerns: OpenConcern[]): string =>
  concerns.map(({ id, place }) => `${id} (${place})`).join(', ');

/** The concern for the message: its first comment, and what came after it. */
export function followed(
  { id, place, thread, point }: OpenConcern,
  review: ReviewRecord,
): FollowedConcern {
  const { viewer, comments: onPullRequest, reviews } = review.hostData;
  const ownAuto = isOwnAutoreview(review);
  /** The reply of an agent that ran the review about the point `id`, in the review `reviewId`. */
  const replyIn = (reviewId: string, id: string) =>
    review.following.rounds
      .filter((round) => round.reviewId === reviewId)
      .flatMap(({ replies = [] }) => replies.filter((reply) => reply.id === id))
      .map(({ body }) => ({
        author: ownAuto ? `${viewer!} (autoreview)` : `${viewer!} (the owner)`,
        body,
      }));
  const nameOf = (login: string) => (login === viewer ? `${login} (the owner)` : login);
  const authorTalk = ownAuto ? authorComments(review) : [...onPullRequest, ...reviews];
  const sentTalk = ownAuto
    ? onPullRequest.filter(({ id: commentId }) => isSentReply(commentId, review.following))
    : [];
  const earlier = review.following.concerns[id]?.decision.replace('_', ' ') ?? null;
  if (point) {
    const { text, quote, unmatched } = point;
    const since = matchesNow(point, review);
    const known = since.map((match) =>
      match.kind === 'commit' ? match.oid.slice(0, 7) : match.id,
    );
    const talk = since.flatMap((match) =>
      match.kind === 'comment'
        ? [
            ...authorTalk
              .filter((each) => each.id === match.id)
              .map(({ author, body }) => ({
                author: ownAuto ? `${author.login} (the author)` : nameOf(author.login),
                body,
              })),
            ...sentTalk
              .filter((each) => each.id === match.id)
              .map(({ author, body }) => ({ author: `${author.login} (the owner)`, body })),
            ...replyIn(match.id, id),
          ]
        : [],
    );
    const isRoundPoint = review.following.rounds.some(
      ({ reviewId }) => reviewId === point.commentId,
    );
    return {
      id,
      place,
      state: [
        known.length > 0 ? `matched to it: ${known.join(', ')}` : 'nothing matched to it yet',
        ...(unmatched.length > 0
          ? [`the owner says that it is not about ${unmatched.join(', ')}`]
          : []),
      ].join(' · '),
      earlier,
      comments: [
        {
          author: ownAuto
            ? `${viewer!} (${isRoundPoint ? 'autoreview' : 'the owner'})`
            : nameOf(viewer!),
          body: hasQuote(quote, text) ? quote : `${text} The words: "${quote}"`,
        },
        ...talk,
      ],
    };
  }
  const comments = published(thread!).filter(({ author }) => !author.bot);
  const { resolved, resolvedBy } = thread!;
  const answers = matchedAnswers(review, thread!);
  const talk = authorTalk.filter((each) => answers.includes(each.id));
  const resolvedLabel = resolvedBy
    ? ownAuto
      ? resolvedByReviewer(thread!, review)
        ? `${resolvedBy} (${review.following.concerns[thread!.id]?.closed ? 'autoreview' : 'the owner'})`
        : resolvedBy === review.author
          ? `${resolvedBy} (the author)`
          : resolvedBy
      : resolvedBy
    : '';
  return {
    id,
    place,
    state: [
      resolved ? `resolved${resolvedLabel ? ` by ${resolvedLabel}` : ''}` : 'not resolved',
      ...(answers.length > 0 ? [`answered on the pull request in ${answers.join(', ')}`] : []),
    ].join(' · '),
    earlier,
    comments: [
      ...comments.map((comment) => ({
        author: ownAuto
          ? isAutoreviewComment(comment, thread!, review)
            ? `${comment.author.login} (autoreview)`
            : isReviewerComment(comment, thread!, review)
              ? `${comment.author.login} (the owner)`
              : comment.author.login === review.author
                ? `${comment.author.login} (the author)`
                : comment.author.login
          : nameOf(comment.author.login),
        body: comment.body,
      })),
      ...talk.map(({ author, body }) => ({
        author: ownAuto ? `${author.login} (the author)` : nameOf(author.login),
        body,
      })),
    ],
  };
}
