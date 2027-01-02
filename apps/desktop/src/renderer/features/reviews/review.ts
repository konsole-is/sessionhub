import {
  autoreviewLabel,
  sessionPathKey,
  type ConcernGroup,
  type HostComment,
  type HostReview,
  type HostReviewThread,
  type HostUser,
  type ProposedReview,
  type ReviewAdvice,
  type ReviewConcern,
  type ReviewComment,
  type ReviewOverall,
  type ReviewPoint,
  type ReviewView,
  type Thread,
  type ThreadAbout,
} from '@sessionhub/protocol';
import { plural } from '../../components/format.ts';

export const genericApprovalHint = 'The pull request can merge.';

export function submissionWaitHint(view: ReviewView) {
  if (view.verifyingTarget)
    return 'While Sessionhub verifies the pull request target, you can only send replies to existing threads.';
  if (!view.pullRequest.isOwn && view.host?.discussionPending)
    return 'Wait for the latest discussion from GitHub before approving.';
  return null;
}

/** A changed file opens on its own. A test outside the diff opens under the file it tests. */
export function reviewFile(view: ReviewView, path: string) {
  const { root, changes } = view.workspace;
  const target = sessionPathKey(root, path);
  const files = changes.flatMap((change) => change.files);
  const file = files.find((item) => sessionPathKey(root, item.path) === target);
  if (file) return { path: file.path, testPath: null };
  for (const owner of files) {
    const test = owner.tests.find((item) => sessionPathKey(root, item.testPath) === target);
    if (test) return { path: owner.path, testPath: test.testPath };
  }
  return null;
}

/** The comments that the next Submit sends. */
export const sendable = (view: ReviewView) =>
  view.comments.filter((comment) => comment.state === 'draft' && !comment.outdated);

/** The overall comment that the next Submit sends, or null when there is none to send. */
export function overallOf(view: ReviewView): ReviewOverall | null {
  if (view.overall !== undefined)
    return view.overall?.body && !view.overall.proposed ? view.overall : null;
  // An older daemon cannot take a decision on the proposed text, and it always goes out.
  const proposed = view.proposedReview;
  if (!proposed) return null;
  return { ...proposed, by: 'agent' };
}

/** The overall comment that the agent suggests, while the review has none. */
export function suggestedOverall(view: ReviewView): ReviewOverall | ProposedReview | null {
  if (overallOf(view)) return null;
  return view.overall?.proposed ? view.overall : (view.proposedReview ?? null);
}

/** A part of the review in progress: the overall comment, or the comment with that id. */
export type DraftEntry = 'overall' | number;

/** The suggestions of the agent without a decision, in the order of the review. */
export const undecided = (view: ReviewView): DraftEntry[] => [
  ...(suggestedOverall(view) ? ['overall' as const] : []),
  ...commentsInOrder(view)
    .filter((comment) => comment.state === 'proposed' && !comment.outdated)
    .map(({ id }) => id),
];

/** How many suggestions wait for the owner: none once nobody can send a review any more. */
export const waitingSuggestions = (view: ReviewView) =>
  isEnded(view) ? 0 : undecided(view).length;

/** The next suggestion to decide after `current`, from the top again after the last one. */
export function nextToDecide(view: ReviewView, current: DraftEntry | null): DraftEntry | undefined {
  const order: DraftEntry[] = ['overall', ...commentsInOrder(view).map(({ id }) => id)];
  const from = current === null ? 0 : order.indexOf(current) + 1;
  const waiting = new Set(undecided(view));
  return [...order.slice(from), ...order.slice(0, from)].find((entry) => waiting.has(entry));
}

/** The suggestions that a Submit takes out of the review: also the outdated ones. */
export const droppedCount = (view: ReviewView) =>
  (view.overall?.proposed ? 1 : 0) +
  // An older daemon sends the proposed text.
  (view.overall !== undefined && view.proposedReview ? 1 : 0) +
  view.comments.filter(({ state }) => state === 'proposed').length;

/** True while the review has a text that did not go out. */
export const isUnsent = (view: ReviewView) =>
  !!overallOf(view) ||
  !!suggestedOverall(view) ||
  view.comments.some(({ state }) => state === 'draft' || state === 'proposed');

export const reviewTargetKey = (view: ReviewView) =>
  [view.head, view.base, view.pullRequest.baseRefName].join(':');

