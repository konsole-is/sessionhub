# Auto-fix: all review feedback, bot reviews included — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Auto-fix sends bot reviews to the agent, grouped with their threads, and the Git tab marks bot authors.

**Architecture:** The GitHub adapter adds `reviewId` to each review thread. `waitingEntries` lets bot reviews wait and lets plain bot comments wait only for logins on `reviews.waitingBots`. `ThreadService.sendAutoFix` groups each waiting review with its waiting threads into one block. The desktop shows a bot badge and a settings field for the list.

**Tech Stack:** TypeScript, zod, vitest, React, GitHub GraphQL through `gh`.

**Spec:** `docs/superpowers/specs/2026-12-16-auto-fix-all-review-feedback-design.md`

## Global Constraints

- Nothing names Copilot or another bot. The rule is the kind of post: review or plain comment.
- `reviews.waitingBots` defaults to `[]`. Login comparison ignores case.
- Each review, thread and comment in an auto-fix message keeps its own `[sessionhub comment N · ...]` reference.
- A review without text stays out of `PullRequestDetail.reviews`, as today.
- Run tests and type checks through the bounded wrapper commands of the project (see the bounding-heavy-commands skill and the memory note on wrappers).

## Review Focus

- A review whose threads the owner already read: the review waits, the threads do not. The message holds the review alone. (Task 3 test.)
- A thread whose review the owner read: the thread goes as its own entry. (Task 3 test.)
- A listed bot edits its comment: the comment waits again. (Task 2 test.)
- A daemon of an older release sends threads without `reviewId` and a configuration without `waitingBots`: the desktop reads null and `[]`. (Task 4 test.)
- A thread reply by a bot on a thread started by a person still waits, as today. (Task 2 test keeps it.)

---

### Task 1: `reviewId` on review threads

**Files:**

- Modify: `packages/protocol/src/model.ts` (`HostReviewThread`)
- Modify: `packages/daemon/src/hosts/github/pull-requests.ts` (`threadFields`, `ThreadNode`, the thread mapping)
- Modify: `packages/daemon/test/fake-code-host.ts` and other fixtures that build `HostReviewThread` (type check finds them)
- Test: `packages/daemon/src/hosts/github/pull-requests.test.ts`

**Interfaces:**

- Produces: `HostReviewThread.reviewId: string | null`, the GraphQL id of the review of the first comment of the thread.

- [ ] **Step 1: Write the failing test** `reads the review that started each thread`: a node whose thread has `reviewOf: { nodes: [{ pullRequestReview: { id: 'R1' } }] }` maps to `reviewId: 'R1'`. A thread with `pullRequestReview: null` or no nodes maps to `reviewId: null`.
- [ ] **Step 2: Run it and make sure it fails.**
- [ ] **Step 3: Implement.** Add `reviewOf: comments(first: 1) { nodes { pullRequestReview { id } } }` to `threadFields`. Map it in the thread mapping.
- [ ] **Step 4: Run the GitHub host tests and the daemon type check. They pass.**
- [ ] **Step 5: Commit** `feat(daemon): record the review that started each review thread`.

### Task 2: Bot reviews wait, listed bots' comments wait

**Files:**

- Modify: `packages/protocol/src/config.ts` (`reviewsSchema`: `waitingBots: z.array(z.string()).default([])`, and the default object)
- Modify: `packages/daemon/src/review/waiting.ts` (`WaitingOptions.waitingBots?: readonly string[]`, `waitingEntries`)
- Modify: `packages/daemon/src/review/review-service.ts` (`candidates` and `waitingOptions` pass `config().reviews.waitingBots`)
- Test: `packages/daemon/src/review/waiting.test.ts`

**Interfaces:**

- Produces: `Config['reviews']['waitingBots']: string[]`.

- [ ] **Step 1: Write the failing tests** in `waiting.test.ts`:
  - `lets a review by a bot wait`: a review by `{ login: 'copilot-pull-request-reviewer', bot: true }` gives an entry of kind `review`.
  - `lets a plain comment by a bot wait only when its author is listed`: without the option no entry. With `waitingBots: ['Coverage-Bot']` and author `coverage-bot`, one entry of kind `comment`.
  - `lets a listed bot's comment wait again after the bot edits it`: read mark before `editedAt` gives an entry.
