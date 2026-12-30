import {
  RpcError,
  updateText,
  type OpenPoint,
  type ReviewConcern,
  type ReviewHostData,
  type ReviewUpdate,
} from '@sessionhub/protocol';
import { CLOCK_SKEW } from '../hosts/code-host.ts';
import { textId } from '../sessions/text-id.ts';
import type { ReviewRecord } from '../store/store.ts';
import type { Moment } from './approval.ts';
import { concernsOf, concernThreads } from './concerns.ts';
import { allConcerns, namesOf } from './followed-concerns.ts';
import type { Following, SentUpdate, UpdateDraft } from './following.ts';
import { openPoints } from './points.ts';
import { untouched } from './reminder.ts';
import { heardOf } from './review-events.ts';

/** What the agent says about one concern for an update. */
export interface UpdateEntry {
  id: string;
  /** Absent when nothing is missing any more. */
  missing?: string | undefined;
}

/** The concerns that an update can name: the ones for the author, and the ones for the owner. */
export function concernsForUpdate(review: ReviewRecord, moment: Moment) {
  const open = concernsOf(review, moment).filter(({ group }) => group !== 'settled');
  const isDecision = ({ group, held }: ReviewConcern) => group === 'needs_you' || held === true;
  return {
    author: open.filter((concern) => !isDecision(concern)),
    owner: open.filter(isDecision),
  };
}

/** It gets another value when a commit, a new base, an answer or a decision can make an update out of date. */
export function updateBasis(review: ReviewRecord, moment: Moment): string {
  const { head, base, baseRefName, ...heard } = heardOf(review);
  const { threads, comments, own, ownComments, points, marks } = heard;
  const { author, owner } = concernsForUpdate(review, moment);
  const ids = [author, owner].map((all) => all.map(({ id }) => id));
  const code = [head, base, baseRefName];
  return textId(JSON.stringify([code, threads, comments, own, ownComments, points, marks, ids]));
}

/** Where the concern `id` is on the host, for the author. */
function placeOf(review: ReviewRecord, id: string): Omit<OpenPoint, 'words'> {
  const thread = concernThreads(review).find((each) => each.id === id);
  if (thread) {
    const { path, startLine, line, comments } = thread;
    return { path, from: startLine, to: line, url: comments[0]?.url ?? null };
  }
  const { hostData } = review;
  const commentId = openPoints(review).find((point) => point.id === id)?.commentId;
  const comment = [...hostData.comments, ...hostData.sentReviews].find(
    (each) => each.id === commentId,
  );
  return { path: null, from: null, to: null, url: comment?.url ?? null };
}

/**
 * The draft of an update from the `entries` of the agent. Refuses with `invalid` when one of the
 * concerns that wait for the author has no entry, and an entry about something else.
 */
export function draftOf(
  review: ReviewRecord,
  moment: Moment,
  entries: UpdateEntry[],
): { body: string; decisions: string | null } {
  const { author, owner } = concernsForUpdate(review, moment);
  const given = new Map(entries.map((entry) => [entry.id, entry]));
  const known = new Set(concernsOf(review, moment).map(({ id }) => id));
  const unknown = [...given.keys()].filter((id) => !known.has(id));
  if (unknown.length > 0)
    throw new RpcError(`The owner has no concern ${unknown.join(', ')}.`, 'invalid');
  const left = new Set(author.flatMap(({ id }) => (given.has(id) ? [] : id)));
  if (left.size > 0)
    throw new RpcError(
      `Give an entry for each concern that waits for the author. These have none: ${namesOf(allConcerns(review).filter(({ id }) => left.has(id)))}.`,
      'invalid',
    );
  const open = author.flatMap(({ id }): OpenPoint[] => {
    const words = given.get(id)?.missing?.trim();
    return words ? [{ ...placeOf(review, id), words }] : [];
  });
  return updateText(
    open,
    owner.map(({ id }) => placeOf(review, id)),
  );
}

/** When the owner last told the author what is open, with an update or a reminder, or 0. */
function lastToldAt({ hostData, following }: ReviewRecord): number {
  const there = new Set([...hostData.comments, ...hostData.sentReviews].map(({ id }) => id));
  // Compared with times of assessments, so by this clock: the clock of the host can differ.
  return Math.max(
    0,
    ...Object.entries(following.updates).flatMap(([id, at]) => (there.has(id) ? at : [])),
    ...following.reminders.flatMap(({ reviewId, assessedAt }) =>
      reviewId !== null && there.has(reviewId) ? assessedAt : [],
    ),
  );
}

