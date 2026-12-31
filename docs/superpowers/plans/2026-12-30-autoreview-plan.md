# Autoreview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the agent of a review session run the review from its first comment to the approval, with a label on each text.

**Architecture:** The agent keeps its tools, `propose_review_comments` and `assess_review`. A new `AutomaticReviewer`, `RoundSender`, sends what one assessment left as one review, at the assessed commit only. `Following` keeps each sent round, so that it counts as no review of the owner and is found again after a lost answer.

**Tech Stack:** TypeScript, Zod, better-sqlite3 store with JSON columns, React, vitest.

**Spec:** `docs/superpowers/specs/2026-12-30-autoreview-design.md`

Epic #654. Three sequential PRs to `main`: #655, #656, #657.

## Global Constraints

- The label is `[<Agent> Autoreview]`, with the first letter of the agent in upper case, then an empty line, then the text. It never shows two times.
- The verdict of a round is `comment`. Only a problem after an approval by autoreview is `request_changes`.
- At most three replies for each concern, until the owner answers in it.
- The approval says "Approved. Every discussion is settled." or, without a concern, "Approved. I found nothing that must change."
- Nothing outside the Claude adapter names Claude. Use the agent of the session.
- Comments in the code say what the code cannot. No change history.
- Tests use the fake agent and the fake host. Run them with a private `TMPDIR` below `/var/tmp`, through the bounded wrapper, in parallel parts.

## Review Focus

- An author whose auto-fix answers each comment at once: replies stop at three, and the owner decides. (Task 6)
- A push between the assessment and the write: nothing goes out for the old commit. (Task 3)
- "Take over" while the agent works on a round: its answer sends nothing. (Task 3)
- A daemon that stops after the host took the review: the next read finds it, and no second one goes out. (Task 4)
- The owner has a draft of their own while the mode is on: the round goes out without it, and the approval waits. (Task 3)

## Contracts

The PRs are sequential, so no contract is necessary between parallel workers.

## Conventions

- New daemon code for this mode lives in `packages/daemon/src/review-sessions/`: `rounds.ts` for pure functions, `round-sender.ts` for the sender.
- The vocabulary is: "round", "autoreview", "take over". Not "autopilot".
- Permission value and feature: `autoreview` in `ReviewPermission`, `'autoreview'` in `FEATURES`.

---

## PR 1 (#655): send the comments of the agent as one labelled review

### Task 1: Level, label and policy in the protocol

**Files:**

- Modify: `packages/protocol/src/model.ts` (`ReviewPermission`), `methods.ts` (`reviews.start`), `config.ts` (`followSchema`), `version.ts`, `review-messages.ts`
- Test: `packages/protocol/src/review-messages.test.ts`

**Interfaces — Produces:**

- `type ReviewPermission = 'ask' | 'after_review' | 'without_review' | 'autoreview'`
- `reviews.start` params: `autoreview?: boolean`
- `reviews.follow.autoreview: boolean` (default `false`) and `reviews.follow.autoreviewInstructions: string` (default `DEFAULT_AUTOREVIEW_INSTRUCTIONS`, same limit as `instructions`)
- `withAutoreviewLabel(agent: string, text: string): string`
- `FollowUp.autoreview?: boolean`; `reviewStartPrompt(pr, instructions, autoreview = false)`

- [ ] Test `withAutoreviewLabel('claude', 'Why?')` is `'[Claude Autoreview]\n\nWhy?'`, and that a text that already starts with the label stays the same.
- [ ] Test that `reviewFollowMessage({ ...follow, autoreview: true }, policy)` tells the agent to call `propose_review_comments` before `assess_review`, never to use `review_again`, and ends with `policy`.
- [ ] Test that `reviewStartPrompt(pr, '', true)` does not say that the owner accepts each comment.
- [ ] Run the tests, see them fail, implement, see them pass, commit.

### Task 2: A review that autoreview sent is no review of the owner

**Files:**

- Modify: `following.ts`, `approval.ts`, `points.ts`, `review-events.ts`, `review-poller.ts`, `review-session-service.ts`
- Create: `rounds.ts`, `rounds.test.ts`

**Interfaces — Produces:**

```ts
/** A review of autoreview, after the assessment of `assessedAt`. */
export interface Round extends AutomaticReview {
  assessedAt: number;
  event: ReviewEvent;
  body: string;
  threads: Array<{ path: string; line: number; startLine: number | null; body: string }>;
  replies: Array<{ threadId: string; body: string }>;
}
// Following gains:
rounds: Round[];                       // oldest first, default []
roundRefused: { assessedAt: number; tries: number; error: string } | null;
autoreviewSince: number | null;        // when the owner last turned it on
// rounds.ts
export const isAutoreview: (following: Following) => boolean;
export const roundsAfter: (rounds: Round[], listed: HostReview[]) => Round[];
```

- `withoutReminders` becomes `byOwner` and leaves out rounds too.
- `isFollowed` is also true with `permission === 'autoreview'` or a round that went out.
- `saysReady` takes "no review yet" as: no `reviewedHead`, no approval and no round. After a round, its time counts in place of `lastReviewAt`.
- `confirmed` takes a comment count to expect, because a round comments on lines.

- [ ] Test: after a sent round, `lastReviewAt` is 0, `isFollowed` is true also with `ask`, and `coveredReview` stays null after a poll.
- [ ] Test: `roundsAfter` takes the id of a listed review with the same commit, text and number of comments, and drops a round that the host does not have.
- [ ] Fail, implement, pass, commit.

