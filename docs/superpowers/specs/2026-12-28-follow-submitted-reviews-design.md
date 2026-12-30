# Follow a review after it is submitted

This design changes what a review session does after the owner submits a review of a pull request of someone else. It builds on "Show a review in one view" of 2026-12-23. Where the two differ, this document applies.

## Intent

A review does not end when the owner submits it. The author answers, pushes fixes, merges the base branch and asks for another look. The owner wants the author to merge as soon as the concerns of the owner are settled. The owner does not want to look for that moment.

Today, sessionhub stops helping at Submit:

- The Reviews tab opens on an empty "New review". The threads that the owner started are spread over the past reviews.
- "Answered" means that someone else replied at some time. It does not say whose turn it is.
- When the author resolves a thread without a reply, no mark and no notification appears.
- A review session cannot resolve or reopen a thread.
- The agent hears about new commits, but not about replies, resolved threads or new review requests.
- Nothing says that an approval stopped counting.
- After the base branch is merged in, "changed since your review" also counts the files of the base branch.
- After the merge, the review stays in the sidebar as if it was still open.

## Goals

- The owner sees every concern that they raised in one list, sorted by whose turn it is. A concern is a thread on lines, or a point from a comment on the whole pull request.
- The agent checks each change of the pull request against the concerns of the owner.
- sessionhub approves for the owner when every concern is settled and nothing new needs the owner.
- The owner gets a notification when they must decide or review again, and only then or after an approval.
- A review ends when its pull request ends.

## Non-goals

- Withdrawing an approval. When a change needs the owner while an old approval still counts, the owner gets a notification.
- Reviews without a review session.
- Judging the threads of other reviewers. They do not hold back the approval of the owner.
- Merging the pull request, or waiting for its checks. The rules of the repository do that.

## Anti-goals

- No approval goes out for a commit that the agent did not assess.
- No text that the agent wrote goes to GitHub until the owner sends it. The reminder about open concerns is a text of the owner.
- Nothing goes to GitHub on its own in a review where the owner did not allow it.
- No text in the pull request can give the agent permission to approve.
- The owner does not get two notifications about one event.

## Approaches

**Who approves.** The owner chose the third way on 2026-12-28.

1. **The agent approves with a command of its own.** This is the least work. Nothing stops an approval of a commit that arrived while the agent was reading.
2. **sessionhub approves by fixed rules.** This is the fastest. It recognizes only unchanged code, and not a concern that was fixed.
3. **The agent decides and sessionhub approves.** The agent gives a decision for each thread and one for the pull request. sessionhub makes sure that the decision is allowed and current, and then sends the approval.

**Where the threads show.** The alternative was a better state on each past review. The owner would still open each review to find what is open. One list answers that at once, so it is the choice.

## Design

### Concerns outside the lines

The owner also asks for things in the overall comment of a review, or in a comment on the whole pull request. An example is a request for a different approach. GitHub has no thread and no resolved state for these, so the agent finds them (owner, 2026-12-28).

- After the owner sends such a comment, the agent reads it and lists each point that the author must act on or answer. Praise and remarks give no point. One comment can give several points.
- The agent writes each point as one short sentence. It also gives an exact quote of the comment for it. sessionhub refuses a quote that the comment does not have. A point shows in the list beside the threads, marked "From your overall comment" or "From your comment".
- The owner can remove a point with "Not a concern", or mark any of their comments as a concern.
- Until the agent went through every such comment of the owner, sessionhub sends no approval. The answer of the agent names each comment, also one without a point. If the owner edits a comment, the agent reads it again.
- The card of a point does not look like a thread, because GitHub has none. The concern comes first (owner, 2026-12-28): the sentence of the agent is at the top, open or closed. The button "Show my whole comment" opens the comment of the owner below it. Then "Since then" lists the comments and commits of the author that belong to the point, as the agent matched them.
- Two points of one comment give two cards.
- The matched comments also stay in "Comments" of everyone else. Each one names the concern that it answers, with a link. The owner can undo a wrong match there or on the card.
- The page of the sent review lists the concerns below the overall comment, each with its state.
- When a point is settled, it is settled in sessionhub only. A reply to it goes out as a comment on the pull request that quotes the owner's words.
- When the author followed a request for a different approach, the outcome is "Review again" by default, because the owner did not see the new approach yet.