/** Whether the author acted on some concerns since the last update, and did nothing about others. */
function isWorthIt(review: ReviewRecord, moment: Moment): boolean {
  const concerns = concernsOf(review, moment);
  const since = lastToldAt(review);
  // The agent can ask the owner about a concern before the author does anything.
  const isHandled = ({ id, group, held, fix, assessedAt = 0 }: ReviewConcern) => {
    // Each push makes the agent assess again, also what the author handled long ago.
    const at = Math.min(assessedAt, review.following.concerns[id]?.progressAt ?? assessedAt);
    return (group !== 'waiting' || (held && fix)) && at > since;
  };
  return concerns.some(isHandled) && untouched(review, moment).length > 0;
}

/** The update as the apps show it. */
export function publicUpdate(review: ReviewRecord, moment: Moment): ReviewUpdate {
  const { hostData, following } = review;
  const { updates } = following;
  const there = new Set(hostData.comments.map(({ id }) => id));
  const shown = currentDraft(following, moment);
  return {
    draft: shown && {
      state: shown.state,
      at: shown.at,
      body: shown.body,
      decisions: shown.decisions,
      outdated: shown.state === 'ready' && shown.basis !== updateBasis(review, moment),
    },
    suggested: isWorthIt(review, moment),
    sent: Object.keys(updates).filter((id) => there.has(id)),
  };
}

/** `draft` after the agent stopped to work on it: the text from before the request, or null. */
export const unanswered = (draft: Following['update']): Following['update'] =>
  draft?.state !== 'asked'
    ? draft
    : draft.body || draft.decisions
      ? { ...draft, state: 'ready' }
      : null;

/** The draft as the owner has it: a request ends when the agent does not run. */
export const currentDraft = ({ update }: Following, { agentRuns }: Moment) =>
  agentRuns ? update : unanswered(update);

/** The `at` of the draft that the text of `draft` comes from. */
export const textAtOf = ({ at, textAt = at }: UpdateDraft): number => textAt;

const plain = (text: string) => text.replace(/\r\n?/g, '\n').trim();

/** `following` with `sent` on its way. The same text can be on its way from an earlier try. */
export function withSent(following: Following, sent: SentUpdate): Following {
  const { sentUpdates } = following;
  const { since, at, known } = sentUpdates.find(({ body }) => body === sent.body) ?? sent;
  const others = sentUpdates.filter(({ body }) => body !== sent.body);
  return { ...following, sentUpdates: [...others, { ...sent, since, at, known }] };
}

/** `following` after a try sent the update `text` at `at`. */
export const withTry = (following: Following, text: string, at: number): Following => ({
  ...following,
  sentUpdates: following.sentUpdates.map((sent) => (sent.body === text ? { ...sent, at } : sent)),
});

/** `following` with the updates that the host took, when its answer to sessionhub got lost. */
export const withFoundUpdates = (
  following: Following,
  { viewer, comments }: Pick<ReviewHostData, 'viewer' | 'comments'>,
): Following =>
  following.sentUpdates.reduce((now, sent) => {
    const found = comments.find(
      ({ id, author, body, createdAt }) =>
        author.login === viewer &&
        createdAt >= sent.since - CLOCK_SKEW &&
        !sent.known.includes(id) &&
        !(id in now.updates) &&
        plain(body) === plain(sent.body),
    );
    return found ? withUpdate(now, sent, found.id) : now;
  }, following);

/** `following` after `sent` went out as the comment `id`. A draft with another text stays. */
export function withUpdate(following: Following, sent: SentUpdate, id: string): Following {
  const { update, updates, sentUpdates } = following;
  const isOut = update !== null && textAtOf(update) === sent.draft;
  const isAsked = update?.state === 'asked';
  return {
    ...following,
    update: !isOut ? update : isAsked ? { ...update, body: '', decisions: null } : null,
    sentUpdates: sentUpdates.filter(({ body }) => body !== sent.body),
    updates: { ...updates, [id]: sent.at },
  };
}
