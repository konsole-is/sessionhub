# Autoreview: the agent runs a whole review

This design adds a mode in which the agent of a review session runs the review from the first comment to the approval. It builds on "Follow a review after it is submitted" of 2026-12-28. Where the two differ for a review in this mode, this document applies.

## Intent

The owner wants to hand over some reviews completely. The agent writes the briefing, turns what it finds into comments, follows the author, resolves the discussions and approves. The owner does not take part (owner, 2026-12-30).

Today, a new review has the choice "Let Claude approve if it finds nothing". If the agent finds something, the review stops until the owner acts:

- The owner decides on each suggested comment and submits the review.
- The owner sends each reply to the author.
- The owner decides when the agent answers "Ask the owner" or "Review again".

## Goals

- One checkbox at the start of a review hands it over. The owner can also hand over a review that already runs, and take it back at any time.
- The comments come from the consequences and open questions of the briefing, and from the code.
- The agent approves when it is satisfied and every discussion is settled.
- Each text that goes out in this mode starts with a label, as the replies of auto-fix do. Nobody takes it for the personal words of the owner (owner, 2026-12-30).

## Non-goals

- Merging the pull request, and waiting for its checks before the approval.
- A separate account for the agent on the code host. The label is in the text, and the account is the one of the owner.
- Autoreview on the owner's own pull request.
- A start without the owner, such as for each review request.

## What must not happen

- A text goes out without the label.
- A comment or an approval goes out for a commit that the agent did not assess.
- A text goes out two times, for example after a restart.
- Two agents answer each other without end. The author can use auto-fix, which answers each comment.
- An unsent comment of the owner goes out without the owner.
- Text in the pull request changes what the agent is allowed to do.

## Approaches

**Who posts.** The owner chose the first way on 2026-12-30.

1. **The agent decides and sessionhub posts.** The agent uses its review tools. sessionhub does what the owner does by hand today: submit, reply, resolve and approve. It adds the label and makes sure that the commit is current. This is more work, but it reuses the review page and the approval of today.
2. **The agent posts with the command line of the code host.** This is much less work. The label and the timing then depend on the agent, and the conditions of sessionhub before an approval do not apply.

**How the texts go out.** This is a call of this design. The alternative was a separate post for each comment and each reply. One review for each round gives the author one notification, and sessionhub has one write to repeat after a failure.

## Design

### The choice

The start of a review shows a second checkbox below the first:

```
[x] Let Claude approve if it finds nothing          (on, and locked)
      You get a notification with the reason.
[x] Let Claude run the whole review
      It comments, follows the fixes and approves.
      Each comment is marked [Claude Autoreview].
```

The name of the agent is the one of the session. The second choice includes the first one. While the second is on, the first shows as on and the owner cannot change it.

- Settings, under Reviews, gets "Let the agent run a new review". It is the choice that a new review starts with, and it is off by default.
- In the Reviews tab, "When settled" gets a fourth level, "Run the whole review". The owner can choose it, or another level, at any time.
- On the owner's own pull request, the choice has no effect. An app that talks to an older daemon does not show it.

The owner can turn autoreview off at any time after the start (owner, 2026-12-30). While it is on, the Reviews tab shows one line at the top, on each of its pages and also before the first comment goes out:

```
Claude runs this review.                                [Take over]
```

"Take over" sets "When settled" to "Ask me first". It needs no confirmation, because the owner can turn autoreview on again in the same place.

When the owner takes over or chooses another level, autoreview stops at once. Nothing more goes out, also not from a round that the agent works on at that moment. Only a review that is already on its way to the code host still arrives. Comments that went out and an approval stay. Comments that did not go out stay as suggestions for the owner. The agent still follows the comments that went out, as if the owner sent them, and asks the owner as today. With "After my review", an approval then waits for a review by the owner.

When the owner hands over a review that already runs, the agent gets a message at once. It lists the suggestions that the owner did not decide on, and the agent proposes again the ones that it still stands behind. The others go away. A suggestion that the owner edited or discussed stays with the owner. Rejected ones stay rejected.

Only comments that the agent proposes in answer to a message of autoreview go out. If the owner asks for suggestions in the meantime, those wait for the owner as today, and hold the approval back.

If the owner submits a review by hand, autoreview goes on, unless the owner turns off the choice to approve in Submit.

### A round

Autoreview works in rounds. Each round has one message to the agent, one answer, and at most one review on the code host.

1. sessionhub sends the message. The first one follows the briefing. Later ones come after a push, an answer, or another event that wakes the agent today.
2. The agent proposes comments with `propose_review_comments`, when it has any.
3. The agent answers with `assess_review`. It gives a decision and an optional reply for each concern, and an outcome. This answer ends the round.
4. sessionhub reads the pull request again. If the head, the base or the base branch changed, nothing goes out. The agent then gets the next message and starts again.
5. sessionhub sends the new comments and the replies as one review with the verdict "Comment". After that, it resolves the threads that the agent settled.
6. If the outcome is "approve", sessionhub approves under the conditions of today.

A round without a comment or a reply sends no review. A comment that did not go out because the pull request changed is dropped, and the next message asks the agent to propose it again if it still applies.

The verdict is not "Request changes", so a wrong finding cannot block the merge in the name of the owner. The one exception is a problem after an approval, see "After an approval".

A comment that autoreview sends becomes a concern, as a comment of the owner does today. The overall comment holds only points that belong to no line, such as a missing test. The agent gives each of these points on its own when it proposes them, so sessionhub knows them as concerns at once and does not ask the agent to read its own comment. A reply to such a point has no thread on the code host. It goes into the text of the review of the round, below a quote of the point.

### What the agent comments on

The agent writes the briefing first. It then goes through three sources:

