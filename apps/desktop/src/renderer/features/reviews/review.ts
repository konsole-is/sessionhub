import type {
  HostComment,
  HostReview,
  HostReviewThread,
  ReviewEntry,
  ReviewComment,
  ReviewOverall,
  ReviewView,
  Thread,
  ThreadAbout,
} from '@sessionhub/protocol';

/** The suggestions of the agent that the owner can still accept. */
export const toDecide = (view: ReviewView) =>
  view.comments.filter((comment) => comment.state === 'proposed' && !comment.outdated);

/** The comments that the next Submit sends. */
export const sendable = (view: ReviewView) =>
  view.comments.filter((comment) => comment.state === 'draft' && !comment.outdated);

/**
 * The overall comment that the next Submit sends: the one of the owner, else the proposed one.
 * Null when there is none to send, also when the owner removed the text while a
 * `proposedReview` waited.
 */
export function overallOf(view: ReviewView): ReviewOverall | null {
  if (view.overall) return view.overall.body ? view.overall : null;
  const proposed = view.proposedReview;
  if (!proposed) return null;
  const { body, event, at, head, base } = proposed;
  return { body, event, by: 'agent', at, head, base };
}

/** True when `text` was written about the diff that `view` shows. */
export const isCurrent = (view: ReviewView, text: Pick<ReviewOverall, 'head' | 'base'>) =>
  text.head === view.head && text.base === view.base;

/**
 * The review `now` after a Submit sent `sent`, until the next read of it. A text or a
 * rejection that arrived since `sent` stays.
 */
export function afterSubmit(now: ReviewView, sent: ReviewView): ReviewView {
  const rejected = sent.comments.filter((comment) => comment.state === 'rejected');
  const gone = new Set([...sendable(sent), ...rejected].map((comment) => comment.id));
  return {
    ...now,
    reviewedHead: sent.head,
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

/** The threads that the sent review `id` started, in the order of the files and their lines. */
export function sentThreads(view: ReviewView, id: string): HostReviewThread[] {
  const paths = pathsInOrder(view);
  const at = (thread: HostReviewThread) => {
    const file = paths.indexOf(thread.path);
    const line = thread.originalLine ?? thread.line ?? 0;
    return { file: file < 0 ? paths.length : file, path: thread.path, line };
  };
  return view.hostThreads
    .filter((thread) => thread.reviewId === id)
    .map((thread) => ({ thread, at: at(thread) }))
    .sort(
      ({ at: a }, { at: b }) => a.file - b.file || a.path.localeCompare(b.path) || a.line - b.line,
    )
    .map(({ thread }) => thread);
}

/** What came of a line comment that the owner sent. */
export function stateOf(thread: HostReviewThread): 'resolved' | 'answered' | 'open' {
  if (thread.resolved) return 'resolved';
  const [first, ...answers] = thread.comments;
  return answers.some(({ author }) => author.login !== first?.author.login) ? 'answered' : 'open';
}

export type OtherItem =
  | { kind: 'comment'; comment: HostComment }
  | { kind: 'review'; review: HostReview }
  | { kind: 'thread'; thread: HostReviewThread };

/** Everything on the pull request outside the sent reviews of the owner, oldest first. */
export function otherItems(view: ReviewView): OtherItem[] {
  const { comments = [], reviews = [], sentReviews = [] } = view.host ?? {};
  const own = new Set(sentReviews.map((review) => review.id));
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
      .filter((thread) => !thread.reviewId || !own.has(thread.reviewId))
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

/** The same string for each value that names one entry. */
export const entryKey = (entry: ReviewEntry) =>
  entry.kind === 'sent' ? `sent ${entry.id}` : entry.kind;

/** The new comments that the entry `entry` of Reviews shows. */
export function newIn(view: ReviewView, entry: ReviewEntry): string[] {
  const isNew = new Set(view.newComments);
  if (isNew.size === 0 || entry.kind === 'yours') return [];
  const ids =
    entry.kind === 'sent'
      ? sentThreads(view, entry.id).flatMap((thread) => thread.comments.map(({ id }) => id))
      : otherItems(view).flatMap((item) =>
          item.kind === 'thread'
            ? item.thread.comments.map(({ id }) => id)
            : [item.kind === 'comment' ? item.comment.id : item.review.id],
        );
  return ids.filter((id) => isNew.has(id));
}
