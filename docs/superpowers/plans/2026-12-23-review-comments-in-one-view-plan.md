# Review comments in one view: implementation plan

**Goal:** the Reviews tab, private discussions of comments, direct replies and notifications of the approved design.

**Spec:** docs/superpowers/specs/2026-12-23-review-comments-in-one-view-design.md. The spec decides behavior and wording. This plan decides names, storage and order.

**Shape:** five pull requests to `main`, one after the other. Each one opens when the one before it is merged, so no stack is necessary. Each one leaves the app usable.

## Conventions

- Types go in `packages/protocol/src/model.ts`, methods in `methods.ts`. New fields of `ReviewView` are required, as the app and the daemon of one release go together. Fields of stored host data are optional ("Missing in older stored data").
- Every change of a review runs in `ReviewSessionService.inTurn` and ends with `notifier.changed('reviews', sessionId)`.
- Migrations append to `store/db.ts`. The downgrade tests get the new columns.
- Words: "suggestion" for a proposal in text that the owner reads, `proposed` in code. "Discussion" for a private thread about a comment. "Overall comment" for the review text.
- Colors: `--accent` for the owner's review, `--private` (`#c7a6ff`) for private conversations, `--attention` for suggestions.
- New renderer files go in `apps/desktop/src/renderer/features/reviews/`, one component family per file, with stories next to them.
- Tests are black-box: the daemon through its services and a fake host, the renderer through what a person sees.

## Contracts

| Name                | From | To      | Shape                                                                                                                                                                                                                                                                    |
| ------------------- | ---- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Overall comment     | PR 2 | PR 3, 4 | `ReviewView.overall: ReviewOverall \| null` with `{ body, event, at, head, by: 'you' \| 'agent', previous }`; `reviews.setOverall({ sessionId, body })`; `reviews.useProposedOverall({ sessionId })`. A `proposedReview` next to an `overall` is always a newer proposal |
| Rejected comments   | PR 2 | PR 3    | `ReviewView.comments` holds rejected ones until the next Submit; `reviews.updateComment` takes `undo`, and `reject` takes a draft                                                                                                                                        |
| Tie of a discussion | PR 3 | PR 4    | `Thread.about?: ThreadAbout`, one of `{ kind: 'comment', id }`, `{ kind: 'overall' }`, `{ kind: 'hostThread' \| 'hostComment' \| 'hostReview', id }`; `threads.create` takes `about`                                                                                     |
| Tool                | PR 3 | agent   | `update_review_comment({ comment_id, body })`, where `comment_id` is the id of the discussion                                                                                                                                                                            |
| Pull request data   | PR 4 | PR 5    | `ReviewView.hostComments`, `hostReviews`, `sentReviews`, `viewer`                                                                                                                                                                                                        |
| New comments        | PR 5 | app     | `ReviewView.newComments: string[]`; `reviews.markSeen({ sessionId, ids })`                                                                                                                                                                                               |

## Pull requests

### 1. Tell comments apart in Changes

- [ ] Tab "Changes" in a review session. Resizable file list with a stored width.
- [ ] `--private` token. Bar on the lines of each comment, block in the same color.
- [ ] A count per kind in the file list, each with an icon and a tooltip.
- [ ] Resolved GitHub thread as one line. Markdown bodies.

### 2. Decide on a review in one view

- [ ] Store and serve the overall comment, undo, and the state of a request for suggestions (`ReviewView.suggestions`).
- [ ] The propose message lists the comments in the review and the rejected ones.
- [ ] Reviews tab with the resizable list and Your review: overall comment, comments under their code, Accept all, Undo, Open in Changes, microphone.
- [ ] The block that asks for suggestions. The Submit bar in both tabs. The header loses its controls.
- [ ] Count on the tab, text in the sidebar and "Needs you" for suggestions.

### 3. Discuss a comment with the agent

- [ ] `about` on threads, the message to the agent, the tool, "Update the comment", old text and restore.
- [ ] Skills and docs name the tool.

### 4. Read sent reviews and answer comments

- [ ] Host data: `originalLine`, `originalStartLine`, reviews of the owner without a body, comments and reviews in the store. Reply-only reviews do not count.
- [ ] `reviews.readCommitFile` for the code at the commit of a review.
- [ ] Your past reviews, Other comments, the two-sided reply control, the same control on GitHub threads and on selected lines in Changes.
- [ ] Discussions move to the sent thread after Submit. Submit opens the sent review.

### 5. Show and announce new comments

- [ ] Seen marks, counts, "Needs you" for comments that notify.
- [ ] One notification per read and pull request, with its own source in the bell. A click opens the entry.

## Cases that a test must cover

- The owner edits the overall comment while the agent proposes one: the text of the owner stays.
- The agent updates a comment that the owner edited after the last message: refused.
- A push outdates a comment under discussion: the discussion stays, Submit leaves the comment out.
- A review from the browser without a body shows, and a direct reply does not.
- A restart of the daemon repeats no notification and clears no mark.