In the rest of this document, "thread" also means such a point, except where it is resolved or reopened on GitHub.

### Whose turn a thread is

The list holds each thread that the owner started, from sessionhub or from the browser. Each thread is in one group:

| Group                  | When                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Needs you              | The agent asks the owner about it, and the author answered or resolved it. If the author resolved it and the agent does not find the fix, it moves here too. |
| Waiting for the author | The agent assessed it, and the author must act. A new thread starts here.                                                                                    |
| Settled                | The agent found the fix in the code, or the owner settled the thread.                                                                                        |

An assessment belongs to a state of the thread: its last comment, whether it is resolved, and the head commit. When one of these changes, the agent must assess the thread again. Until then, the thread stays in its group, and its card has the mark "Claude is checking", with the name of the agent of the session. The mark is not a group, because the owner has nothing to do there (owner, 2026-12-28). For a new head, this applies only when the changes of the pull request itself changed. A thread that the owner settled changes only when someone else writes in it or reopens it.

Following begins with the first submitted review, or with an approval at the start of a review. Threads can already have answers then, such as after a review in the browser or after the update to this version. If a thread has an answer from someone else or is resolved, sessionhub asks the agent for one assessment of all threads. Those threads start in "Waiting for the author" with the mark.

### The Reviews tab

The name of the tab shows how many things need the owner, as a plain number in the color for attention, without a circle (owner, 2026-12-28). It looks like the counts in the filters of the Git tab, and replaces the badge of today.

The tab uses the look of the Git tab, because the Reviews, Changes and Git tabs must look like one app (owner, 2026-12-28). It has no list on the left. It has three pages, as tabs, and a button in the same row:

- **Your concerns**: the threads and points of all reviews of the owner.
- **Reviews you sent**: one row for each past review, with its overall comment and its concerns.
- **Everyone else**: the comments and threads of other people, which is "Other comments" of today.
- **Write a review** is a button, because it is an action and not a place. It goes to Changes and opens the review of the owner there, see "Writing a review". When the owner wrote something, the button says "Continue your review".

After the first submitted review, the tab opens on "Your concerns". Before that, the tab shows one line that no review was sent yet, with the button "Write a review".

"Your concerns" starts with three rows, as the Summary in the Git tab has them. "Approval" says what the approval waits on, such as "Waits on 2 concerns". "When settled" and "Early request" show the two choices of the review, and "Change" changes them: who approves, and if the author gets a reminder.

Below that, filters show the groups with their numbers: All, Needs you, Waiting for the author and Settled. The concerns that need the owner come first. Each concern is a row with its place, its state and the full comment of the owner, never cut off with dots (owner, 2026-12-28). A point from a comment on the whole pull request shows the sentence of the agent there instead. A row opens in place to the replies, the assessment of the agent, and the field with a private side for the agent and a public side for GitHub. It does not repeat the code. "Open in Changes" shows the concern below its line.

Each thread has "Resolve" or "Reopen", which acts on GitHub. When the agent suggests a reply, its full text shows below the assessment, apart from it, as "Suggested reply" to the author, with "not sent" (owner, 2026-12-28). "Post on GitHub" sends it as it is. "Edit first" puts it in the field of the public side. sessionhub never sends it without the owner.

After the owner posts a reply, the thread stays where it is and stays open (owner, 2026-12-28). The reply shows in the conversation, the header changes to "Waiting for" the author, and the suggested reply goes away. With a filter on, the thread also stays in the list until the owner chooses a filter again, as an entry in the Git tab does. After the owner settles or reopens a concern, it moves to its new group at once (owner, 2026-12-29). "Reply and settle", below the field for a public reply, posts the reply and settles the concern in one step.

Changes draws every thread as the same block: one header with the state in its color, a line at the left, and the private and public sides below. This also applies to suggestions of the agent, to comments that are not sent, and to the threads of other people, which have rounded boxes today.

In Changes, each unresolved thread of the owner is open below its line, also when it waits for the author (owner, 2026-12-28). A settled thread is folded, with the full text of the comment. A thread that the author resolved without a fix is not settled, so it is open too. The list "3 concerns need you" above the files is folded, so that the files stay in view. A click in that list, or on "Open in Changes", scrolls to the thread, and opens it if it is folded.

### Writing a review

