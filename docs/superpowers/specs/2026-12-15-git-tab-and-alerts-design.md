# Git tab, review alerts and a neutral code host layer

Date: 2026-12-15. Status: approved by the owner on 2026-12-16.

The owner agreed on the screens of this design on the boards GitTab and GitAlerts of the sessionhub UI sketch (https://claude.ai/artifact/AVAvdFytcsHpKE1GaEUax8#artboard-GitTab). This document writes down what those boards decided, and adds the parts that a board cannot show: the data, the rules, and the code structure.

## Why

A session opens pull requests and issues, and other people review and comment on them. Today the owner reads that work on GitHub, in a browser, apart from the session that did it. Only the review threads on code reach sessionhub, in the Changes tab. A comment on the pull request as a whole, a merge conflict, a failed check, or a new comment on an issue does not reach it. So the owner keeps a browser tab open and checks it by hand, and the session does not learn about new feedback until the owner tells it.

This work brings the session's pull requests and issues into the app, marks what waits for the owner, and can hand new feedback to the session on its own. The owner then watches one window, and the session can act on a review while the owner is away.

## Goals

1. A Git tab in each session shows the session's pull requests and issues, with their description, conversation, merge conflicts, commits and checks.
2. The owner sees what waits for them at a glance: a pulsing red dot on the Git tab, and a red count on each item.
3. The owner acts from the app: reply, resolve, mark as read, edit the description, ask the session about a thread, or send a thread to the session to fix.
4. With auto-fix on, new feedback goes to the session as it lands. The session fixes it, or hands it back to the owner when it needs a decision.
5. Desktop notifications, with their own sound, tell the owner when something needs them.
6. The code that talks to GitHub sits behind a neutral code host interface. A GitLab or Gitea implementation can come later without a change to the app, the protocol or the agent tools.

## Non-goals

- Merging, closing or reopening a pull request from the app. The Merge row opens the pull request on GitHub.
- Creating issues or pull requests from the app. The session does that with its own tools.
- A GitLab or other implementation. This work only makes room for one.
- Phase and item links (a separate issue), and voice input (issue #64).
- Reviews that the owner starts: approve, request changes, or a new review comment on a line. The owner does these on GitHub.

## Anti-goals

- The app must not post to GitHub without the owner's permission. Pressing "Send to fix" on a thread, or turning auto-fix on, is that permission for the session's reply and resolve on that thread. An answer of the session in a private discussion ("Ask the session") stays private until the owner presses "Post to GitHub".
- Auto-fix must not hide work. Each thread that the session resolves on its own stays marked "Auto-fixed" until the owner reviews it.
- A notification must not fire for something the owner already looks at, and must not repeat for the same item.

## Constraints

- sessionhub stays provider-agnostic. Code outside the GitHub implementation must not name GitHub, and code outside an agent adapter must not depend on one agent (Claude, Codex or Gemini).
- The daemon reaches GitHub only through the `gh` command line tool and its login, as it does today. No token is stored by sessionhub.
- Tests make no network request. They use a fake code host.
- The repository is public. Test data stays synthetic (acme/widgets, test@example.com).
- A daemon and an app of different versions can meet for a short time after an update. Protocol fields that this work adds are optional, as the existing ones are. For the renames of section 1, the daemon sends only the new names, the app reads the old names too, and the daemon accepts the old RPC method name as well as the new one, for one release. (Builder's call.)

## Approaches

Three ways to get the data to the app were considered.

1. Extend the daemon's poll (chosen). The daemon already polls the pull requests of each session every 2 to 15 minutes and keeps them in its store. It reads the new data in the same poll, keeps the owner's read marks in its store, and tells the app what changed. Because the daemon runs without the window, it can hand feedback to the session and raise notifications while the app is closed or the tab is not open. The cost is a larger query and a larger store.
2. The app asks GitHub when the owner opens the tab. This is simpler and always fresh. But nothing watches while the tab is closed, so auto-fix and notifications cannot work. Rejected.
3. Webhooks. Updates would be instant, but a webhook needs a public address or a GitHub App, and sessionhub is a local tool. Rejected.

For the code host layer, two shapes were considered. One interface per feature (threads, issues, checks) gives small interfaces, but a new host must implement many of them and the daemon must wire each one. One `CodeHost` interface per host, with a registry that picks the host from a URL or a remote, keeps the wiring in one place. The second shape is chosen.

## Design

### 1. The code host layer

A code host is a service that holds repositories, pull requests and issues, such as GitHub. A new folder `packages/daemon/src/hosts/` holds the neutral interface, the registry and one folder per implementation. The existing `packages/daemon/src/github/` code moves into `packages/daemon/src/hosts/github/`.

```mermaid
flowchart LR
  App[Desktop app: Git tab, Changes, Settings] -- protocol --> Daemon
  subgraph Daemon
    Poll[ReviewService: poll, store, attention, auto-fix] --> Registry[HostRegistry]
    Threads[ThreadService] --> Registry
    Worktrees[WorktreeService] --> Registry
    Registry --> GitHub[hosts/github: GithubHost via gh]
    Registry -.later.-> GitLab[hosts/gitlab]
  end
  GitHub -- gh api graphql --> GH[(github.com)]
```

The `CodeHost` interface holds what the rest of the daemon needs from a host:

- `id`: a short name, such as `github`.
- `parseUrl(url)`: reads a link to a pull request or an issue of this host into an `ItemRef` (host, repository, kind, number), or returns null.
- `matchRemote(remoteUrl)`: reads a git remote into a repository of this host, or returns null.
- `fetchItems(refs)`: reads the full state of pull requests and issues (section 3), in as few requests as the host allows.
- `findPullRequests(branches)`: the pull requests whose head is a branch (the existing worktree detection).
- `viewer()`: the login of the owner on this host, so that the daemon can tell the owner's comments from other people's.
- `reply(target, body)`, `setResolved(threadRef, resolved)` and `updateDescription(ref, body, expectedUpdatedAt)`: the writes.

The `HostRegistry` holds the implementations and picks one from a URL or a remote. Only the GitHub implementation exists. A link that no host recognizes stays an ordinary link, as today.

Names that say "github" outside `hosts/github/` become neutral:

- The protocol type `GithubThreadRef` becomes `HostThreadRef`, with a `host` field. The thread field `github` becomes `host`. The message author `'github'` becomes `'host'`, and `postedToGithub` becomes `postedToHost`.
- The RPC method `threads.postToGithub` becomes `threads.postToHost`.
- The configuration block `github` becomes `hosts.github`. A configuration file with the old block is still read, as the old `shellColumns` key is.
- The store columns that hold GitHub ids get neutral names in a migration.
- The agent tool schemas accept a pull request link of any registered host for the `pull_request` field.
- The text that the agent receives names the host by its display name ("GitHub review comment by ..."), which the implementation gives.

The app shows the display name of the host on labels such as "Resolve on GitHub" and "Post to GitHub". It does not hold the word itself.

This refactor changes no behavior. It lands first, on its own, so that the Git tab builds on the neutral layer.

### 2. Which items belong to a session

The Git tab of a session lists:

- The pull requests and issues that the session registered with `add_artifact`.
- The pull request of each worktree branch of the session, which the Worktrees tab already detects.
- The issues that these pull requests close or mention.

A parent session also lists the items of its child sessions, as its Overview lists their artifacts. Each item has one owning session: the session that registered it, or the session of the worktree branch. When two sessions registered it, the newer one owns it. Only the owning session gets auto-fix messages, and a notification fires once per entry. A parent shows the counts of its children's items, and its Git tab dot pulses for them. (Builder's call.)

An issue that a pull request only mentions, and that the session did not register, is listed for reading but creates no entries that wait. (Builder's call.) The poll interval stays as configured: 2 minutes while the session is live or a check runs, 15 minutes otherwise. Issues follow the same intervals. A merged or closed item is fetched one more time after the change, and then no longer.

### 3. What the daemon reads per item

For a pull request:

- Title, number, state (open, draft, merged, closed), author, branches, head commit, and the time of the last update.
- The description, as markdown source.
- Review threads on code, as today, with their comments, resolved and outdated state.
- Comments on the pull request as a whole, and review summaries that have a body.
- The review decision, the number of approvals, and the number that the base branch requires.
- Whether the branch can merge cleanly. When it conflicts, the files with conflicts, when the host gives them.
- Commits: message, author and time, newest first, up to 100.
- Checks: name, state and conclusion, as today, plus a link to each check's page.
- The issues that it closes and the issues that it mentions.

For an issue:

- Title, number, state, author, labels, the description and the time of the last update.
- Comments.
- The pull requests that close or mention it.

The daemon renders no markdown. The app renders the description and comments with its existing markdown renderer: headings, lists, task lists, code blocks and links.

### 4. What waits for the owner

An entry waits for the owner when it is one of these:

- A review thread on code that is not resolved, whose last comment is by someone other than the owner or the session.
- A comment by someone other than the owner on a pull request or an issue, which the owner has not marked as read.
- A merge conflict, while auto-fix is off.
- A request of the session for the owner's decision (section 7).

The red count of an item is the number of its entries that wait. The Git tab shows a pulsing red dot while any item of the session has a count above zero. The session list shows the session as wanting the owner, with the existing attention kind `review`.

An entry is Auto-fixed when the session resolved a thread that auto-fix sent to it, without the owner's decision. Auto-fixed entries have their own blue count with a check mark. They stop counting when the owner presses "Looks right" or "Mark all as reviewed". "Reopen" unresolves the thread on GitHub, and it waits for the owner again.

Only entries that appear after an item is first read by this feature wait. Everything that exists on that first read counts as read, so an old pull request does not fill the counts or send old comments to the session. Turning auto-fix on sends only entries that appear after that moment. Entries that already wait stay with the owner, who can send them with Send to fix. (Builder's call.)

Comments by the owner's login count as the owner's or the session's, because the session posts under the owner's login. A plain comment by a bot account (for example a coverage or deploy bot) does not wait. A review thread waits whatever its author, so that a review by Copilot or another review bot does. (Builder's call.)

Read marks and review marks are the owner's, so the daemon keeps them in its store, by item and by comment id. They are not written to GitHub. A comment that is edited after the owner marked it as read waits again.

The merge status shows the first thing that blocks the merge, in this order: conflicts, changes requested, a failed check, missing approvals ("Needs 1 approval"), checks that still run, and then "Ready to merge". The app never shows "can merge" for a pull request that still needs an approval.

### 5. The Git tab

The tab comes after Changes. It holds a list of items on the left and the selected item on the right. The list:

- Is resizable by dragging or with the arrow keys, from 260 to 560 pixels, like the Changes file list.
- Has the filters All, Waits for me, Pull requests and Issues. The filters form one radio group: Left and Right move between them.
- Moves with Up and Down. Each row shows the state icon, the number, the title, the red count and the blue count.

A banner at the top of the item shows a merge conflict (red, or amber while the session resolves it), a merged pull request (purple) or a closed one (red). A pull request header shows a chip for each issue that it closes or mentions. A click opens the issue in the tab, and Shift and a click open it in the browser.

A pull request has the tabs Summary, Conversation, Conflicts (only while there are conflicts), Commits and Checks. An issue has the tabs Summary, Conversation and Pull requests.

Summary opens with an action list. Its first row shows "Waits for you" beside "Auto-fixed". Then come the linked issues, Merge and Checks. Each row says what a click does: "Open them", "Review them", "See the conflicts", "Ask for a review on GitHub", "Merge on GitHub". A row that opens the browser shows an arrow. Under the list, the description is rendered. "Edit description" opens a markdown editor with Save and Cancel. Save sends the text with the update time that the editor started from. When the description changed on the host in the meantime, the save fails, the app says so, and it keeps the owner's text.

Conversation shows the threads nested, with replies indented, as in Changes. Its filters are All, Waits for me and Auto-fixed. Threads that wait have a red border and dot, and Auto-fixed threads have a blue border and dot, in the colors of the Summary. Per thread:

- Resolve and Unresolve for a review thread, Mark as read for a comment.
- A reply box that posts to the host.
- "Open in Changes", for a thread on code while the pull request is open and the session's Changes tab shows its file.
- "Ask the session" and "Send to fix" (section 6).
- On an Auto-fixed thread: Looks right and Reopen.

Conflicts lists the files with conflicts. While auto-fix is on, it shows that the session resolves them. While auto-fix is off, it has "Send to the session to resolve".

Commits lists the commits. Checks lists the checks with their state and a link to each one.

The pull requests tab of an issue lists the pull requests that close or mention it. A click opens one in the tab.

### 6. Ask the session and Send to fix

A comment that is not on code (a comment on the pull request as a whole, a review summary with a body, or an issue comment) is flat on the host. Each one becomes its own sessionhub thread without a path, with the replies posted from the app under it. A reply from the app posts a new comment on the host that quotes the start of the comment it answers. A merge conflict is also an entry with its own id, so that it can go to the session and the session can hand it back with `ask_owner`. The existing `Thread` type gets an optional path and an optional item reference for this. (Builder's call.)


"Ask the session" starts a private discussion about a thread. The owner's question goes to the session with the thread's text. The session answers with `reply_to_comment`, as it answers comments in Changes today. The answers show in a blue box under the thread, visible only in the app. Each answer has "Post to GitHub", which posts it as a reply on the host under the owner's login.

"Send to fix" hands the thread to the session to act on. The session changes the code and answers with `reply_to_comment`. For a thread that was sent to fix, by the owner or by auto-fix, the daemon posts that reply to the host under the owner's login, and `resolved: true` resolves the thread on the host. For a comment that is not on code, which cannot be resolved on the host, `resolved: true` marks it as handled in sessionhub. The daemon records which threads it sent to fix, so it knows a thread as Auto-fixed from its own record, not from the host. In every other case, `reply_to_comment` keeps today's behavior: the reply stays in sessionhub.

The two actions send different text, so that the agent knows what is asked. A question says that the owner asks and the session must not change code unless the owner says so. A fix says to make the change, then answer. Both start with the existing reference `[sessionhub comment N · ...]`. A comment that is not on code has a reference without a path, such as `[sessionhub comment N · pull request 12 conversation]`.

### 7. Auto-fix and the owner's decision

Auto-fix is one setting for the whole app, off by default, as on the GitAlerts board. It is not set per session or per pull request. (Builder's call.) While it is on, the daemon sends each new entry that waits for the owner to the session, as "Send to fix" does, with the owner's instructions after it. Merge conflicts are sent too. They keep showing as conflicts until the branch merges cleanly.

When to send is a setting:

- When the agent waits for input (the default). The daemon holds the entries until the session's agent finishes its turn, then sends them together.
- At once. The text goes into the agent's input as soon as the poll finds it. The agent reads it after its current step.

Auto-fix sends one message per batch, never one message per thread. A batch holds every entry of a session that is due at that moment: in the default mode, all entries that came in while the agent worked; in "At once" mode, all entries that one poll found. The threads and the summary of one review always go in the same message, also when the host returns them over several pages. The message starts with one line that says how many entries it holds and from which pull requests or issues. Then it has one block per entry, each with its own `[sessionhub comment N · ...]` reference and the comment text, so that the agent can answer and resolve each entry by its id. The owner's instructions come once, at the end. A batch that is too long for one input (the builder sets the limit) is split between entries, never inside one, and the parts are sent one after the other.

The owner's instructions are free text in Settings, with a default that tells the agent when to fix and when to ask. They follow each message that auto-fix sends, under the line "The owner's instructions:".

The session needs a way to hand an entry back to the owner. A new sessionhub tool `ask_owner {comment_id, question}` does this. The entry then waits for the owner with the session's question shown on it. It counts in the red count and can raise a notification. Because it is a sessionhub MCP tool, it works the same for every agent.

### 8. Desktop notifications

The desktop app shows the notifications, from its main process, when the daemon tells it about a new entry. The daemon decides which entries notify. The app decides whether to show the notification now.

- Auto-fix off: a notification for each new entry that waits for the owner, and for each `ask_owner` request.
- Auto-fix on: a notification only for an `ask_owner` request, which means the session ran into something it hands back.

Settings: notifications on or off, play a sound or not, a choice of sound with a Play button, and "Not while I look at this session". The sounds ship with the app and are not the system default sound. A click on a notification opens the session's Git tab at the entry. While the app is closed, no notification shows. The entries still wait, and the red dot shows when the app opens.

### 9. Settings

The Settings page gets a section for review alerts:

- What waits for you: review threads, comments by others, merge conflicts, each switchable.
- Tell the session (auto-fix): on or off, when to send, and the instructions with "Reset to the default".
- Desktop notifications: as in section 8.
- A preview of the notification text and of the message that the session receives.

The values live in the configuration file under a new `reviews` block. The host-specific values (poll intervals, enabled) stay in `hosts.github`.

## Errors and edge cases

- The `gh` tool is missing or not logged in: the Git tab shows a short message with the command to log in, and the rest of the app works.
- The host limits the request rate: the poll backs off until the time the host gives, and the tab shows when it last read the data.
- A link to a host that no implementation recognizes: the item shows in Overview as a link only, and not in the Git tab.
- The session's agent does not run when auto-fix wants to send: the entry stays waiting for the owner, and auto-fix sends it when the agent runs again.
- A reply or a description save fails: the app keeps the owner's text and shows the error.
- An entry that auto-fix already sent is not sent again after a restart of the daemon. The store records what it sent.

## Testing

- A fake `CodeHost` drives the daemon tests. The GitHub implementation is tested against recorded GraphQL answers, as `pull-requests.test.ts` does today.
- The refactor of section 1 keeps every existing test green with no change to what the tests assert.
- The waiting rules, the merge status order, the auto-fix timing and the notification rules are tested in the daemon as pure functions where possible.
- The app tests cover the list keys, the filters, the action list, the description editor and the thread actions, with fake data.

## Left to the builder

- The exact GraphQL queries, and how many items go in one request.
- The store schema of read marks, review marks and sent entries.
- The names of the new protocol methods and notification topics, within the naming of the existing ones.
- The default instructions text, which starts from the text on the GitAlerts board.
- The sounds.
