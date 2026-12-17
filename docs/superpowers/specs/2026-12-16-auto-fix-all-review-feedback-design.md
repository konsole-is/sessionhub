# Auto-fix: send all review feedback, bot reviews included

## Intent

The owner wants auto-fix to replace the Copilot review loop skill. GitHub's review-on-push ruleset triggers each review, and auto-fix sends what the review says to the session. Today auto-fix leaves out everything a bot writes outside a review thread. `waitingEntries` skips the body of every bot review and every plain bot comment. So the agent never sees the text of a Copilot review, and that text holds the findings that Copilot suppressed, in its `Suppressed comments (N)` block.

The agent must see all review feedback on its pull request. A review goes to the agent as one whole: its text and all of its threads. If the review has no text, its threads still go as one whole.

## Goals

- A review by a bot waits for the owner, and auto-fix sends it, the same as a review by a person.
- A plain comment by a bot does not wait, unless its author is on a list that the owner keeps: `reviews.waitingBots`, empty by default. Settings shows it under "What waits for you" as "Bots whose comments wait".
- Auto-fix sends a review as one entry: the review text first, then each thread of the review that waits, under it. A thread without a review and a plain comment stay entries of their own.
- Each entry and each thread in the message keeps its own `[sessionhub comment N ...]` reference, so the agent answers each one with `reply_to_comment`.
- The Conversation view of the Git tab marks each post that a bot wrote. A "bot" badge shows next to the author of the comment, review or thread reply. A plain bot comment that does not wait still shows there, with the badge.

## Non-goals

- Requesting a review from Copilot or another reviewer. The owner relies on review-on-push.
- A list of known bot names. The kind of post decides: a review or a plain comment.
- Telling a review that found nothing apart from one that found something. Copilot's review on a push where it found nothing still goes to the agent, which answers that nothing needs a fix.
- The Settings redesign. It comes in its own piece of work, and it moves the new list to the Git section.

## Constraints

- sessionhub stays provider-agnostic. The rule uses reviews and plain comments, which other code hosts also have. Nothing names Copilot.
- A plain bot comment can wait because its author is on the list. Then it waits again after each edit by the bot. The same rule applies to a comment by a person.
- Bot reviews did not wait before this change, so the owner never read the ones already on open pull requests. A bot review submitted before the daemon first runs this release does not wait. Without this rule, an update would make all of them wait, and auto-fix would send them all.
- The turn-on of auto-fix still skips what waits at that moment, including bot reviews that wait only because of this change.

## Approaches

1. Detect the kind of post. A bot review waits, a plain bot comment does not, and a list of logins adds a bot's comments back. Chosen. Review bots such as Copilot and CodeRabbit post reviews. Automation bots such as coverage or deploy bots post one plain comment and edit it on each push. This approach needs no list of bot names.
2. Send every bot post. Rejected. An automation bot edits its comment on each push, and each edit then costs the agent a turn.
3. Send only bot posts that hold review findings, such as a suppressed block. Rejected: it depends on the format of one bot, and the owner wants each review as a whole.

## Design

For each thread, the GitHub adapter reads the review of the first comment. It records the id as `reviewId` on `HostReviewThread`. The value is null for a thread without a review. The adapter still drops a review without text, as today. Its threads carry its id, and the first comment of each thread carries its author.

`waitingEntries` lets a bot review wait like any review. If the login of its author is on `reviews.waitingBots`, a plain bot comment waits. Otherwise it does not. The comparison ignores case.

When auto-fix builds its message, it puts each waiting thread under the waiting review that its `reviewId` names. A review that does not wait, for example one the owner read, does not pull its threads in: those threads go as entries of their own. Threads that share the id of a review without text go together under a heading line that names the author of their first comment.

A grouped block tells the agent how to answer each part. The agent answers each `[sessionhub comment N]` reference with `reply_to_comment` and comment id N. An answer to a thread goes into that thread on the code host, and `resolved: true` resolves it there. An answer to the review text goes on the pull request as a new comment that quotes the review, because a review text cannot hold replies. This is how `reply_to_comment` posts today. If a part needs the owner's decision, the agent calls `ask_owner` with that comment id. The block says this in two lines after its heading.

## Left to the builder

- The look of the bot badge.
- How the list field in Settings is edited. One login per line in a text box is enough.