/** True when `text` was written about the diff that `view` shows. */
export const isCurrent = (
  view: ReviewView,
  text: Pick<ReviewOverall, 'head' | 'base' | 'baseRefName'>,
) =>
  text.head === view.head &&
  text.base === view.base &&
  (text.baseRefName === undefined || text.baseRefName === view.pullRequest.baseRefName);

/**
 * The review until the next read. A null `reviewId` means only replies went out.
 * A text or rejection that arrived since `sent` stays.
 */
export function afterSubmit(
  now: ReviewView,
  sent: ReviewView,
  reviewId: string | null,
): ReviewView {
  const dropped = sent.comments.filter(
    ({ state }) => state === 'rejected' || (state === 'proposed' && sent.discards),
  );
  const gone = new Set([...sendable(sent), ...dropped].map((comment) => comment.id));
  return {
    ...now,
    reviewedHead: reviewId === null ? now.reviewedHead : sent.head,
    ...(now.proposedReview?.at === sent.proposedReview?.at ? { proposedReview: null } : {}),
    ...(now.overall && now.overall.at === sent.overall?.at ? { overall: null } : {}),
    comments: now.comments.filter((comment) => !gone.has(comment.id)),
  };
}

export const isAbout = ({ about: other }: Pick<Thread, 'about'>, about: ThreadAbout): boolean =>
  other?.kind === about.kind &&
  ('id' in other ? other.id : null) === ('id' in about ? about.id : null);

/** The private discussion about `about`, once the owner started it. */
export const discussionOf = (view: ReviewView, about: ThreadAbout): Thread | undefined =>
  view.threads.find((thread) => isAbout(thread, about));

/** The private threads on lines and files, without the discussions about a comment. */
export const codeThreads = (view: ReviewView) => view.threads.filter((thread) => !thread.about);

/** The files of the pull request in the order of Changes. */
const pathsInOrder = (view: ReviewView) => [
  ...view.workspace.changes.flatMap((change) => change.files.map((file) => file.path)),
  ...view.workspace.diff.map((diff) => diff.path),
];

/** `items` in the order of the files in Changes and the lines of their threads. */
function inFileOrder<T extends { thread: HostReviewThread }>(view: ReviewView, items: T[]): T[] {
  const paths = pathsInOrder(view);
  const at = ({ thread }: T) => {
    const file = paths.indexOf(thread.path);
    const line = thread.line ?? thread.originalLine ?? 0;
    return { file: file < 0 ? paths.length : file, path: thread.path, line };
  };
  return items
    .map((item) => ({ item, at: at(item) }))
    .sort(
      ({ at: a }, { at: b }) => a.file - b.file || a.path.localeCompare(b.path) || a.line - b.line,
    )
    .map(({ item }) => item);
}

/** The groups of the concerns, in the order of the list. */
export const groups: ConcernGroup[] = ['needs_you', 'waiting', 'settled'];

export const isEnded = ({ pullRequest: { state } }: ReviewView) =>
  state === 'merged' || state === 'closed';

export const groupName = (view: ReviewView, group: ConcernGroup) =>
  ({
    needs_you: 'Needs you',
    waiting: isEnded(view) ? 'Not settled' : `Waiting for ${view.pullRequest.author}`,
    settled: 'Settled',
  })[group];

/** The concerns of the owner with their threads, in the order of the files and their lines. */
export function concernThreads(
  view: ReviewView,
): Array<{ concern: ReviewConcern; thread: HostReviewThread }> {
  const threads = new Map(view.hostThreads.map((thread) => [thread.id, thread]));
  return inFileOrder(
    view,
    (view.concerns ?? []).flatMap((concern) => {
      const thread = threads.get(concern.id);
      return thread ? [{ concern, thread }] : [];
    }),
  );
}

/** A concern with its thread, or with the point of a comment. */
export type ConcernItem =
  | { concern: ReviewConcern; thread: HostReviewThread; point?: undefined }
  | { concern: ReviewConcern; point: ReviewPoint; thread?: undefined };

/** The concerns from comments on the whole pull request, in the order of the comments. */
export function concernPoints(view: ReviewView) {
  const points = new Map(view.points?.map((point) => [point.id, point]));
  return (view.concerns ?? []).flatMap((concern) => {
    const point = points.get(concern.id);
    return point ? [{ concern, point }] : [];
  });
}

/** Every concern: first the ones about the whole pull request, then `concernThreads`. */
export const concernItems = (view: ReviewView): ConcernItem[] => [
  ...concernPoints(view),
  ...concernThreads(view),
];

/** Whether `id` is a review that the owner sent. */
export const isReviewId = (view: ReviewView, id: string) =>
  view.host?.sentReviews.some((review) => review.id === id) ?? false;

