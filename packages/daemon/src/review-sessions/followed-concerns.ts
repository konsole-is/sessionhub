import type { FollowedConcern, HostReviewThread } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { concernThreads } from './concerns.ts';
import {
  matchedAnswers,
  published,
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
    state: stateOfThread(thread, review.hostData.viewer!),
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
  /** The reply of an agent that ran the review about the point `id`, in the review `reviewId`. */
  const replyIn = (reviewId: string, id: string) =>
    review.following.rounds
      .filter((round) => round.reviewId === reviewId)
      .flatMap(({ replies = [] }) => replies.filter((reply) => reply.id === id))
      .map(({ body }) => ({ author: { login: viewer! }, body }));
  const nameOf = (login: string) => (login === viewer ? `${login} (the owner)` : login);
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
            ...[...onPullRequest, ...reviews].filter((each) => each.id === match.id),
            ...replyIn(match.id, id),
          ]
        : [],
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
          author: nameOf(viewer!),
          body: hasQuote(quote, text) ? quote : `${text} The words: "${quote}"`,
        },
        ...talk.map(({ author, body }) => ({ author: nameOf(author.login), body })),
      ],
    };
  }
  const comments = published(thread!).filter(({ author }) => !author.bot);
  const { resolved, resolvedBy } = thread!;
  const answers = matchedAnswers(review, thread!);
  const talk = [...onPullRequest, ...reviews].filter((each) => answers.includes(each.id));
  return {
    id,
    place,
    state: [
      resolved ? `resolved${resolvedBy ? ` by ${resolvedBy}` : ''}` : 'not resolved',
      ...(answers.length > 0 ? [`answered on the pull request in ${answers.join(', ')}`] : []),
    ].join(' · '),
    earlier,
    comments: [...comments, ...talk].map(({ author, body }) => ({
      author: nameOf(author.login),
      body,
    })),
  };
}