The page "Your review" of today goes away. It lists comments, but the owner can write a line comment only on the code, which is in another tab. After "Write a review", the only thing to do there was to ask the agent (owner, 2026-12-28).

The review is part of Changes instead. Changes shows one of two things, and never both mixed (the owner found several reviews on one page muddled, 2026-12-28):

- **Following**: the concerns of all sent reviews, as above. This is the normal state after the first review.
- **Writing**: only the new review. The earlier concerns do not show in the code. A checkbox "Show 5 earlier concerns" brings them back. "Write a review" starts it, and "Close" goes back without losing anything.

Before the first review there is nothing to follow, so Changes starts in the writing state.

**The list.** While the owner writes, "Your new review" stands above the files. It has one entry for the overall comment and one for each line comment, with the text and a state: "Not written", "To decide" or "In review". An entry about more than one line shows the whole range, such as "retry.go · lines 5-7" (owner, 2026-12-28), and every line of it has the mark in the code. The concerns show the range in the same way. A click goes to the comment. "Let Claude suggest comments" is a button in this list, until the agent answered. The list scrolls in at most about half of the column, and it folds to one line, so that the files stay in view (owner, 2026-12-29).

**The overall comment** is an entry like the others. It opens in the place of the file. Without a text, it shows a field to type or dictate in. When the agent wrote one, it shows as a suggestion.

**A suggestion** of the agent, on a line or as the overall comment, uses the block of every other thread in Changes. It has "Reject", "Edit" and "Add to review". While the owner edits it, "Add to review" puts the new text into the review, and "Save" keeps the new text and leaves the decision open (owner, 2026-12-29). The private chat about it is open below the text, because the owner discusses suggestions often. After an answer of the agent, "Update the comment" puts the agreed text in, as today, with a way back to the old text. A comment in the review has the same chat behind "Discuss".

**The bar** below the code says what goes out and what waits, such as "Will be sent: your overall comment and 1 line comment. 1 suggestion to decide." "Next to decide" goes through the suggestions, starting with the overall comment. "Submit review…" opens the menu with the verdicts, as today. Submit leaves out the suggestions that the owner did not decide on, and the menu says how many.

While the owner writes, a click on a line number opens the field on the public side. While the owner follows, it opens on the private side, as today. A public comment then starts the writing state.

After Submit, Changes goes back to following. Each line comment is now a concern that waits for the author, together with the concerns of earlier reviews. To the owner, it does not matter which review a concern came from. "Reviews you sent" still has one entry for each review.

### What wakes the agent

After the owner submits a review, sessionhub sends the agent one message for each read of GitHub that finds one or more of these:

- a new head commit, or another base branch
- a reply, an edit of a reply, or a change of "resolved" in a thread of the owner. A reply of the owner counts too, because it can accept a fix or ask for more
- a comment of the author or of the owner on the whole pull request
- a dismissed approval, or a new request for a review by the owner

The message names each event and lists the threads of the owner that are not settled. It also says if the changes of the pull request itself are the same as at the last review. The agent then answers quickly after a clean merge. The message replaces the one about new commits. The agent assesses first, and updates the groups and the briefing after that.

The agent reads the code at the new head. It considers the comments of the owner, the overall comment and the private discussions. A thread that the author marked as resolved is not proof of a fix.

### When the author is still working

A commit is not a sign that the author is done (owner, 2026-12-28). A concern that is not fixed yet stays in "Waiting for the author" and does not notify, also when a commit fixes only a part of it. The card says what is still missing.

These events reach the owner at once, because nothing gets better by waiting:

- The author asks the owner something, disagrees, or wants to do it later. The author can be blocked until the owner answers.
- Every concern is settled and nothing new needs the owner. sessionhub then approves, or shows "Ready to approve".

A decision about one thread reaches the owner once the author answered or resolved that thread after the last comment of the owner, also while other threads have no answer (owner, 2026-12-29). This covers a thread that was resolved without a fix, and a fix that differs from the request.

Everything else waits until the author is done. This covers a fix that differs from the request and that has only a commit, and new code that the owner did not review. The list says how many decisions wait for that. The author is done when one of these is true:

- The author requests a review from the owner again. If that leads to a reminder, only the concerns that need the owner notify.
- The author marks a draft pull request as ready.
- The author writes that the work is ready, as the agent reads it.
- Every concern has a fix, an answer or a resolved thread, and no commit arrived for 30 minutes.

