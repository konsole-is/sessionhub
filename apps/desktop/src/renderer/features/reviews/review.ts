import type {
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

/** What the owner can discuss with the agent before it goes out. */
export type Discussed = Extract<ThreadAbout, { kind: 'comment' | 'overall' }>;

/** The private discussion about `about`, once the owner started it. */
export const discussionOf = (view: ReviewView, about: Discussed): Thread | undefined =>
  view.threads.find(
    ({ about: other }) =>
      other?.kind === about.kind &&
      (about.kind === 'overall' || (other.kind === 'comment' && other.id === about.id)),
  );

/** The private threads on lines and files, without the discussions about a comment. */
export const codeThreads = (view: ReviewView) => view.threads.filter((thread) => !thread.about);

/** The comments of the review in progress, in the order of the files in Changes and their lines. */
export function commentsInOrder(view: ReviewView): ReviewComment[] {
  const paths = [
    ...view.workspace.changes.flatMap((change) => change.files.map((file) => file.path)),
    ...view.workspace.diff.map((diff) => diff.path),
  ];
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
