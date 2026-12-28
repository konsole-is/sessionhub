# Follow submitted reviews Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A review session follows its pull request after Submit until the merge, and sessionhub approves for the owner when every concern is settled.

**Architecture:** `ReviewPoller` turns the difference between two reads into events. `ReviewFollower` (new) sends them to the agent, takes its assessment, and decides on notifications and approvals. `concernsOf` (new) gives the state of each concern from the host data and the stored assessments. The app shows only what `reviews.get` says.

**Tech Stack:** TypeScript, node:sqlite, GitHub GraphQL through `gh`, React with CSS modules, Vitest, Storybook, Playwright.

**Spec:** docs/superpowers/specs/2026-12-28-follow-submitted-reviews-design.md

Nine pull requests, one for each sub-issue of #549, each to `main`. They run in the order below. The sketches in Storybook (`features/reviews/*Sketch*`, not in git) are the visual reference.

## Global Constraints

- Nothing goes to GitHub on its own in a review where the owner did not allow it.
- No approval goes out for a commit, a base branch or a merge base that the agent did not assess.
- No text that the agent wrote goes to GitHub until the owner sends it.
- An older app or daemon works with the new one: each new field of the protocol is optional, and each new method has a fallback or a hidden control.
- No code outside the Claude adapter names Claude. The app shows the name of the agent of the session.
- No test starts a real agent or reaches GitHub.
- Each change of a component updates its stories. Each change of a screen that the tour shows keeps `reviews-tour.test.tsx` and `e2e/reviews-tour.spec.ts` green in the same pull request.

## Review Focus

- The daemon restarts between the assessment and the approval: no second approval, and no lost one.
- The agent of the session is stopped, or runs a version without the new tool: comments notify as today.
- A review from before the update, with sent reviews and answers: it starts with "Ask me first" and one assessment.
- A force push that removes the commit of the last review: "Changed since your review" says that it is unknown, and the assessment continues.
- A pull request of the owner: no approval, no reminder.

## Contracts

| Name             | Producer | Consumers                    | Shape                                                               | Realization  |
| ---------------- | -------- | ---------------------------- | ------------------------------------------------------------------- | ------------ |
| `review-concern` | #552     | #553, #554, #555, #556, #557 | `ReviewConcern` below, in `ReviewView.concerns`                     | merged first |
| `thread-block`   | #552     | #553, #555                   | `ThreadBlock` with a header state, a private side and a public side | merged first |
| `assessment`     | #554     | #555, #556, #557             | tool `assess_review`, `ReviewRecord.following`                      | merged first |
| `follow-config`  | #554     | #556, #557                   | `config.reviews.follow`                                             | data-only    |

```ts
export type ConcernGroup = 'needs_you' | 'waiting' | 'settled';

export interface ReviewConcern {
  /** The id of the thread on the host, or `point:<n>` for a point from a comment. */
  id: string;
  kind: 'thread' | 'point';
  group: ConcernGroup;
  /** True while the agent has to look at it again. */
  checking?: boolean;
  /** What the agent found, in plain words. */
  note?: string;
  fix?: { commit?: string; path?: string; fromLine?: number; line?: number };
  suggestedReply?: string;
  settledBy?: 'you' | 'agent';
  point?: { text: string; quote: string; commentId: string; answers: string[]; commits: string[] };
}
```

`assess_review` takes `head`, `base_branch` and `base` (the merge base), which the message to the agent names, and refuses the answer when one of them is not the pinned one. It also takes `concerns: [{ id, decision: 'settled' | 'waiting' | 'ask_owner', note, fix?, suggested_reply? }]`, `outcome: 'approve' | 'ask_owner' | 'review_again' | 'wait'`, `reason`, `author_done`, and from #555 `comments: [{ id, points: [{ text, quote }] }]` with `answers` and `commits` on a concern.

`config.reviews.follow` holds `instructions`, `reminder`, `approve: boolean` (the last choice of Submit), `approveWithoutReview: boolean` and `remind: boolean`.

## Conventions

- Vocabulary: "concern" in code and in the app. "Point" only for one from a comment. "Settled", not "resolved", for the group. "Resolved" only for the state on GitHub.
- Daemon code of the feature is in `packages/daemon/src/review-sessions/`, one file for each job, with a test beside it.
- A change of a review runs in `ReviewSessionService.inTurn`. A write to GitHub calls `countWrite`.
- New state of a review goes in one JSON column for each owner of the state, as `overall` and `host_data`.
- A method that acts on a review is named `reviews.<verb>`, and `renderer-methods.ts` lists it.
- Texts of the app follow the design document word for word.

## Tasks

### Task 1: What changed since the review (#550)

**Files:** `review-sessions/pinned-diff.ts`, `review-session-service.ts`, their tests.

- `pinnedDiffChanges` leaves out a file whose added and removed lines are the same on both sides, also when its blobs differ. A binary file, a file too large to show and a change of mode or name still count.
- `changedSinceReview` gives `pinnedDiffChanges({ base: mergeBase(reviewedHead, base), head: reviewedHead }, { base, head })`.
- Tests: a merge of the base branch that touches other files; one that touches another part of a file of the pull request; a merge with a real change in the same push; a rename; an unknown commit gives null.

