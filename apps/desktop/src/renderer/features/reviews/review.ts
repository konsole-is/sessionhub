import type { ReviewComment, ReviewOverall, ReviewView } from '@sessionhub/protocol';

/** The suggestions of the agent that the owner can still accept. */
export const toDecide = (view: ReviewView) =>
  view.comments.filter((comment) => comment.state === 'proposed' && !comment.outdated);

/** The comments that the next Submit sends. */
export const sendable = (view: ReviewView) =>
  view.comments.filter((comment) => comment.state === 'draft' && !comment.outdated);

/** The overall comment that the next Submit sends: the one of the owner, else the proposed one. */
export function overallOf(view: ReviewView): ReviewOverall | null {
  if (view.overall) return view.overall;
  const proposed = view.proposedReview;
  if (!proposed) return null;
  const { body, event, at, head } = proposed;
  return { body, event, by: 'agent', at, head };
}

/** The comments of the review in progress, in the order of the files in Changes and their lines. */
export function commentsInOrder(view: ReviewView): ReviewComment[] {
  const paths = [
    ...view.workspace.changes.flatMap((change) => change.files.map((file) => file.path)),
    ...view.workspace.diff.map((diff) => diff.path),
  ];
  const place = (comment: ReviewComment) => {
    const index = paths.indexOf(comment.path);
    return index < 0 ? paths.length : index;
  };
  return view.comments
    .filter((comment) => comment.state !== 'submitted')
    .sort(
      (a, b) =>
        place(a) - place(b) ||
        a.path.localeCompare(b.path) ||
        (a.toLine ?? 0) - (b.toLine ?? 0) ||
        a.id - b.id,
    );
}