- [ ] **Step 2: Run them and make sure they fail.**
- [ ] **Step 3: Implement.** Drop the `review.author.bot` check for reviews. For comments, if the login of a bot author is on `waitingBots`, the comment passes. Compare in lower case. Update the doc comment of `waitingEntries` to the new rules.
- [ ] **Step 4: Run the waiting, review-service and auto-fix tests. They pass.** Fix any existing test that expected a bot review to be skipped, because that rule changed on purpose.
- [ ] **Step 5: Commit** `feat(daemon): let bot reviews wait, and the comments of listed bots`.

### Task 3: Auto-fix sends a review with its threads

**Files:**

- Modify: `packages/daemon/src/sessions/thread-service.ts` (`sendAutoFix`)
- Test: `packages/daemon/src/review/auto-fix.test.ts`

**Interfaces:**

- Consumes: `HostReviewThread.reviewId` (Task 1), bot reviews waiting (Task 2).

Grouping, inside one item:

1. A waiting review gets the blocks of the waiting threads whose `reviewId` is its id. Its block is the review block, then `\n\nIts threads:\n\n`, then the thread blocks joined by `\n\n`.
2. Waiting threads that share a `reviewId` of a review that is not on the item (a review without text) form one block: the line `Review by <first comment author> with <n> thread(s):`, then the thread blocks.
3. Every other entry is its own block, as today. Blocks keep the order of the oldest entry in each.

The sent ids stay one per entry, as today.

Each grouped block (rules 1 and 2) starts with these two lines, before the review block or the heading line:

```
Answer each [sessionhub comment N] below with reply_to_comment and its id N. An answer to a thread goes into that thread, and resolved: true resolves it.
An answer to the review text goes on the pull request as a new comment. If a part needs my decision, call ask_owner with its id.
```

- [ ] **Step 1: Write the failing tests** in `auto-fix.test.ts`:
  - `sends a bot review with its threads as one block`: the review R1 by a bot and the threads T1 and T2 with `reviewId: 'R1'`. The typed text holds the review reference, then `Its threads:`, then both thread references, and all three ids count as sent.
  - `groups the threads of a review without text under its author`: threads T1 and T2 with `reviewId: 'R9'` and no review R9. The text holds `Review by octocat with 2 threads:`.
  - `sends a thread alone when the owner read its review`: R1 marked read. T1 goes as its own block, and R1 is not in the text.
  - `sends a review alone when the owner read its threads`.
  - `tells the agent how to answer each part of a review`: the grouped block holds `reply_to_comment` and `ask_owner` in the two lines above, before the first reference.
- [ ] **Step 2: Run them and make sure they fail.**
- [ ] **Step 3: Implement** a private `groupBlocks(item, entries, blockOf)` in `thread-service.ts` that returns `string[]`, and use it in `sendAutoFix`.
- [ ] **Step 4: Run the auto-fix and thread-service tests. They pass.**
- [ ] **Step 5: Commit** `feat(daemon): send a review to the agent together with its threads`.

### Task 4: Bot badge and the list in Settings

**Files:**

- Modify: `apps/desktop/src/renderer/features/git/Conversation.tsx` and its CSS module. If `comment.author.bot`, a badge follows `comment.author.login`.
- Modify: `apps/desktop/src/renderer/features/settings/ReviewAlertsSection.tsx`. Add a `TextAreaSetting` "Bots whose comments wait" to the "What waits for you" fieldset. It takes one login per line. It saves a trimmed list without empty lines.
- Modify: `apps/desktop/src/renderer/api/older-daemon.ts`. Read `waitingBots ?? []`. If the view of an older daemon reaches the renderer, read `reviewId ?? null` on threads.
- Modify: `apps/desktop/src/renderer/test/git.ts` (fixtures)
- Test: `Conversation.test.tsx`, `ReviewAlertsSection.test.tsx`, `older-daemon.test.ts`

- [ ] **Step 1: Write the failing tests:**
  - `marks a comment by a bot`: a comment by `{ login: 'ci', bot: true }` shows the text `bot` next to `ci`. A person's comment does not.
  - `saves the bots whose comments wait, one login per line`: typing `a\n\n b ` and blur saves `['a', 'b']`.
  - `reads a config of an older daemon without waitingBots as an empty list`.
- [ ] **Step 2: Run them and make sure they fail.**
- [ ] **Step 3: Implement.** If `components/Badge.tsx` fits the line, the badge reuses it. Otherwise use a small muted span.
- [ ] **Step 4: Run the desktop tests, the type check and the linter. They pass.**
- [ ] **Step 5: Commit** `feat(desktop): mark bot authors and list the bots whose comments wait`.