/** The comment or the review `id` on the whole pull request. */
export function commentOf(
  view: ReviewView,
  id: string,
): { author: HostUser; body: string; at: number } | undefined {
  const { comments = [], reviews = [], sentReviews = [] } = view.host ?? {};
  const comment = comments.find((each) => each.id === id);
  if (comment) return { ...comment, at: comment.createdAt };
  const review = [...reviews, ...sentReviews].find((each) => each.id === id);
  return review && { ...review, at: review.submittedAt };
}

/** What the owner must do about the pull request, as the title of the advice. */
export const adviceName: Record<ReviewAdvice['outcome'], string> = {
  approve: 'Ready to approve',
  review_again: 'Review again',
  ask_owner: 'Your decision',
  finish_review: 'Finish your review',
};

/** The title of `outcome`, without promising an approval on the owner's own pull request. */
export const adviceTitle = (outcome: ReviewAdvice['outcome'], isOwn = false): string =>
  outcome === 'approve' && isOwn ? 'Review finished' : adviceName[outcome];

/** What the agent called `agent` does in a review that it runs, for the choice to let it. */
export const autoreviewHint = (agent: string, isOwn = false) =>
  isOwn
    ? `${agent} comments, follows the fixes and notifies you when nothing is left. Each comment is marked ${autoreviewLabel(agent)}.`
    : `${agent} comments, follows the fixes and approves. Each comment is marked ${autoreviewLabel(agent)}.`;

/** Such as "line 5" or "lines 5-7". */
export const linesText = (from: number, to: number) =>
  from === to ? `line ${to}` : `lines ${from}-${to}`;

/** The lines of a thread now, else the ones that it was written on, such as "lines 5-7". */
export function linesOfThread(thread: HostReviewThread): string {
  const now = thread.line !== null;
  const line = now ? thread.line : (thread.originalLine ?? null);
  if (line === null) return '';
  const from = (now ? thread.startLine : thread.originalStartLine) ?? line;
  return linesText(from, line);
}

/** What a concern waits on besides its author, in a few words, or null. */
export function waitOf(
  view: ReviewView,
  concern: ReviewConcern | undefined,
  agent: string,
): string | null {
  if (concern?.checking) return `${agent} is checking`;
  return concern?.held ? `you decide once ${view.pullRequest.author} is done` : null;
}

/** What happened last in a thread, in a few words, and what else it waits on, as `waitOf`. */
export function noteOf(view: ReviewView, thread: HostReviewThread, wait: string | null): string {
  const last = lastEvent(view, thread);
  return wait ? `${last} · ${wait}` : last;
}

/** What happened last about a point, in a few words, and what else it waits on, as `waitOf`. */
export function noteOfPoint(view: ReviewView, point: ReviewPoint, wait: string | null): string {
  const match = point.since.at(-1);
  const comment = match?.kind === 'comment' ? commentOf(view, match.id) : undefined;
  const login = comment?.author.login;
  const last =
    match?.kind === 'commit'
      ? `commit ${match.oid.slice(0, 7)}`
      : login
        ? `${login === view.host?.viewer ? 'you' : login} commented`
        : 'no answer yet';
  return wait ? `${last} · ${wait}` : last;
}

function lastEvent(view: ReviewView, thread: HostReviewThread): string {
  const viewer = view.host?.viewer;
  const name = (login: string) => (login === viewer ? 'you' : login);
  if (thread.resolved)
    return thread.resolvedBy ? `resolved by ${name(thread.resolvedBy)}` : 'resolved';
  const comments = thread.comments.filter(({ pending }) => !pending);
  const last = comments.at(-1);
  if (comments.length < 2 || !last) return 'no reply yet';
  return `${name(last.author.login)} replied`;
}

export type OtherItem =
  | { kind: 'comment'; comment: HostComment }
  | { kind: 'review'; review: HostReview }
  | { kind: 'thread'; thread: HostReviewThread };

export const otherItemId = (item: OtherItem) =>
  item.kind === 'thread'
    ? item.thread.id
    : item.kind === 'comment'
      ? item.comment.id
      : item.review.id;

