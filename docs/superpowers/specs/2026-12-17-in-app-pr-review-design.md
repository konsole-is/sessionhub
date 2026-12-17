# In-app pull request review with a review session

## Intent

The owner reviews pull requests of other people on GitHub. Today that review happens in the browser. It has none of the grouping, notes, reviewed marks and line threads that the Changes tab gives to the owner's own sessions. The owner wants to review any pull request inside sessionhub, with an agent beside them. The agent groups the files, answers private questions, and proposes comments. Nothing reaches GitHub until the owner accepts it and submits one review.

This is the standalone part of a larger "shared Projects" design. It works without Projects, also for a pull request whose author does not use sessionhub. The owner wants it as soon as possible.

The sketches are in the sessionhub UI canvas (https://claude.ai/artifact/AVAvdFytcsHpKE1GaEUax8). Three boards apply. ProjectReview shows the review view, and you leave out its project parts. StartReview shows the picker. ProjectSidebar shows the Reviews section. The orange "In-app review" note beside them holds the rules.

## Goals

- A review session is a new session of its own, for one pull request. The sidebar lists review sessions in their own "Reviews" section, apart from the other sessions.
- A "+" next to Reviews opens a picker. The owner picks a repository, then a pull request of it, then Start review. sessionhub starts the review session in its own worktree at the pull request head and opens the review view.
- The review view works like the Changes tab: the files of the pull request in reviewable groups that the review session makes, a note per group or file, reviewed marks, and line threads.
- Line comments are drafts until the owner submits one GitHub review: Approve, Request changes or Comment.
- The owner asks the review session questions about the pull request. They are private. The answer shows under the line that the owner asked about. An answer can become a draft comment.
- A "Propose comments for the whole PR" button makes the review session go through the pull request and leave proposed comments. A proposal goes out only after the owner accepts it, as is or edited. Reject drops it.
- When new commits arrive, the files that changed since the owner's last submitted review show as not reviewed again.

## Non-goals

- Reviews of a branch without a pull request (owner, 2026-12-17). The picker shows only pull requests.
- Projects, and a grouping that the author's agent publishes. The review session always makes the grouping itself.
- Clones made by sessionhub. A pull request of a repository that has no clone on this machine shows in the picker, but it cannot start (see "The picker").
- Code hosts other than GitHub.
- Changes to the pull request. The review session reads. It does not commit or push.

## Anti-goals

Each of these makes the feature a failure:

- A comment, a question or an answer reaches GitHub without an explicit act of the owner. Only Submit review writes to GitHub.
- The review session gets the author's review feedback, CI results, or end-of-turn reminders about files it did not write. The cause is that sessionhub takes the pull request for the session's own work.
- The diff in the review view changes because the review session edited or checked out files in its worktree.
- Claude-only behavior outside the Claude adapter. sessionhub stays provider-agnostic.

## Constraints

- Every way to reach the agent is typed into its terminal, as comments and messages are today. The agent answers through the sessionhub MCP tools. No feature of one agent is used.
- The daemon never writes into the folder of a session except through the existing worktree creation. It fetches with the same safety rules as `fetchFromOrigin`: no program of the repository's configuration runs, and git asks for no password.
- GitHub calls go through `gh`, as the poller does, with the owner's login.
- A review comment on GitHub must point at a line of the pull request diff, at the commit that the review names.

## Approaches

1. A normal session with a different diff base. Its Changes tab diffs the pull request head against the merge base, and gets drafts, proposals and Submit. This needs the least new code. Rejected: much of the daemon treats a session's pull request as the session's own work. Auto-fix, CI results, the end-of-turn reminder and the worktree states all do. Each needs an exception for review sessions, and that is fragile.
2. A separate feature end to end: its own tables, diff code, view, and new tools for the grouping, the answers and the proposals. It is clean, but it repeats the grouping, the threads, the reviewed marks and the file view of the Changes tab. Two copies drift apart. Rejected.
3. A separate review record and a diff over pinned commits, with reuse of what fits. Chosen by the owner (2026-12-17). The daemon stores each review: the pull request, the pinned head, the head of the last submitted review, the drafts and the proposals. The diff reads only pinned commits. The grouping reuses `explain_changes`. The questions reuse the private threads and `reply_to_comment`. One new tool carries the proposals. The view reuses the file list, file view and thread blocks of the Changes tab. One check on the session kind keeps auto-fix, CI results and the reminder away from review sessions.

## Design

### Where the diff comes from

The review session needs a worktree at the pull request head anyway. So the daemon fetches `refs/pull/<n>/head` and the base branch from `origin` of the local clone. It uses the scratch bare repository of `fetchFromOrigin`, which shares the objects of the main checkout. This fetch is a normal fetch, so it brings the file contents. The blob-less mirrors of the Changes tab stay as they are.

The daemon pins two commits: the pull request head, and the merge base of the head and the base branch tip. The review diff runs between them. It never reads the working tree of the review session. The file view reads the new side of a file at the pinned head (`git show <head>:<path>`). It reads the old side at the merge base. It never reads the disk.

### The review record

A new table `reviews` holds one row per review session, with these fields:

- the session id
- the repository: the GitHub slug and the real path of the main checkout
- the pull request: number, URL, title, author, base branch
- `head`, the pinned head commit, and `base`, the pinned merge base
- `reviewedHead`, the commit of the owner's last submitted review on GitHub, from the browser or from sessionhub, null before the first

`Session` in the protocol gains an optional `review` field. It holds the slug, the number, the title and the author. The sidebar uses it to split review sessions from the others. It is null or missing for every other session.

A new table `review_comments` holds the drafts and the proposals together. Each row has the session, the path, and `fromLine` and `toLine` on the new side. It also has the body, `origin` (`you`, `answer` or `agent`), the head it was written at, and timestamps. Its `state` is one of `proposed`, `draft`, `rejected` and `submitted`. Accept turns a proposal into a draft. Edit changes the body and then accepts. Reject sets `rejected`, and the view hides it. Submit sets `submitted` on each draft that it sends.

### Start a review

A new request, `reviews.start { repo, number }`, starts a review. `repo` is the real path of a main checkout from `repositories.list`. The daemon runs these steps:

1. If a live review session for the same pull request exists, it returns that session. The app opens it, and starts no second one.
2. It fetches the pull request head and the base branch, as above. If the fetch fails, the request fails with a clear error.
3. It creates the session worktree with the existing `createSessionWorktree`. A new option makes the worktree start at a given commit, the pull request head, in place of `origin/<default branch>`. The branch is `session/<id>`, as for other sessions. So the existing pre-push hook refuses a push, and archiving removes the worktree by the existing rules.
4. It stores the session and the review record. Then it starts the owner's default agent with a start prompt. The start prompt lives in `packages/protocol` beside the other message texts. It says that this is a review session for the pull request, and that the session reads and does not change files. It explains the review messages below. It asks the session to group the files with `explain_changes` first.

### The review session's work

- The grouping: the session calls `explain_changes` for the files of the pull request, in its worktree root. The review view shows these groups. Files that no group covers show under "Not explained", as in the Changes tab.
- Questions: the owner selects lines and asks. That creates a private thread on the worktree root, path and lines, as `threads.create` does today. The daemon types it into the agent, and the agent answers with `reply_to_comment`. The answer shows under the lines. "Turn into a comment" creates a draft with the answer text, which the owner can edit. "Ask more" replies in the thread.
- Proposals: a new MCP tool, `propose_review_comments { comments: [{ path, from_line?, line, body }] }`, carries them. It works only in a review session, and refuses other sessions with a plain error. It refuses a comment whose lines are not in the pull request diff at the pinned head. Its answer names those comments, so that the agent can fix them. Each accepted comment becomes a row with state `proposed`. A call adds to the earlier proposals and does not replace them.
- "Propose comments for the whole PR" types a review message into the agent, such as `[sessionhub review · propose comments for owner/repo #171]`. The message carries a short order to go through the pull request and call `propose_review_comments`. After the first run, the button reads "Propose again".

### New commits

The poller reads the pull request of each live review, in the same GraphQL batches as the tracked pull requests. The review does not become a tracked artifact of the session. The daemon acts on two events: a new head commit, and a merge or close of the pull request.

When the head changes, the daemon fetches the new head and pins it with its merge base. It clears the reviewed marks of the files whose content differs between the old and the new head. It types a review message into the agent with the old and the new head. The message asks the agent to move its worktree to the new head (`git checkout --detach <new head>`) and to call `explain_changes` again. Drafts, proposals and private threads stay, and they follow their code (builder's call, from the builder check). Each row keeps the head it was written at. The daemon maps its lines through the diff from that head to the new head. A row whose lines map to the same code moves to the new line numbers. A row whose lines changed or went away shows as outdated. Submit does not send an outdated draft until the owner moves or deletes it. So a push that adds lines above a draft never sends the draft to the wrong line.

A push can land while the review session writes proposals. So `propose_review_comments` checks each comment against the diff at the head of the session's worktree. That is the head the session read, which can be older than the newest pinned head. It stores that head with the comment, and the mapping above moves the comment to the newest head (builder's call).

"Changed since your review" diffs the commit of the owner's last review against the current head (owner, 2026-12-17). GitHub records the commit of each review, so the poller reads the commit of the owner's newest submitted review into `reviewedHead`. This also counts a review that the owner sent from the browser. The daemon fetches that commit. The view marks each file that differs between `reviewedHead` and the current head as "changed since your review". The file list can filter to them. A force push can remove the commit from GitHub. If the fetch fails, every file shows as not reviewed, and the view says why.

### Threads of other reviewers

The poller also reads the existing review threads of the pull request: the comments of other reviewers and the owner's earlier ones. The view shows each one under its line, as in the Git tab, with its resolved and outdated state (owner, 2026-12-17). The "Propose comments" order tells the review session about them, so that it does not propose the same point again.

The owner can reply to such a thread (owner, 2026-12-17). A reply is a draft, like a line comment, and goes out with Submit as part of the one review. So nothing reaches GitHub before Submit.

When the pull request merges or closes, the view says so and turns off Submit. The owner archives the session.

### The review view

When the owner opens a review session, the main panel shows the review view in place of the Changes tab. The Git tab is hidden for review sessions. The agent terminal stays, as in any session.

- The header shows "Review #171 title", the author, the pinned head, and the number of changes and files. On the right it has the Propose button, the verdict select (Approve, Request changes, Comment), and "Submit review · N comments".
- On the left is the file list of the Changes tab (`FileNav`), with the groups, notes and reviewed marks. A file with open proposals shows their count.
- On the right is the file view of the Changes tab (`FileView`, `ThreadBlock`) over the review diff. Under a line it shows three kinds of block, as in the ProjectReview board. The owner's private threads are marked "Private to you". The drafts have a blue border. The proposals have a dashed orange border, with Accept, Edit and Reject.
- At the bottom, a field asks the review session about the whole pull request. The builder picks how the thread model holds such a question: a thread without lines on a file, or a thread on the pull request.
- A line comment that the owner writes directly becomes a draft, not a thread to the agent. The line form offers both actions: "Add draft comment" and "Ask the review session".

### Submit

A new request, `reviews.submit { sessionId, event, body }`, sends one GitHub review with the `addPullRequestReview` GraphQL mutation. Its fields are these:

- `commitOID` is the pinned head.
- `event` is APPROVE, REQUEST_CHANGES or COMMENT.
- `body` is the optional review text.
- Each draft that is not outdated becomes one entry of `threads`: path, line, startLine for a range, and side RIGHT.

A draft reply to an existing thread cannot go into `threads`. So when there are draft replies, Submit runs three steps. It creates the review as pending. It adds each reply with `addPullRequestReviewThreadReply` and the id of the pending review. Then it submits the review with the event. If a step fails, Submit deletes the pending review, so that GitHub keeps no half review.

On success, the drafts become `submitted`, and `reviewedHead` becomes the pinned head. On failure nothing changes, and the view shows the GitHub error. The private threads and the rejected proposals never go to GitHub.

GitHub refuses Approve and Request changes on the owner's own pull request. For such a pull request, the view offers only Comment.

GitHub also refuses a new review while the owner has a pending review on the pull request, for example one started in the browser. Submit then stops and changes nothing (owner, 2026-12-17). The view tells the owner to submit or discard the pending review on GitHub first. sessionhub never adds drafts to a pending review that it did not create.

### Kept away from review sessions

One helper, `isReviewSession(session)`, drives these checks:

- Auto-fix and the CI results sender skip review sessions.
- The end-of-turn reminder does not ask a review session to explain, link tests or report coverage for the files of its worktree. It still asks for `end_turn`.
- The worktree list shows a review worktree as "Review of #171". It is safe to remove once the review session is archived.
- The poller does not add the pull request as an artifact of the review session.

### The picker

A new request, `reviews.candidates`, returns two lists:

- The open pull requests of each repository of `repositories.list` whose `origin` is on github.com. Each has the number, title, author, head and base branch, draft state, and whether a review is requested from the owner.
- The open pull requests on GitHub that request a review from the owner (`review-requested:@me`). These include repositories that are not in that list.

The picker follows the StartReview board, without the Branches toggle. The repositories are on the left, with "Requested from you" on top. The pull requests of the chosen repository are on the right, with an "Asked of you" badge.

A pull request whose repository has no clone on this machine shows greyed out (owner, 2026-12-17). It carries the line "Clone owner/repo on this machine to review it", and Start review stays off for it. A clone in a folder that the launcher scans makes it reviewable.

### Archiving

If a review session has unsent drafts, archiving asks the owner first, because the drafts are lost. Then it archives as for any session, and removes the worktree by the existing rules.

## Left to the builder

- The look, within the boards ProjectReview, StartReview and ProjectSidebar.
- The words of the start prompt and of the review messages, in plain English, in `packages/protocol`.
- How the view shows an outdated draft, and how the owner moves it.
- How the thread model holds a question about the whole pull request.
- The split of the work into pull requests.
