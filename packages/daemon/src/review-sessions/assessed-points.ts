import { randomUUID } from 'node:crypto';
import { RpcError, type PointMatch } from '@sessionhub/protocol';
import { commitsBetween } from '../git/git.ts';
import type { ReviewRecord } from '../store/store.ts';
import { isChangedSince } from './concerns.ts';
import {
  authorComments,
  commentTimes,
  keyedComment,
  type ConcernAssessment,
  type Heard,
  type Point,
} from './following.ts';
import { hasQuote, isOnlyIn, ownerComments, unreadComments } from './points.ts';

/** What the agent found about one concern. */
export interface FindingInput {
  decision: ConcernAssessment['decision'];
  note?: string | undefined;
  author_asks: boolean;
  fix?:
    | {
        commit?: string | undefined;
        path?: string | undefined;
        from_line?: number | undefined;
        line?: number | undefined;
      }
    | undefined;
  suggested_reply?: string | undefined;
  answers: string[];
  commits: string[];
}

/** What the agent found in one comment of the owner. */
export interface ReadComment {
  id: string;
  points: Array<FindingInput & { text: string; quote: string }>;
}

/**
 * The points and the read comments after the agent went through the comments `input` of the
 * owner, and what it found about each point. `heard` is what the last message said. Refuses
 * with `invalid` a comment or a quote that does not exist, and an answer without a comment
 * that the agent did not read.
 */
export function readComments(review: ReviewRecord, input: ReadComment[], heard: Heard) {
  const { following } = review;
  const told = heard.ownComments ?? [];
  const comments = new Map(ownerComments(review).map((each) => [each.id, each]));
  const unread = new Map(unreadComments(review).map((each) => [each.id, each]));
  const given = new Set(input.map(({ id }) => id));
  const unknown = input.filter(({ id }) => !comments.has(id));
  if (unknown.length > 0)
    throw new RpcError(
      `The owner has no comment ${unknown.map(({ id }) => id).join(', ')} on the whole pull request.`,
      'invalid',
    );
  const left = [...unread.values()].filter(({ id, key }) => told.includes(key) && !given.has(id));
  if (left.length > 0)
    throw new RpcError(
      `Go through each comment of the owner. These are not in comments: ${left.map(({ id }) => id).join(', ')}. Give a comment that asks for nothing with an empty list of points.`,
      'invalid',
    );
  let points = following.points;
  const read = { ...following.read };
  const listed = new Map<string, FindingInput>();
  for (const { id: commentId, points: found } of input) {
    const { body, key } = comments.get(commentId)!;
    for (const { text, quote, decision, note } of found) {
      if (!hasQuote(body, quote))
        throw new RpcError(
          `The comment ${commentId} does not have the quote ${JSON.stringify(quote)}. Copy the words of the owner exactly.`,
          'invalid',
        );
      if (decision !== 'waiting' && !note)
        throw new RpcError(`Give a note for the point ${JSON.stringify(text)}.`, 'invalid');
    }
    const earlier = points.filter((point) => point.commentId === commentId);
    const byAgent = earlier.filter(({ by }) => by === 'agent');
    const free = new Set(byAgent);
    const current = found.flatMap(({ text, quote, ...finding }) => {
      const matching = [...free].filter(
        (point) => hasQuote(point.quote, quote) && hasQuote(quote, point.quote),
      );
      const same = matching.find((point) => point.text === text) ?? matching[0];
      if (same) free.delete(same);
      // The agent can quote fewer words of what the owner removed.
      else if (byAgent.some((point) => point.removed && isOnlyIn(body, point.quote, quote)))
        return [];
      const point: Point = same
        ? { ...same, text }
        : {
            id: `point-${randomUUID().slice(0, 8)}`,
            commentId,
            text,
            quote,
            by: 'agent',
            since: [],
            unmatched: [],
            changedAt: null,
          };
      if (!point.removed) listed.set(point.id, finding);
      return point;
    });
    const isNamed = new Set(current.map(({ id }) => id));
    // An edit can drop a point. The answer about a comment that the agent knows only adds to it.
    const kept = earlier.filter(
      (point) =>
        !isNamed.has(point.id) &&
        (point.by === 'you' ||
          point.removed ||
          !unread.has(commentId) ||
          isChangedSince(heard, review, { id: point.id, point })),
    );
    points = [...points.filter((point) => point.commentId !== commentId), ...kept, ...current];
    // An edit after the message is still unread.
    const toldKey = told.find((each) => keyedComment(each) === commentId);
    read[commentId] = unread.has(commentId) && toldKey !== undefined ? toldKey : key;
  }
  return { points, listed, read };
}