### Task 2: The end of a review (#551)

**Files:** `review-poller.ts`, `store.ts`, `db.ts`, `model.ts` (`SessionReview.ended?: 'merged' | 'closed'`), `sessionState.ts`, `grouping.ts`, `SessionHeader.tsx`, `SubmitBar.tsx`.

- The store keeps `endedAt`. `readMerged` goes away: a merged or closed review is read at the idle interval until seven days after `endedAt`, and then no more.
- The sidebar shows "Done · Merged". A new comment still turns it to "Needs you".
- Tests: the interval, the seven days across a restart, a closed pull request that opens again, no message to the agent.

### Task 3: The list of concerns (#552)

**Files:** new `review-sessions/concerns.ts`; `review-session-service.ts` (`resolveThread`, `settle`); app: new `features/reviews/{ConcernsPage,Concern,ReviewTabs}.tsx`, `ReviewsView.tsx`, `SentReview.tsx`, `OtherComments.tsx`, `features/changes/ThreadBlock.tsx`, `FileNav.tsx`, `SessionView.tsx`.

- `concernsOf(review)`: a thread of the owner with a last comment of someone else, or resolved by someone else and not settled by the owner, is `needs_you`. One that the owner settled or resolved is `settled`. Each other one is `waiting`.
- `reviews.resolveThread { sessionId, threadId, resolved }` and `reviews.settle { sessionId, id, settled }`.
- The pages, the filters, the row in place, the block in Changes, the folded list above the files, the number in the tab name.
- A thread that the owner answered stays in the filtered list until a filter is chosen.

### Task 4: Writing a review in Changes (#553)

**Files:** new `features/reviews/{NewReviewList,OverallPage,ReviewBar,useWriting}.tsx`; `ReviewView.tsx`, `SubmitBar.tsx`, `review.ts`; `YourReview.tsx` goes away; daemon `submitNow` and `reviews.discard`.

- The state "following" or "writing" lives in the app for each session, and survives a change of tab. It starts as "writing" before the first sent review.
- Submit rejects each proposal that is left. An app before this version sees them gone.
- `reviews.discard { sessionId }` removes drafts, proposals and both overall texts, with their discussions.
- A line range keeps its first line in the list, the marks and the form.

### Task 5: The agent checks the concerns (#554)

**Files:** new `review-sessions/{review-events,review-follower}.ts`; `review-poller.ts`, `review-messages.ts`, `tool-schemas.ts`, `mcp-tools.ts`, `review-skill.ts`, `config.ts`, `new-comments.ts`; app: the note, the fix, the suggested reply and "is checking" on a concern, `ReviewsSection.tsx`.

- `reviewEvents(before, after)` is a pure function over two stored reads.
- One message for each read. Events of the time that an assessment runs go into the next message. A push waits for five quiet minutes, except when `pinnedDiffChanges` is empty.
- `reviewFollowMessage(pr, events, concerns, instructions)` replaces `reviewNewHeadMessage` after the first Submit.
- The assessment is stored with the head, the base branch and the merge base, and with the key of each concern: last comment, resolved state, head. `concernsOf` uses it while the key is current.
- `authorDone(review, now)` holds back every outcome but a question of the author and "approve".
- A comment that waits for an assessment notifies after ten minutes.
- The GraphQL query reads `viewerLatestReviewRequest` and the review request events with their actor.

### Task 6: Points from comments (#555)

**Files:** `review-follower.ts`, `concerns.ts`, `tool-schemas.ts`, `review-skill.ts`; app: `PointCard.tsx`, `SentReview.tsx`, `OtherComments.tsx`.

- `points` in `ReviewRecord.following`, with the comment, the text of the comment at that time, and `removed`.
- `reviews.editPoint { sessionId, id, action: 'remove' | 'restore' | 'unmatch', commentId? }` and `reviews.markConcern { sessionId, commentId }`.

### Task 7: The approval (#556)

**Files:** new `review-sessions/approval.ts` (`approvalRefusal(review, now): string | null`); `review-follower.ts`, `pull-requests.ts` (dismissal and last-push rules, the latest review of the owner), `SubmitBar.tsx`, `StartReview.tsx`, `ConcernsPage.tsx`, `sessionState.ts`.

- `approvalRefusal` holds each condition of the design as one line that the app can show.
- The approval stores its intent before the call and its review id after it. After a restart, a read of the host decides if the intent went out.
- `reviews.approve { sessionId, head }` and `reviews.setFollowing { sessionId, permission?, remind? }`.
- The states "Your decision", "Review again", "Finish your review", "Ready to approve" and "Approved".

### Task 8: The reminder (#557)

- First, make sure on GitHub that a "Comment" review ends the request and keeps "Changes requested".
- `reminderText(template, concerns)` is a pure function. Only a request of the author after the last review of the owner counts, once for each request.

### Task 9: The tour and the docs (#558)

**Files:** `features/tour/{reviews-tour.tsx,demo/*}`, `e2e/reviews-tour.spec.ts`, `README.md`, `docs/architecture.md`.

- The stops and the demo data as the design says. Remove the plan, the state file and the sketches at the end.
