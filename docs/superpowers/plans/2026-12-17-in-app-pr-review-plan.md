# In-app pull request review: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner reviews any GitHub pull request inside sessionhub, with a dedicated review session that groups the files, answers private questions and proposes comments, and Submit sends one GitHub review.

**Architecture:** A review session is a normal session with a row in a new `reviews` table. The daemon fetches `refs/pull/<n>/head` into the local clone, creates the session worktree at that commit, and pins the head and the merge base under `refs/sessionhub/reviews/<session id>/`. `reviews.get` builds a `Workspace` from the diff between the pinned commits and the session's `explain_changes` groups, so the app reuses `FileNav`, `FileView` and `ThreadBlock`. Drafts and proposals live in `review_comments`; Submit runs `addPullRequestReview`.

**Tech Stack:** TypeScript, Node `node:sqlite`, zod, vitest, React with TanStack Query, `gh` GraphQL.

**Spec:** `docs/superpowers/specs/2026-12-17-in-app-pr-review-design.md`

## Global Constraints

- Epic #171. PRs: #172 protocol, #173 start and diff, #174 candidates, #175 comments and submit, #176 new commits and host threads, #177 sidebar and picker, #178 review view. Commit subjects end with `(#<sub-issue>)`.
- Every sub-PR targets `main` (`sub_pr_target: main`) and closes its sub-issue with `Closes #<n>`.
- No Claude names, `.claude` paths or Claude-only behavior outside `packages/daemon/src/agents/claude-*.ts`. Every message reaches the agent through `SessionService.sendToAgent` (typed input).
- Only `reviews.submit` writes to GitHub. No other request or tool of this feature calls a GitHub mutation.
- Pull requests only. No branch review.
- Message reference prefix, exact: `[sessionhub review · <owner/repo> #<number>]`.
- Pinned refs, exact: `refs/sessionhub/reviews/<session id>/head` and `refs/sessionhub/reviews/<session id>/base`, in the main checkout. Archiving the session deletes them.
- Text for a pull request without a clone, exact: `Clone <owner/repo> on this machine to review it`.
- Text for a pending review, exact: `You have a pending review on this pull request on GitHub. Submit or discard it there first.`
- No real agent (claude, codex, gemini) runs in tests.
- Heavy commands run through the bounded wrapper: targeted test files with `--memory 4G --cpus 4`; `make check` at `--cpus 16`.

## Review Focus

- A pull request from a fork: `refs/pull/<n>/head` still fetches from `origin`, and the head branch name is not a branch of `origin`. Test in Task 3.
- Two starts of the same pull request at once (double click on Start review): one session. Test in Task 4.
- The agent commits, edits or checks out another commit in the review worktree: `reviews.get` does not change. Test in Task 4.
- A rename and a binary file in the pull request: the review diff lists them as the Changes tab does, and `propose_review_comments` refuses lines of a binary file. Test in Tasks 3 and 8.
- A draft on a line inside a range that a push changed: it is outdated and Submit sends nothing for it. Test in Task 11.

## Conventions

- Daemon code of this feature lives in `packages/daemon/src/review-sessions/`. The existing `packages/daemon/src/review/` folder is code-host feedback for the owner's own pull requests; do not put review-session code there.
- App code lives in `apps/desktop/src/renderer/features/reviews/`.
- Vocabulary: "review session" (the session), "review" (its record), "draft", "proposal", "pinned head", "host thread" (a review thread that exists on GitHub). Never "PR review session" or "suggestion".
- Store methods: `insertReview`, `review(sessionId)`, `reviews()`, `updateReview`, `insertReviewComment`, `reviewComments(sessionId)`, `updateReviewComment`.
- Requests are `reviews.<verb>`; the change topic is `reviews`.
- Line numbers are on the new side of the file at the pinned head, 1-based, as in `Thread`.

## Contracts

| Name              | Producer (issue) | Consumer (issue)                   | Shape                                                                                                             | Realization                                  |
| ----------------- | ---------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `review-protocol` | #172             | #173, #174, #175, #176, #177, #178 | The types and methods in Task 1                                                                                   | pre-merge stub PR (#172)                     |
| `review-messages` | #172             | #173, #175, #176                   | `reviewStartPrompt`, `reviewProposeMessage`, `reviewNewHeadMessage` in `packages/protocol/src/review-messages.ts` | pre-merge stub PR (#172)                     |
| `review-store`    | #173             | #175, #176                         | Store methods in Task 2                                                                                           | sequential (#175 branches after #173 merges) |

---

## PR 1: Review protocol (#172)

### Task 1: Review types, methods, messages and stubs

**Files:**