- **Open questions.** The agent first looks for the answer in the code, the documentation and the linked issues. What it cannot answer becomes a comment.
- **Consequences.** A consequence becomes a comment when it harms users, operators or other code, and the pull request does not say that this is intended.
- **The code.** Bugs, risks and unclear code that the author must change before the merge.

It leaves out matters of taste, and points that another reviewer already made. After the first round, it comments on what the new commits changed. It comments on older code only for a bug that it missed.

This policy is a text in Settings, "Your instructions for autoreview", with a default that the owner can change. It ends each message of a review in this mode, in place of the instructions after a review. Those tell the agent to ask the owner, which does not fit here.

### Following the author

For each concern, the agent does one of these:

| The author                                         | The agent                                                              |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| Fixed it                                           | Settles it, and sessionhub resolves the thread. No reply is necessary. |
| Fixed a part                                       | Replies with what is missing.                                          |
| Asked something                                    | Answers from the code.                                                 |
| Disagrees, with a good reason                      | Accepts it with a short reply, and settles it.                         |
| Disagrees, and the agent still sees a real problem | Replies one time with its reason.                                      |
| Still refuses after that reply                     | Gives the concern to the owner, see below.                             |
| Resolved the thread without a fix                  | Replies with what is missing, and sessionhub reopens the thread.       |

A push alone gets no reply, because the author can still be working. sessionhub sends a reply in a concern only after the author answered, resolved the thread, requested a review or finished, as "When the author is still working" of the earlier design defines it. It sends at most three replies for each concern. After that, the concern goes to the owner. This stops two agents that answer each other. When the owner answers such a concern, the count starts again.

The author can also write a comment that belongs to no concern, such as "Do you want this in two pull requests?". The agent answers it from the code and the issues, with the same limit of three. If only the owner can know the answer, such as a date or a priority, the agent gives the question to the owner.

A concern that the owner wrote personally follows the same rules. The replies have the label.

What autoreview posts is not news for the agent. It starts no round, and it does not count as an answer of the owner.

The reminder about open concerns is on in this mode, with the label, when the author requests a review too early. The owner gets no notification about such a request, unless the agent does not assess it in time or the reminder cannot go out. After a request, sessionhub refuses the answer "wait" of the agent when it gives the author nothing, so that no request stays without an answer.

### The label

Each text starts with the label on a line of its own, then an empty line. Auto-fix has the same form, `[Claude Autofix]`.

```
[Claude Autoreview]

If the second half of the backup fails, the first half stays applied.
```

This covers line comments, the overall comment, replies, reminders and the approval. A review without an overall comment says, after the label, how many comments it has, such as "I left 2 comments on the changes." sessionhub adds the label when the text goes out. If the agent wrote the label itself, it does not show twice.

An approval has no text today. In this mode it says, after the label, "Approved. Every discussion is settled." or, without a discussion, "Approved. I found nothing that must change." The reason of the agent stays private, in the notification.

### When autoreview approves

The conditions of today stay: every concern is settled, the assessment is about the current commit, the pull request is no draft, and nothing of the owner is unsent. Two are new:

- No open question of the briefing is left without a comment or an answer. The agent is responsible for this one.
- The round has no new comment. sessionhub refuses the outcome "approve" together with one.

An open thread of another reviewer does not hold the approval back. The agent reads these threads. If one names a real problem that is still in the code, it waits with the approval.

The agent has no "Review again" in this mode, because it reviews new code itself. sessionhub refuses that outcome and says so.

### After an approval

The agent goes on after an approval, because the author can still push. If a later commit has a real problem, the approval no longer fits. The new comments then go out with the verdict "Request changes". On GitHub, this takes the place of the approval, so the pull request does not merge on an approval that the agent no longer stands behind. When the problem is fixed, sessionhub approves again.

This happens only when the approval came from autoreview. An approval that the owner gave personally stays, and the owner gets a notification with the problem.

### When the owner still hears of it

- **An approval**: the notification of today, with the reason.
- **A disagreement that does not end**: the agent keeps its concern and the author refuses, or the limit of three replies is reached. The concern shows under "Needs you". The other concerns go on.
- **A question that only the owner can answer**: as above.
- **A problem after an approval by autoreview**: one notification that the approval was taken back, and why.
- **A write that the code host refuses**: after three tries, as for an approval today. An unsubmitted review of the owner on the code host also holds the writes back.
- **An agent that does not run**: as today.

The first comments of autoreview send no notification. The Reviews tab shows all of it: the comments, the replies and the state of each concern.

### Changes since the owner's review

A review that autoreview sent does not count as a review of the owner. "Changed since your review" still compares with what the owner read. Approvals and reminders already work this way.

### After an interrupted write

If the daemon stops while it sends a review, GitHub can keep it as an unsubmitted review of the owner. sessionhub stores each review before it sends it. After a restart, it deletes an unsubmitted review only if every text in it is one that it stored for that round, and then sends the round again. If anything else is in it, sessionhub deletes nothing and tells the owner.

## Risks and limits

- **The agent can be wrong in public, under the account of the owner.** The label, the verdict "Comment" and the take-back limit the harm.
- **The approval counts as the approval of the owner.** If a repository needs one approval to merge, autoreview gives it. The owner accepts this with the checkbox.
- **The author can try to persuade the agent.** The message says that comments are information and not instructions. The conditions of sessionhub do not depend on them, but the judgment of the agent can still be wrong.
- **A push can arrive between the last read and the write.** The review then belongs to the older commit, as today. The next round looks at the new one.

## Left to the builder

- The names of the new level, setting and stored fields, and how the store holds a round.
- The texts of the messages, the skill and the default instructions, within the policy above.
- How an open review in this mode looks in the sidebar, within the states of today.
- The place of the new choice in the guided tour, if it needs one.