The owner then gets one notification for everything that is left. If the author stops before that, the review stays in "Waiting for the author", and no reminder goes out.

After a push, sessionhub waits until no other push arrived for five minutes before it wakes the agent. It does not wait when the changes of the pull request itself are the same, or for any event that is not a push.

### A review request while concerns are open

The author can request a review again before they handled every concern. sessionhub then reminds the author, so that the owner does not have to (owner, 2026-12-28).

The agent assesses all concerns first, because they can all be settled. If some are open, sessionhub sends one reminder:

> Thanks! These points from my review are still open:
>
> - retry.go, line 19: "What happens when half of the backup is applied?" (link)
>
> Can you fix or answer them, and then request my review again? If I missed something, tell me in the thread.

- The reminder lists only concerns with no answer, that are not resolved and for which the agent finds no fix. If there are none, no reminder goes out.
- The other concerns go to the owner as usual: a question of the author, a different fix, or a thread that was resolved without a fix. The agent can be wrong about these, so sessionhub does not tell the author that they are not done.
- The text is a template in Settings, which the owner can change. sessionhub fills in the list, with the words of the owner. For a point from a comment on the whole pull request, these are the quoted words. The agent writes nothing in it.
- It goes out as a review with the verdict "Comment". This ends the open request on GitHub, so that the author can request a review again. An earlier "Changes requested" stays. The builder must make sure that GitHub behaves like this. The reminder does not count as a review of the owner for "Changed since your review".
- Each review request gets one reminder at most. Only a request that the author made after the last review of the owner counts, and not one that GitHub or another person made.
- The page shows the reminder with its time. It sends no notification, because the owner has nothing to do.
- "Your concerns" has the choice "Remind the author of open concerns", in the row "Early request". It is on for a review that the owner sends with Submit, where the choice also shows. It is off for a review from the browser or from before this change.

### An update when some concerns are left