### Task 3: The sender of rounds

**Files:**

- Create: `round-sender.ts`, `round-sender.test.ts`
- Modify: `automatic-review.ts` (`Outgoing.threads`, `Outgoing.replies`, default `[]`), `review-follower.ts`, `review-session-service.ts` (`start`, `setPermission`, `storeProposals`, `momentOf`), `daemon.ts`

**Interfaces — Produces:** `class RoundSender extends AutomaticReviewer`, `what = 'autoreview'`.

- A proposal belongs to a round when the session is in autoreview, a message waits for an answer (`following.askedAt !== null`) and the owner did not ask for suggestions. The row gets `round: message`; other proposals stay with the owner.
- `assess` refuses `review_again` in this mode, and refuses `approve` while the round holds a proposal. Both are `invalid` and say what to do.
- `due(review)` is null unless the mode is on, the assessment is current, and a proposal of its round is not sent.
- After the host took it, the proposals become `submitted` with the id of the review. Proposals of an earlier round are deleted at the next message, which lists them.
- The poller runs the round sender before the approver.

- [ ] Test: hand over, propose two comments, `assess({ outcome: 'wait' })`. The host has one review, `event: 'comment'`, both threads with the label.
- [ ] Test: a push before the write sends nothing, and the next message lists the comment.
- [ ] Test: `setPermission('ask')` before `assess` sends nothing, and the comment stays as a suggestion.
- [ ] Test: a draft of the owner is not in the round and stays a draft.
- [ ] Test: `assess({ outcome: 'approve' })` with a proposal rejects with `invalid`.
- [ ] Test: without a proposal, `approve` sends one approval with the label and "Approved. I found nothing that must change."
- [ ] Fail, implement, pass, commit.

### Task 4: A lost answer, the skill and the docs

**Files:**

- Modify: `review-poller.ts`, `packages/daemon/src/agents/review-skill.ts`, `tool-schemas.ts`, `docs/architecture.md`

- [ ] Test: the host takes the round and its answer gets lost (`MAY_HAVE_PUBLISHED_TEXT`). The next poll stores the id, and no second review goes out.
- [ ] Add "When you run the review" to the skill: briefing, then open questions, consequences and code, one round, no `review_again`.
- [ ] Fail, implement, pass, commit. Open PR 1.

## PR 2 (#656): answer the author and see each discussion through

### Task 5: Replies in the round

- `suggested_reply` of a decision goes out in the round when the author acted since the last text of the owner or autoreview in that concern: an answer, a resolve, or `authorDone`. A push alone does not count.
- `propose_review_comments` takes `points: string[]` in this mode. The overall comment lists them, and each becomes a `Point` with the id of the round as `commentId`.
- A reply to a point goes into the body of the round, below `> quote`.
- What the round posts goes into `heard`, so that it starts no round.
- An unsettled thread that the author resolved is reopened after the round.

- [ ] Tests: one for each line above, in `round-sender.test.ts`.

### Task 6: The limit, and what reaches the owner

- `Following.replied: Record<string, number>` counts replies for each concern. A new comment of the owner in the concern that no round sent sets it to 0.
- At three, a decision of `waiting` with a reply is stored as `ask_owner` with `authorAsks`, so that it shows under "Needs you" and notifies one time.
- `assess_review` takes `reply` for a comment of the author outside the concerns, with the key `''` in `replied`.
- Reminders are on in this mode and have the label. A review request alone does not notify.

- [ ] Tests: the fourth answer of the author sends no reply and gives one alert; a comment of the owner starts the count again; a first round gives no alert.

### Task 7: After an approval, and an interrupted write

- When `approvalCounts` and the last approval is one of `following.approvals`, a round with a new comment has the event `request_changes`, and the owner gets one alert. An approval of the owner stays: the round is `comment`, and the alert says so.
- `approvalWait` returns `approved` only while no concern is open after an approval by autoreview.
- `CodeHost.discardPending(ref, isOurs: (texts: string[]) => boolean): Promise<boolean>` reads the pending review and deletes it only when `isOurs` is true for all its texts.

- [ ] Tests: approve, push, new comment gives `CHANGES_REQUESTED` and then a second approval; a pending review with a foreign text stays and holds the round back.
- [ ] Open PR 2.

## PR 3 (#657): the app

### Task 8: Turn it on, see it, take over

**Files:** `StartReview.tsx`, `launcher/starts.ts`, `Approval.tsx`, `ReviewView.tsx`, new `AutoreviewBar.tsx`, `ReviewsSection.tsx`, `older-daemon.ts`, `tour/demo/reviews-world.ts`, with their tests and stories.

- Checkbox text: "Let Claude run the whole review", hint "It comments, follows the fixes and approves. Each comment is marked [Claude Autoreview]." While it is on, the first checkbox is on and disabled.
- Bar text: "Claude runs this review." with the button "Take over", which sends `reviews.setPermission` with `ask`. It shows on each page of the Reviews tab, also before the first round, and not on an ended or own pull request.
- Level text: "Run the whole review". Setting: "Let the agent run a new review", and "Your instructions for autoreview".
- Everything is hidden without the feature `autoreview`.

- [ ] Tests for each line, stories for the dialog and the bar in both themes.
- [ ] Open PR 3, then remove this plan and the state file in its last commit.