/** Everything on the pull request outside the sent reviews and the concerns of the owner, oldest first. */
export function otherItems(view: ReviewView): OtherItem[] {
  const { comments = [], reviews = [] } = view.host ?? {};
  const concerns = new Set(view.concerns?.map((concern) => concern.id));
  const items: Array<{ at: number; item: OtherItem }> = [
    ...comments.map((comment) => ({
      at: comment.createdAt,
      item: { kind: 'comment', comment } as const,
    })),
    ...reviews.map((review) => ({
      at: review.submittedAt,
      item: { kind: 'review', review } as const,
    })),
    ...view.hostThreads
      .filter((thread) => !concerns.has(thread.id))
      .map((thread) => ({
        at: thread.comments[0]?.createdAt ?? 0,
        item: { kind: 'thread', thread } as const,
      })),
  ];
  return items.sort((a, b) => a.at - b.at).map(({ item }) => item);
}

/** The comments of the review in progress, in the order of the files in Changes and their lines. */
export function commentsInOrder(view: ReviewView): ReviewComment[] {
  const paths = pathsInOrder(view);
  const threads = new Map(view.hostThreads.map((thread) => [thread.id, thread]));
  const place = (comment: ReviewComment) => {
    // A push moves a thread, but not the lines that its draft reply was written at.
    const thread = comment.replyTo === null ? undefined : threads.get(comment.replyTo);
    const { path } = thread ?? comment;
    const index = paths.indexOf(path);
    const line = (thread ? thread.line : comment.toLine) ?? 0;
    return { file: index < 0 ? paths.length : index, path, line, id: comment.id };
  };
  return view.comments
    .filter((comment) => comment.state !== 'submitted')
    .map((comment) => ({ comment, at: place(comment) }))
    .sort(
      ({ at: a }, { at: b }) =>
        a.file - b.file || a.path.localeCompare(b.path) || a.line - b.line || a.id - b.id,
    )
    .map(({ comment }) => comment);
}

/** The comments in `ids` that are new to the owner. */
const onlyNew = (view: ReviewView, ids: string[]) => {
  const isNew = new Set(view.newComments);
  return ids.filter((id) => isNew.has(id));
};

/** The new comments in `thread`. */
export const newInThread = (view: ReviewView, thread: HostReviewThread) =>
  onlyNew(
    view,
    thread.comments.map(({ id }) => id),
  );

/** The new comments that belong to `point`. */
const newInPoint = (view: ReviewView, { since }: ReviewPoint) =>
  onlyNew(
    view,
    since.flatMap((match) => (match.kind === 'comment' ? match.id : [])),
  );

/** The new comments that a concern shows. */
export const newInConcern = (view: ReviewView, { thread, point }: ConcernItem) =>
  thread ? newInThread(view, thread) : newInPoint(view, point);

/** The new comments in `item`. */
export const newInItem = (view: ReviewView, item: OtherItem) =>
  item.kind === 'thread' ? newInThread(view, item.thread) : onlyNew(view, [otherItemId(item)]);

/** The new comments that belong to no concern of the owner. */
export const newFromOthers = (view: ReviewView) =>
  otherItems(view).flatMap((item) => newInItem(view, item));

interface Waiting {
  concerns?: number;
  suggestions?: number;
  comments?: number;
}

/** The number of things that wait for the owner, and a text that says what they are. */
export function countOf({ concerns = 0, suggestions = 0, comments = 0 }: Waiting): {
  count: number;
  label: string;
} {
  return {
    count: concerns + suggestions + comments,
    label: [
      ...(concerns > 0
        ? [`${plural(concerns, 'concern')} ${concerns === 1 ? 'needs' : 'need'} you`]
        : []),
      ...(suggestions > 0 ? [`${plural(suggestions, 'suggestion')} to decide`] : []),
      ...(comments > 0 ? [plural(comments, 'new comment')] : []),
    ].join(', '),
  };
}

const needsYou = ({ concern }: ConcernItem) => concern.group === 'needs_you';

/** The new comments in the concerns that do not need the owner, each one time. */
const newInOtherConcerns = (view: ReviewView) => [
  ...new Set(
    concernItems(view)
      .filter((item) => !needsYou(item))
      .flatMap((item) => newInConcern(view, item)),
  ),
];

/** The concerns that need the owner, and the new comments in the other ones. */
export const waitingInConcerns = (view: ReviewView) => ({
  concerns: concernItems(view).filter(needsYou).length,
  comments: newInOtherConcerns(view).length,
});

/** What waits for the owner in the Reviews tab. */
export function waitingIn(view: ReviewView) {
  return countOf({
    concerns: waitingInConcerns(view).concerns,
    suggestions: waitingSuggestions(view),
    // A comment about a point is also in the list of everyone else.
    comments: new Set([...newInOtherConcerns(view), ...newFromOthers(view)]).size,
  });
}