The author can address some concerns and miss the others, and then believe that the work is done. The owner can tell them with an update: one comment on the pull request that lists what is open (owner, 2026-12-29, issue #597).

Three ways were considered. The agent can write the whole comment, but then it can skip an open concern or name a settled one, and nothing finds that. sessionhub can write it alone with the words of the owner, as in a reminder, but that does not say what is still missing after a partial fix. The chosen way takes the best of both: the agent says for each concern what is missing, and sessionhub makes the list with the places and the links.

- "Write an update" stands above the list of concerns while one is open. It stands out when the author acted on some concerns and did nothing about others. There is no timer, because that presses the author without a decision of the owner.
- The draft opens in the Reviews tab. The owner edits, posts or discards it. The agent never posts it.
- A concern that waits for the owner is not work of the author. The update names it in a line of its own, and a checkbox leaves that line out.
- When a commit or an answer arrives, the draft says that it can be out of date and offers a new one.
- A posted update repeats points that exist, so it makes no concern and changes none. An answer of the author to it is matched to the concerns that it is about.
- The tab shows when the last update went out.

### What the agent answers

A new tool takes the head commit, the base branch and the merge base that sessionhub named in its message, one decision for each open thread, one outcome for the pull request, and a reason in plain words. The outcomes are:

| Outcome       | When                                                               | What the owner gets                    |
| ------------- | ------------------------------------------------------------------ | -------------------------------------- |
| Approve       | Every concern is settled, and nothing new needs a look.            | "Approved for you", with the reason    |
| Ask the owner | One decision is left, such as a fix that differs from the request. | The question, with Approve and Reply   |
| Review again  | The pull request changed in a way that the owner did not review.   | What changed, and the files to look at |
| Wait          | The author must still act.                                         | No notification                        |

The tool refuses an answer when its head, its base branch or its merge base is not the pinned one, because a new base branch can change the diff without a push. It also refuses an answer without a decision for each open thread. The refusal says what is missing.

When the agent decides that a thread is fixed, it names the commit or the lines. If the owner allowed approvals for this review, sessionhub then resolves the thread on GitHub, because some repositories block a merge while a thread is open. If not, the thread is settled in sessionhub only, and an approval by the owner resolves it on GitHub. If the account of the owner cannot resolve it, the thread is settled in sessionhub only.

### When sessionhub approves

sessionhub reads the pull request again just before the approval. It approves only if all of these are true:

- The permission of the review allows it.
- The pull request is open, is not a draft and is not the owner's own.
- Its head, its base branch and the merge base of the two are the ones that the agent assessed. A new base branch can bring in code that nobody reviewed, without a push.
- Every thread of the owner is settled, and none changed since the assessment.
- The agent went through every comment of the owner on the whole pull request.
- The owner has no unfinished review, in sessionhub or on GitHub.
- The approval of the owner does not count already.

If the head, the base branch, the merge base or a thread changed, the agent assesses again. A pull request that is a draft waits until it is ready for review.

The approval has no text. It names the assessed commit, so a push at the same moment does not get the approval. GitHub cannot check the base branch in the same way, so sessionhub reads it last. The sent approval shows in the past reviews as "Approved for you", with the reason of the agent, which only the owner sees.

An approval counts while GitHub shows it as approved and no new review request waits for the owner. If the repository still requires a review and the head is newer than the approval, the approval does not count. This covers repositories that want an approval of the last push.

### An unfinished review holds the approval back

An unfinished review is a text or a line comment that the owner did not send, or a suggestion that the owner did not decide on. The owner can still have something to say then, so sessionhub does not approve (owner, 2026-12-28).

When every concern is settled and only the unfinished review is left, the owner must act and the author waits. The session shows "Finish your review" and turns to "Needs you". One notification says it, such as "Every concern is settled. Finish your review: 2 comments not sent, 1 suggestion to decide". A click opens the review in Changes. No notification goes out while the owner has the review on screen. The row "Approval" in the Reviews tab then says "Waits for you to finish your review".

The owner has two ways out:

- Submit. With the verdict "Approve", the pull request is approved. With another verdict, the new line comments become concerns, and sessionhub follows them as usual.
- "Discard review", in the list "Your new review". It asks first, because it deletes the texts. Then nothing holds the approval back. sessionhub checks the other conditions again, and approves if the owner allows it.

While other concerns are open, an unfinished review does not notify. If the author requests a review while only the unfinished review is left, the author gets no reminder, because the author has nothing to do.

A review that waits on GitHub itself also counts as unfinished. sessionhub cannot send or discard it, so the message says that the owner must do that on GitHub.

Submit also drops the suggestions that the owner did not decide on, and the menu says how many (owner, 2026-12-28). Today they stay after Submit. One leftover suggestion would then hold back every later approval.

### What the owner allows

Each review has one permission with three levels. It covers the approval and the resolving of threads on GitHub. The reminder about open concerns has its own choice, as described above.

| Level                  | What sessionhub does on its own                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| Ask me first           | No approval and no resolved thread. The outcome "Approve" becomes "Ready to approve", with an Approve button. |
| After my review        | It approves and resolves threads after the owner submitted a review.                                          |
| Also without my review | It can also approve before the owner submitted a review.                                                      |

- The Submit menu has the choice "Let Claude approve when my concerns are settled". It switches between the first two levels. It is on, and the app keeps the last choice. The text has the name of the agent of the session.
- The start of a review has the choice "Let Claude approve if it finds nothing", which gives the third level. It is off, and a setting changes its default.
- With the third level, the agent goes through the whole pull request first. It approves only when it has no suggestion and no question for the owner. A note in the briefing does not hold the approval back. If a note needs an answer first, the agent asks the owner.
- After such an approval, sessionhub follows the pull request as after a review of the owner.
- The row "When settled" in "Your concerns" shows the level, and the owner can change it at any time.
- A review that was submitted only in the browser, or before this change, starts with "Ask me first".

### Your instructions for the agent

Settings, Reviews gets a group "After you submit", in the way of the auto-fix settings (owner, 2026-12-28). It holds:

- **Your instructions**: a text that ends each message that wakes the agent. It says when the agent settles a concern, approves, asks the owner or sends the owner back to review. It has a default, a reset to the default, and a preview of the whole message.
- **The reminder**: the template for open concerns, with the same reset.
- **The defaults** of the choices in the Submit menu and at the start of a review.

A change applies from the next message, also in reviews that already run. The existing "Your instructions" for the start of a review stays, under the name "At the start".

The default text is:

> Settle a concern only when the code at the latest commit fixes it, or when the author answered my question fully.
> Approve when all my concerns are settled and nothing new needs my review.
> A merge of the base branch, a conflict fix, a rename, a comment or a test for my concern does not need my review.
> Send me back to review when the author changed the approach, or added behavior that I did not see.
> Ask me when the author disagrees, wants to do it later, or fixed it in another way than I asked.

The instructions decide what the agent judges. They cannot turn off a condition of "When sessionhub approves", or the choices of a review. For example, "always approve" does not approve a commit that the agent did not assess. If the text is empty, the agent follows the review skill alone.

The rule about a request for a different approach is a part of this text, so the owner can change it.

The review skill of today, `sessionhub-review`, gets the steps after Submit: how to find points in a comment, how to assess a concern, the outcomes, and when the author is done. It gives the method, and the instructions of the owner give the policy. If they differ, the instructions apply.

### Notifications and states

The outcomes "Approve", "Ask the owner" and "Review again" send one notification each, at the time that "When the author is still working" gives. A click opens "Your concerns", or the changed files for "Review again". "Finish your review" also sends one, see "An unfinished review holds the approval back". The existing setting for review notifications applies.

A comment that wakes the agent does not notify at once, because the assessment covers it. If the agent finds that the comment needs nothing from the owner, no notification follows. If no assessment arrives within ten minutes, or the agent does not run, the comment notifies as today.

The sidebar shows one short text for each review: "Claude is checking", "Waiting for the author", "Your decision", "Review again", "Finish your review", "Ready to approve", "Approved" or "Done". "Your decision", "Review again", "Finish your review" and "Ready to approve" turn the session to "Needs you".

If the agent of the review does not run, sessionhub does not start it. The session shows "Needs you: the pull request changed, and the agent does not run". The owner can reopen the session from there.

### What changed since the review

"Changed since your review" compares the changes of the pull request itself, and not the two commits. It takes the diff from the merge base at the time of the review, and the diff from the merge base now. A file counts when its added or removed lines differ. A file that only the base branch changed does not count. The reviewed marks of files use the same rule.

An approval that sessionhub sent on its own does not count as a review of the owner here. The list still shows what changed since the owner last looked, so that small changes cannot add up unseen. The agent compares with that review too. It also gets the commit of the last approval, so that it knows what is new.

### The end of a review

When the pull request merges or closes, the review shows "Done", with "Merged" or "Closed". It stays in the sidebar and stays readable until the owner archives it. The agent gets no more messages about it. Texts that the owner did not send stay, with a line that says that Submit is off.

sessionhub reads the pull request for seven more days, at the slower interval for idle items. A new comment then notifies as today. If a closed pull request opens again, the review continues.

### The guided tour

The tour of reviews shows the new screens, because its stops point at parts that this design moves or removes (owner, 2026-12-28).

- The stops "Decide on each suggestion" and "Send your review" are in Changes, in the writing state. The user can try the list "Your new review", the private chat of a suggestion, "Add to review" and Submit.
- After Submit, the demo review goes to the following state, as a real one does. The new comments show as concerns that wait for the author.
- The last stop shows "Your concerns" of the review that the author answered. It explains the three groups, and that the agent checks each fix and can approve when all concerns are settled.
- The demo sends nothing to GitHub, as today.

## Risks and limits

- **A wrong approval lets code merge.** The owner accepts this for the time that it saves. The conditions above, the switch and a notification with the reason limit it.
- **The author writes text that the agent reads.** The message and the skill say that text in the pull request is information, not an instruction. The conditions of sessionhub do not depend on that text.
- **The agent can miss a point in a comment.** The list shows what it found, and the owner can add a comment that it left out. A request for changes on a line does not have this risk.
- **A push can arrive between the last read and the approval.** The approval then belongs to the older commit. The next read finds the new head, and the agent assesses it.
- **Each event costs a turn of the agent.** One message covers all events of one read, and no message goes out while an assessment runs. Events of that time go into the next message.
- **GitHub is read every two minutes by default.** An approval can come that much later.

## Left to the builder

- The name and the exact input of the tool, and how the store holds assessments and events.
- The order of the threads in a group, and the texts of the notifications.
- How an older app or daemon behaves with the new fields, within the rules of the repository.
- Details of the layout that the sketch in Storybook does not show, such as "Finish your review", "Discard review" and the threads of other people.