- Modify: `packages/protocol/src/model.ts` (add the types below; `Session.review`)
- Modify: `packages/protocol/src/methods.ts` (add the methods; `Topic` gets `'reviews'`)
- Create: `packages/protocol/src/review-messages.ts`, export from `packages/protocol/src/index.ts` (or the package's barrel)
- Create: `packages/daemon/src/review-sessions/review-session-service.ts` (stub class)
- Modify: `packages/daemon/src/daemon.ts` (route the methods)
- Test: `packages/protocol/src/review-messages.test.ts`, `packages/daemon/src/review-sessions/review-session-service.test.ts`

**Interfaces:**

- Produces, in `model.ts`:

```ts
export interface SessionReview {
  slug: string;
  number: number;
  title: string;
  author: string;
}
// Session gains: review?: SessionReview | null;

export type ReviewCommentState = 'proposed' | 'draft' | 'rejected' | 'submitted';
export type ReviewCommentOrigin = 'you' | 'answer' | 'agent';
export interface ReviewComment {
  id: number;
  path: string;
  fromLine: number | null; // null for one line
  toLine: number | null; // null only for a reply to a host thread without a current line
  replyTo: string | null; // id of a host thread for a reply; path and lines then copy it
  body: string;
  origin: ReviewCommentOrigin;
  state: ReviewCommentState;
  outdated: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface ReviewPullRequest {
  slug: string;
  number: number;
  url: string;
  title: string;
  author: string;
  baseRefName: string;
  headRefName: string;
  state: PullRequestStatus['state'];
  isOwn: boolean; // the owner wrote it: only Comment is allowed
}
export interface ReviewView {
  sessionId: string;
  pullRequest: ReviewPullRequest;
  head: string;
  base: string;
  reviewedHead: string | null;
  changedSinceReview: string[] | null; // null: no earlier review, or its commit is gone
  workspace: Workspace; // root = review worktree; diff over pinned commits
  threads: Thread[]; // private threads of the session
  hostThreads: HostReviewThread[];
  comments: ReviewComment[]; // every state but rejected
  proposedOnce: boolean;
  pendingReview: boolean;
}
export interface ReviewCandidate {
  slug: string;
  number: number;
  url: string;
  title: string;
  author: string;
  headRefName: string;
  baseRefName: string;
  draft: boolean;
  reviewRequested: boolean;
  repoPath: string | null; // real path of the local main checkout, null without a clone
}
export interface ReviewCandidates {
  repositories: Array<{ slug: string; name: string; path: string }>;
  pullRequests: ReviewCandidate[];
  error: string | null; // a GitHub read that failed, for the picker to show
}
export type ReviewEvent = 'approve' | 'request_changes' | 'comment';
```

- Produces, in `methods.ts`:

```ts
'reviews.candidates': { params: Record<string, never>; result: ReviewCandidates };
'reviews.start': { params: { repo: string; number: number }; result: Session };
'reviews.get': { params: { sessionId: string }; result: ReviewView };
// side: 'head' (the default) reads the pinned head, 'base' the pinned merge base, such as the old content of a deleted file.
'reviews.readFile': { params: { sessionId: string; path: string; side?: 'head' | 'base' }; result: { content: string | null } };
// head: the ReviewView.head that the lines were picked at; the daemon refuses with `outdated`
// when it is not the pinned head. A reply copies path and lines from the host thread.
'reviews.addDraft': {
  params:
    | { sessionId: string; path: string; fromLine: number | null; toLine: number; head: string; body: string; origin: 'you' | 'answer' }
    | { sessionId: string; replyTo: string; body: string; origin: 'you' | 'answer' };
  result: ReviewComment;
};
// head is required whenever fromLine or toLine is given; `outdated` as for addDraft.
'reviews.updateComment': {
  params: { sessionId: string; id: number; action: 'accept' | 'reject' | 'delete' | 'edit'; body?: string; fromLine?: number | null; toLine?: number; head?: string };
  result: ReviewComment | null;
};
'reviews.propose': { params: { sessionId: string }; result: boolean };
// head: the ReviewView.head that the owner reviewed; the daemon refuses with `outdated`, before any GitHub call, when it is not the pinned head.
'reviews.submit': { params: { sessionId: string; event: ReviewEvent; body: string; head: string }; result: { submitted: number } };
```

- Produces, in `review-messages.ts`: `reviewReference(slug: string, number: number): string` returns `[sessionhub review · <slug> #<number>]`; `reviewStartPrompt(pr: ReviewPullRequest): string`; `reviewProposeMessage(pr: ReviewPullRequest, hostThreads: HostReviewThread[]): string`; `reviewNewHeadMessage(pr: ReviewPullRequest, oldHead: string, newHead: string): string`. Each message starts with `reviewReference`. The start prompt says: this is a review session for the pull request; read, do not change files, commit or push; first call `explain_changes` for the files of the pull request; answer `[sessionhub comment N ...]` with `reply_to_comment`; propose comments only with `propose_review_comments`. The propose message lists each unresolved host thread as `path:line by author: first line of the first comment`, and asks not to repeat them. The new-head message gives both heads and asks to run `git checkout --detach <new head>` and call `explain_changes` again.
- Produces, in the daemon: `class ReviewSessionService` (the daemon field `reviewSessions`) with one method per request above; each throws `new RpcError('reviews are not built yet', 'unavailable')` in this PR.
- New `RpcError` codes used later: `pending_review`, `not_cloned`, `outdated`.

- [ ] **Step 1: Write the failing tests.** `review-messages.test.ts`: `reviewReference('o/r', 7)` equals `[sessionhub review · o/r #7]`; each message starts with it; `reviewProposeMessage` with one unresolved and one resolved host thread names only the unresolved one; `reviewNewHeadMessage` contains `git checkout --detach <new head>`. `review-session-service.test.ts`: each `reviews.*` method through the daemon's request router fails with code `unavailable`.
- [ ] **Step 2: Run them and see them fail.** `python3 W --memory 4G --cpus 4 -- pnpm exec vitest run packages/protocol/src/review-messages.test.ts packages/daemon/src/review-sessions/review-session-service.test.ts` fails on missing modules.
- [ ] **Step 3: Add the types, methods, messages and the stub service; route the methods in `daemon.ts`.**
- [ ] **Step 4: Run the tests and `pnpm -r typecheck` through the wrapper.** Both pass.
- [ ] **Step 5: Commit** `feat(protocol): add the review types and requests (#172)`.

---

## PR 2: Start a review session (#173)

### Task 2: Store tables for reviews and review comments

**Files:**

- Modify: `packages/daemon/src/store/db.ts` (one new migration with both tables)
- Modify: `packages/daemon/src/store/store.ts`
- Test: `packages/daemon/src/store/store.test.ts` (or a new `store-reviews.test.ts` beside it)

**Interfaces:**

- Produces: `ReviewRecord { sessionId; slug; number; url; title; author; baseRefName; headRefName; mainCheckout; head; base; reviewedHead: string | null; state: PullRequestStatus['state']; isOwn: boolean; proposedOnce: boolean; pendingReview: boolean; hostThreads: HostReviewThread[]; createdAt }`; `insertReview(record: ReviewRecord): void`; `review(sessionId: string): ReviewRecord | null`; `reviews(): ReviewRecord[]`; `updateReview(sessionId: string, patch: Partial<Omit<ReviewRecord, 'sessionId'>>): void`.
- Produces: `ReviewCommentRecord` = `ReviewComment` plus `sessionId` and `writtenAt` (the head it was written at); `insertReviewComment(sessionId, comment: Omit<ReviewCommentRecord, 'id' | 'createdAt' | 'updatedAt'>): ReviewCommentRecord`; `reviewComments(sessionId: string): ReviewCommentRecord[]`; `updateReviewComment(id: number, patch: Partial<...>): ReviewCommentRecord | null`; `deleteReviewComment(id: number): void`.
- `listSessions` / `publicSession` fill `Session.review` from the `reviews` row (slug, number, title, author), else null.
- Both tables reference `sessions (id) ON DELETE CASCADE`. `host_threads` is stored as JSON.

- [ ] **Step 1: Failing tests:** insert and read back a review; `updateReview` changes only the patched fields; a comment round-trips with `replyTo` and `writtenAt`; deleting the session deletes both; a session with a review row lists with `review` set, one without it lists `review: null`.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Add the migration and the methods.**
- [ ] **Step 4: Run, see them pass.**
- [ ] **Step 5: Commit** `feat(daemon): store reviews and review comments (#173)`.

### Task 3: Fetch and pin a pull request, and diff the pinned commits

**Files:**

- Modify: `packages/daemon/src/git/git.ts`
- Create: `packages/daemon/src/review-sessions/pinned-diff.ts`
- Test: `packages/daemon/src/git/git.test.ts` (or a new `fetch-pull-request.test.ts`), `packages/daemon/src/review-sessions/pinned-diff.test.ts`

**Interfaces:**

- Produces in `git.ts`: `fetchPullRequest(root: string, number: number, baseBranch: string, timeoutMs: number): Promise<{ head: string; baseTip: string } | null>`. It reuses the scratch-repository steps of `fetchOnce` (shared objects, own config, no prompt), fetches `refs/pull/<n>/head` and `refs/heads/<baseBranch>` in one fetch, moves `origin/<baseBranch>` as `fetchOnce` does, and returns both commits. Null on any failure. Extract the shared part of `fetchOnce` into a helper rather than copying it.
- Produces in `git.ts`: `pinCommit(root: string, ref: string, commit: string): Promise<void>` (`update-ref`), `unpinCommits(root: string, prefix: string): Promise<void>` (deletes every ref under the prefix), `mergeBase(root: string, a: string, b: string): Promise<string | null>`, `diffCommitsText(root: string, from: string, to: string): Promise<{ text: string; tooLarge: number[] }>`. `diffCommitsText` shares the options and the size limits of `diffText`; refactor `diffText` to call a common function with a list of revisions.
- Produces in `pinned-diff.ts`: `pinnedDiff(mainCheckout: string, base: string, head: string): Promise<DiffFile[]>` (parse with `parseDiff`, mark `tooLarge`), and `fileAt(mainCheckout: string, commit: string, path: string): Promise<string | null>` (wraps `showFile`).
- Test repositories come from `packages/daemon/src/worktrees/test-repo.ts`; a fake pull request is an `update-ref refs/pull/1/head <commit>` in the origin repository.

- [ ] **Step 1: Failing tests:** `fetchPullRequest` returns the head of `refs/pull/1/head` and the base tip; a head commit that is not on any branch of origin (fork case) still fetches; a missing pull request returns null; `pinnedDiff` lists an added, a changed, a renamed and a binary file between two commits; it ignores uncommitted edits and new commits in any worktree; `fileAt` returns the content at a commit and null for a missing path.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, see them pass, and run `packages/daemon/src/git/` tests to catch a break in `diffText` or `fetchFromOrigin`.**
- [ ] **Step 5: Commit** `feat(daemon): fetch a pull request head and diff pinned commits (#173)`.

### Task 4: `reviews.start`, `reviews.get` and `reviews.readFile`

**Files:**

- Modify: `packages/daemon/src/worktrees/session-worktree.ts` (`SessionWorktreeOptions.startAt?: string`)
- Modify: `packages/daemon/src/sessions/session-service.ts` (an internal `create` option, not in `CreateSessionParams`: `{ worktreeAt?: string; alwaysWorktree?: boolean }`)
- Modify: `packages/daemon/src/review-sessions/review-session-service.ts`
- Modify: `packages/daemon/src/hosts/code-host.ts`, `packages/daemon/src/hosts/github/github-host.ts` (`pullRequestForReview`)
- Modify: `packages/daemon/src/sessions/session-service.ts` archive path (unpin refs)
- Test: `packages/daemon/src/review-sessions/review-session-service.test.ts`, `packages/daemon/src/worktrees/session-worktree.test.ts`

**Interfaces:**

- Consumes: Task 2 store methods, Task 3 git functions, `reviewStartPrompt`.
- Produces on `CodeHost`: `pullRequestForReview(slug: string, number: number): Promise<{ url; title; author: string; baseRefName; headRefName; state; viewerIsAuthor: boolean } | null>` (one GraphQL query; `viewerIsAuthor` from `viewerDidAuthor`).
- Produces: `ReviewSessionService.start({ repo, number }): Promise<Session>`. Steps, in order: refuse a `repo` that is not a main checkout from `repositories.list`, with code `not_cloned`; find the slug from `origin` with `matchFetchUrl`; return the live review session of the same slug and number if one exists; serialize starts of the same slug and number (a `Map` of promises), so a double start makes one session; read the pull request with `pullRequestForReview`; `fetchPullRequest`; `mergeBase`; create the session with `SessionService.create({ cwd: repo, prompt: reviewStartPrompt(pr), title: '#<n> <title>' }, 'owner', { worktreeAt: head, alwaysWorktree: true })`; pin head and base; `insertReview`; notify `sessions` and `reviews`.
- Produces: `ReviewSessionService.get(sessionId): Promise<ReviewView>`. It builds `workspace` with the pinned diff and the session's explanations for the worktree root, through the same grouping code that `ChangesService` uses (extract that grouping into a function both call, so the "Not explained" group and the folds stay the same). `threads` are the session's threads on that root. `comments` excludes `rejected`. Refuses a session without a review with code `invalid`.
- Produces: `ReviewSessionService.readFile(sessionId, path, side = 'head')`: `fileAt` at the pinned head, or at the pinned base for `side: 'base'`.
- `isReviewSession(store, sessionId): boolean` in `packages/daemon/src/review-sessions/is-review-session.ts`, used by Task 5.
- Archive: delete the pinned refs with `unpinCommits(mainCheckout, 'refs/sessionhub/reviews/<id>/')`.

- [ ] **Step 1: Failing tests** with a fake code host and a test repository: start creates a worktree whose HEAD is the pull request head, and a session whose `review` is set and whose title is `#1 <title>`; the start prompt reaches the agent command (`SESSIONHUB_PROMPT`); a second start returns the same session; two starts at once return the same session; a repo path that is not a known main checkout fails with `not_cloned`; `get` returns the pinned diff, also after the test edits and commits in the worktree; `get` groups files from an explanation and lists the rest under "Not explained"; `readFile` returns head content, and the base content of a file that the pull request deletes; archiving removes the pinned refs.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, see them pass, plus the existing `session-service` and `session-worktree` tests.**
- [ ] **Step 5: Commit** `feat(daemon): start a review session at a pull request head (#173)`.

### Task 5: Keep review sessions out of the owner's-own-work logic

**Files:**

- Modify: `packages/daemon/src/review/auto-fix.ts`, `packages/daemon/src/review/ci-sender.ts`, `packages/daemon/src/agents/turn-reports.ts` (or where its options are built in `daemon.ts`), the pull request artifact path of the poller
- Test: the existing tests of each file get one case

**Interfaces:**

- Consumes: `isReviewSession`.

- [ ] **Step 1: Failing tests:** auto-fix does not send to a review session; the CI sender does not send to it; the end-of-turn reminder of a review session names no uncovered files, tests or coverage, but still asks for `end_turn`; a pull request link in the review session's tool output is not added as its artifact; `worktrees.list` gives the review worktree the label `Review of #<n>` (a new optional `label` on `Worktree` in the protocol) and state `in_use` while the session is live, `safe` once it is archived.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Add the checks.**
- [ ] **Step 4: Run, see them pass. Run `make check` through the wrapper.**
- [ ] **Step 5: Commit** `feat(daemon): keep review sessions out of auto-fix, CI results and reminders (#173)`.

---

## PR 3: Reviewable pull requests (#174)

### Task 6: `reviews.candidates`

**Files:**

- Modify: `packages/daemon/src/hosts/code-host.ts`, `packages/daemon/src/hosts/github/github-host.ts`
- Create: `packages/daemon/src/review-sessions/candidates.ts`
- Modify: `packages/daemon/src/review-sessions/review-session-service.ts`
- Test: `packages/daemon/src/review-sessions/candidates.test.ts`, a `github-host` test for the query

**Interfaces:**

- Produces on `CodeHost`: `openPullRequests(slugs: string[]): Promise<Map<string, HostPullRequestRow[]>>` (one GraphQL query with an alias per repository, first 50 open pull requests, `reviewRequests` matched against the viewer) and `reviewRequested(): Promise<HostPullRequestRow[]>` (`search(query: "is:open is:pr review-requested:@me", type: ISSUE, first: 50)`). `HostPullRequestRow` is `ReviewCandidate` without `repoPath`.
- Produces: `reviewCandidates(host: CodeHost, repositories: RepositoryRow[], originOf: (path: string) => Promise<string | null>): Promise<ReviewCandidates>`. Repositories whose `origin` is not on github.com are left out. A requested pull request of a listed repository gets that repository's path. Each pull request appears once, with `reviewRequested` true when either list says so. A failed read fills `error` and keeps what was read.

- [ ] **Step 1: Failing tests:** two local repositories, one not on GitHub, give rows for the GitHub one only; a requested pull request of another repository has `repoPath: null`; a pull request in both lists shows once with `reviewRequested: true`; a host error sets `error` and returns the local rows; the GraphQL query string is one request for several repositories.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement and route `reviews.candidates`.**
- [ ] **Step 4: Run, see them pass. `make check`.**
- [ ] **Step 5: Commit** `feat(daemon): list the pull requests that the owner can review (#174)`.

---

## PR 4: Drafts, proposals and Submit (#175)

### Task 7: Drafts and comment actions

**Files:**

- Modify: `packages/daemon/src/review-sessions/review-session-service.ts`
- Test: `packages/daemon/src/review-sessions/review-comments.test.ts`

**Interfaces:**

- Produces: `addDraft(params)` stores a `draft` with `writtenAt` = pinned head; for a line comment, it refuses a `head` that is not the pinned head with `outdated`; for `replyTo`, it copies path and lines from the host thread (`toLine` null when the thread has no current line) and refuses an unknown thread id with `invalid`. `updateComment(params)`: `accept` turns `proposed` into `draft`; `edit` sets the body (and lines, if given) and turns `proposed` into `draft`; an edit of the lines refuses a missing `head` with `invalid` and a `head` that is not the pinned head with `outdated`; `reject` turns `proposed` into `rejected`; `delete` removes a `draft`. A `submitted` comment refuses every action with `invalid`. Each change notifies `reviews`.
- Produces: `reviews.propose`: sends `reviewProposeMessage` with `sendToAgent`, sets `proposedOnce`, returns false when the agent does not run.

- [ ] **Step 1: Failing tests** for each state move above, the refusals, a draft and a line edit with a stale `head` refused with `outdated`, the reply copy of path and lines (also from a thread without a current line), and `propose` with a running and a stopped agent (fake terminal host).
- [ ] **Step 2–4: Run, implement, run.**
- [ ] **Step 5: Commit** `feat(daemon): draft review comments and act on proposals (#175)`.

### Task 8: `propose_review_comments` tool

**Files:**

- Modify: `packages/daemon/src/agents/tool-schemas.ts` (schema, description, a line in `serverInstructions` that names it only for review sessions)
- Modify: `packages/daemon/src/agents/mcp-tools.ts`
- Modify: `packages/daemon/src/agents/skill.ts` (one short paragraph)
- Modify: `docs/architecture.md` (tools table row)
- Test: `packages/daemon/src/agents/mcp-tools.test.ts`

**Interfaces:**

- Schema: `{ comments: Array<{ path: string; from_line?: number; line: number; body: string }> }`, at least one, at most 50.
- Behavior: refuses a session without a review (`This tool works only in a review session.`). Reads the HEAD commit of the session's worktree; if it is the pinned head or an earlier pinned head of this review (Task 10 records earlier heads), checks lines against the diff at that commit, else refuses with a message to run `git checkout --detach <pinned head>`. A comment whose lines are not all inside one hunk's new-side lines, or whose file is binary or absent from the diff, is refused. Valid comments are stored as `proposed` with `origin: 'agent'` and `writtenAt` = that commit; invalid ones are named in the answer, one line each. Returns `Recorded N proposals.` plus the refusals.

- [ ] **Step 1: Failing tests:** valid comments stored; a line outside the diff refused and named; a binary file refused; a non-review session refused; a worktree at an unknown commit refused.
- [ ] **Step 2–4.**
- [ ] **Step 5: Commit** `feat(daemon): let a review session propose comments (#175)`.

### Task 9: Submit one GitHub review

**Files:**

- Modify: `packages/daemon/src/hosts/code-host.ts`, `packages/daemon/src/hosts/github/github-host.ts`
- Modify: `packages/daemon/src/review-sessions/review-session-service.ts`
- Test: `packages/daemon/src/review-sessions/submit.test.ts`, a `github-host` test

**Interfaces:**

- Produces on `CodeHost`: `submitReview(input: { slug: string; number: number; commit: string; event: ReviewEvent; body: string; threads: Array<{ path: string; line: number; startLine: number | null; body: string }>; replies: Array<{ threadId: string; body: string }> }): Promise<void>`. Without replies: one `addPullRequestReview` with `event`, `commitOID`, `body` and `threads` (side `RIGHT`). With replies: `addPullRequestReview` without `event` (pending), `addPullRequestReviewThreadReply` with `pullRequestReviewId` per reply, then `submitPullRequestReview`; any failure after the first call runs `deletePullRequestReview` and rethrows. A GitHub error that says the viewer has a pending review becomes `RpcError(<exact pending text>, 'pending_review')`.
- Produces: `ReviewSessionService.submit({ sessionId, event, body, head })`: refuses a `head` that is not the pinned head with `outdated`, before any GitHub call; refuses `approve` and `request_changes` when `isOwn`; refuses a merged or closed pull request; sends every `draft` that is not `outdated`; on success sets those to `submitted`, `reviewedHead` = pinned head, `pendingReview` false; on failure changes nothing. Returns the count.

- [ ] **Step 1: Failing tests** with a fake GraphQL runner: the mutation carries the pinned head, the event in GitHub's enum (`APPROVE`, `REQUEST_CHANGES`, `COMMENT`), the threads with `startLine` only for ranges; replies use the three-step path; a failing reply deletes the pending review; the pending-review error maps to `pending_review` and leaves drafts as drafts; an outdated draft is not sent; `approve` on an own pull request is refused; a stale `head` is refused with `outdated` and makes no GitHub call.
- [ ] **Step 2–4.** Then `make check`.
- [ ] **Step 5: Commit** `feat(daemon): submit drafts as one GitHub review (#175)`.

---

## PR 5: New commits and host threads (#176)

### Task 10: Poll live reviews and re-pin on a new head

**Files:**

- Create: `packages/daemon/src/review-sessions/review-poller.ts`
- Modify: `packages/daemon/src/hosts/github/pull-requests.ts` (reviews get `commit { oid }`; `HostReview` gains `commitOid: string | null`; a `viewerHasPendingReview` field)
- Modify: `packages/protocol/src/model.ts` (`HostReview.commitOid`)
- Modify: `packages/daemon/src/daemon.ts` (run the poller after each poll of the review service)
- Test: `packages/daemon/src/review-sessions/review-poller.test.ts`

**Interfaces:**

- Consumes: `CodeHost.fetchItems` for the review pull requests (same batches, not stored as artifacts), `fetchPullRequest`, `pinCommit`, `setReviewed` store method.
- Produces: `ReviewPoller.poll(): Promise<void>`. For each live review: update `state`, `title`, `hostThreads`, `pendingReview`; set `reviewedHead` to the `commitOid` of the viewer's newest submitted review if it is newer than the stored one; on a new head, fetch, pin `head`, `base` and keep the old head pinned as `refs/sessionhub/reviews/<id>/seen/<sha>` (for Task 8 and Task 11), clear the reviewed marks of the files that differ between the old and new head, and send `reviewNewHeadMessage` once. A failed fetch keeps the old pins and retries at the next poll.
- `ReviewView.changedSinceReview`: in `get`, the files that differ between `reviewedHead` and `head` after fetching `reviewedHead` by commit; null when `reviewedHead` is null or the fetch fails.

- [ ] **Step 1: Failing tests:** a new head re-pins, clears marks of changed files only, and sends one message even across two polls; a failed fetch keeps the old head; the viewer's newest review sets `reviewedHead`; `changedSinceReview` lists the files changed since that commit, and is null when the commit cannot be fetched; a merged pull request sets `state` and sends nothing.
- [ ] **Step 2–4.**
- [ ] **Step 5: Commit** `feat(daemon): follow new commits of a reviewed pull request (#176)`.

### Task 11: Map comment lines to the new head

**Files:**

- Create: `packages/daemon/src/review-sessions/line-map.ts`
- Modify: `packages/daemon/src/review-sessions/review-session-service.ts` (`get` maps comments and private threads), `review-poller.ts`
- Test: `packages/daemon/src/review-sessions/line-map.test.ts`

**Interfaces:**

- Produces: `mapLines(diff: DiffFile | null, from: number, to: number): { from: number; to: number } | null`. `diff` is the file's diff from the written-at commit to the new head (null when the file did not change). Lines before the first hunk keep their number; lines between hunks shift by the net added lines of the hunks above; a range that touches a changed or deleted line returns null (outdated).
- On a new head, the poller maps each `draft`, `proposed` comment and each private thread whose `writtenAt` is older; it stores the new lines and `writtenAt`, or marks the comment `outdated`. Threads that turn outdated keep their old lines and get no new lines.

- [ ] **Step 1: Failing tests:** a line above a hunk keeps its number; a line below a hunk that adds 10 lines moves down 10; a line inside a changed range is null; a range that spans a deleted line is null; a file that did not change keeps every line; a rename keeps lines and takes the new path.
- [ ] **Step 2–4.** Then `make check`.
- [ ] **Step 5: Commit** `feat(daemon): move review comments with their code on a new head (#176)`.

---

## PR 6: Reviews in the sidebar (#177)

### Task 12: Reviews section and picker

**Files:**

- Modify: `apps/desktop/src/renderer/features/sidebar/grouping.ts` (review sessions go to a new `reviews` list), `Sidebar.tsx`, `Sidebar.module.css`, `Sidebar.stories.tsx`
- Create: `apps/desktop/src/renderer/features/reviews/StartReview.tsx`, `StartReview.module.css`, `StartReview.stories.tsx`, `StartReview.test.tsx`
- Modify: `apps/desktop/src/renderer/api/queries.ts` (`useReviewCandidates`)
- Test: `apps/desktop/src/renderer/features/sidebar/grouping.test.ts`

**Interfaces:**

- Consumes: `reviews.candidates`, `reviews.start`, `Session.review`.
- `groupSessions` returns `{ active, ended, reviews: Session[] }`; a session with `review` set is in `reviews` only (active or ended), never in `active` or `ended`. Archived review sessions are left out.
- The Reviews section sits under the sessions. Its header has a "+" button (`aria-label="Start a review"`) that opens `StartReview` as a dialog. A row shows `#<number> <title>` and the session state dot.
- `StartReview`, after the StartReview board without the Branches toggle: left column "Requested from you" (pull requests with `reviewRequested`), then each repository; right column the pull requests of the selection with an "Asked of you" badge. A row with `repoPath: null` is disabled and shows `Clone <owner/repo> on this machine to review it`. Start review calls `reviews.start` with `repoPath` and number, closes the dialog, and selects the returned session. Errors show in the dialog footer. Escape closes it.

- [ ] **Step 1: Failing tests:** grouping puts a review session only in `reviews`; the picker lists requested pull requests first; a row without a clone is disabled with the exact text; Start review calls `reviews.start` with the right params and reports the session; a `candidates.error` shows.
- [ ] **Step 2–4.** Then `make check`, and the storybook skill for the two stories.
- [ ] **Step 5: Commit** `feat(desktop): start a review from a Reviews section in the sidebar (#177)`.

---

## PR 7: The review view (#178)

### Task 13: Reusable file source in the Changes parts

**Files:**

- Modify: `apps/desktop/src/renderer/features/changes/FileView.tsx`, `CodeView.tsx` (where `useFile` is called), `apps/desktop/src/renderer/api/queries.ts`
- Test: `apps/desktop/src/renderer/features/changes/FileView.test.tsx`

**Interfaces:**

- Produces: a React context `FileSourceContext` with `read(sessionId, root, path, side: 'head' | 'base'): Promise<string | null>` and a query key prefix that includes the side. The default reads `files.read` for `'head'`, so the Changes tab is unchanged. The review view provides one that calls `reviews.readFile` with the side; it reads `'base'` for a file that the pull request deletes.
- Produces: a slot for extra blocks under a line: `FileView` takes an optional `renderLineExtras?: (path: string, line: number) => ReactNode`, drawn after the threads of that line.

- [ ] **Step 1: Failing test:** `FileView` inside a provider reads from it and not from `files.read`; extras render under their line.
- [ ] **Step 2–4.**
- [ ] **Step 5: Commit** `refactor(desktop): let the Changes file view take another file source (#178)`.

### Task 14: ReviewView

**Files:**

- Create: `apps/desktop/src/renderer/features/reviews/ReviewView.tsx`, `ReviewHeader.tsx`, `ReviewComments.tsx` (draft, proposal and host-thread blocks), `ReviewView.module.css`, `ReviewView.stories.tsx`, `ReviewView.test.tsx`
- Modify: `apps/desktop/src/renderer/features/session/SessionView.tsx` (a review session shows tab `review` labelled "Review" in place of Changes, and no Git tab), `apps/desktop/src/renderer/api/queries.ts` (`useReview`), the archive confirm in `SessionHeader.tsx`/`MoreMenu.tsx`

**Interfaces:**

- Consumes: every `reviews.*` request, `threads.create`, `threads.reply`, Task 13.
- Header: `Review #<n> <title>`, author, short head, changes and files count; Propose button (`Propose comments for the whole PR`, then `Propose again` once `proposedOnce`); verdict select (only Comment when `isOwn`); `Submit review · N comments` where N counts drafts that are not outdated; disabled when the pull request is merged or closed, with a line that says so. Submit passes `view.head` as `head`. A `pending_review` error shows its message. An `outdated` error says that new commits arrived and refreshes the view.
- File list: `FileNav` over `view.workspace`, with a proposal count per file and a "Changed since your review" filter when `changedSinceReview` is not null.
- Under a line: private threads via `ThreadBlock`, labelled `Private to you`; drafts (blue border, edit and delete); proposals (dashed orange, Accept, Edit, Reject); host threads (read-only comments with a "Reply" box that calls `reviews.addDraft` with `replyTo`); outdated drafts marked `Outdated: the code changed`.
- Line form: "Add draft comment" (`reviews.addDraft` with `origin: 'you'` and `head` = `view.head`) and "Ask the review session" (`threads.create`). An agent answer in a private thread has "Turn into a comment" (`reviews.addDraft` with `origin: 'answer'` and the answer text, then opens it for editing).
- Bottom field: asks about the whole pull request with `threads.create` on the first path of the pinned diff in path order (not the grouping order, so a new grouping does not move the questions), `fromLine: null`. It shows every thread without lines on that path, and every thread whose file is no longer in the diff.
- Archive of a review session with drafts asks `Archive this review? Its N draft comments are not sent and will be lost.` first.

- [ ] **Step 1: Failing tests:** a review session shows the Review tab and no Git tab; Accept calls `reviews.updateComment` with `accept`; Reject hides the proposal; Submit sends the chosen event, the body and `view.head`; an `outdated` answer to Submit shows that new commits arrived and refetches `reviews.get`; the count leaves out outdated drafts; own pull request offers only Comment; "Turn into a comment" creates a draft with the answer text; a host thread reply creates a draft with `replyTo`.
- [ ] **Step 2–4.** Then `make check`, and the storybook skill for the story.
- [ ] **Step 5: Commit** `feat(desktop): review a pull request in the review view (#178)`.

### Task 15: Docs

**Files:**

- Modify: `docs/architecture.md` (a "Review sessions" section: fetch and pins, the tables, the poller, Submit), `README.md` if it lists features

- [ ] **Step 1: Write the section in plain English.**
- [ ] **Step 2: Commit** `docs: describe review sessions (#178)`.

## Order

1. #172 (Task 1) merges first.
2. Then in parallel: #173 (Tasks 2 to 5), #174 (Task 6), #177 (Task 12), #178 (Tasks 13 to 15). The app PRs test against mocked requests.
3. #175 (Tasks 7 to 9) after #173 merges.
4. #176 (Tasks 10 and 11) after #175 merges.