/** Adds `matches` to `since`, oldest first and each one time. */
export function withMatches(
  since: PointMatch[],
  matches: PointMatch[],
  review: ReviewRecord,
): PointMatch[] {
  const times = commentTimes(review);
  const timeOf = (match: PointMatch) =>
    match.kind === 'commit' ? match.at : (times.get(match.id) ?? 0);
  const byId = new Map(
    [...since, ...matches].map((match) => [match.kind === 'commit' ? match.oid : match.id, match]),
  );
  return [...byId.values()].sort((a, b) => timeOf(a) - timeOf(b));
}

/**
 * Refuses with `invalid` an answer that is not a comment of the author on the pull request. The
 * author can delete one that the agent `heard` of.
 */
export function checkAnswers(
  review: ReviewRecord,
  heard: Heard,
  decisions: Iterable<FindingInput>,
): void {
  const byAuthor = new Set([
    ...authorComments(review).map(({ id }) => id),
    ...heard.comments.map(keyedComment),
  ]);
  const wrong = [...decisions].flatMap(({ answers }) => answers).find((id) => !byAuthor.has(id));
  if (wrong !== undefined)
    throw new RpcError(
      `${wrong} is no comment of the author on the whole pull request.`,
      'invalid',
    );
}

/** The first line of the commit that the fix of each of `decisions` names, by its id. */
export async function fixSubjects(
  { mainCheckout, base, head }: ReviewRecord,
  decisions: ReadonlyMap<string, FindingInput>,
): Promise<Map<string, string>> {
  const named = [...decisions].flatMap(([id, { fix }]) =>
    fix?.commit ? [[id, fix.commit.toLowerCase()] as const] : [],
  );
  if (named.length === 0) return new Map();
  const commits = await commitsBetween(mainCheckout, base, head).catch(() => []);
  return new Map(
    named.flatMap(([id, hash]) => {
      const commit = commits.find(({ oid }) => oid.startsWith(hash));
      return commit ? [[id, commit.subject] as const] : [];
    }),
  );
}

/**
 * What belongs to each of `points` after the `decisions` of the agent, by the id of the point.
 * Refuses with `invalid` a commit that the pull request does not have.
 */
export async function matchesOf(
  review: ReviewRecord,
  points: Point[],
  decisions: ReadonlyMap<string, FindingInput>,
): Promise<Map<string, PointMatch[]>> {
  const { mainCheckout, base, head } = review;
  const found = points.map((point) => ({ point, ...decisions.get(point.id)! }));
  const named = found.some((each) => each.commits.length > 0)
    ? await commitsBetween(mainCheckout, base, head)
    : [];
  const commitOf = (hash: string): PointMatch => {
    const commit = /^[0-9a-f]{7,64}$/i.test(hash)
      ? named.find(({ oid }) => oid.startsWith(hash.toLowerCase()))
      : undefined;
    if (!commit) throw new RpcError(`The pull request has no commit ${hash}.`, 'invalid');
    return { kind: 'commit', ...commit };
  };
  return new Map(
    found.map(({ point, answers, commits }) => {
      const comments = answers
        .filter((id) => !point.unmatched.includes(id))
        .map((id): PointMatch => ({ kind: 'comment', id }));
      return [
        point.id,
        withMatches(point.since, [...comments, ...commits.map(commitOf)], review),
      ] as const;
    }),
  );
}
