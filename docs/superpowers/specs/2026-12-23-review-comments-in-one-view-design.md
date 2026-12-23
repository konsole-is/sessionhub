# Show a review in one view

This design changes how the owner reviews a pull request of someone else in a review session. It builds on the design of 2026-12-17, "In-app pull request review with a review session". Where the two differ, this document applies.

## Intent

The agent of a review session can propose comments. Today it is hard to decide on them:

- Each proposal is under its line, somewhere in the diff. No view shows them together.
- The overall comment is in a small box in the header, away from the line comments.
- The diff does not mark the lines that a comment is about.
- Resolved GitHub threads stay open and take space.
- To talk about a proposal, the owner copies it into the terminal. The agent cannot change a proposal, so the owner also edits it by hand.
- After Submit, the review disappears from the app. The answers of the author show only in the files, and comments on the whole pull request do not show.
- No notification arrives when the author answers.

The owner wants to read the overall comment and each line comment in one view, with the code that each one is about. The same place then shows what became of the review.

## Goals

- The owner can decide on every proposal, and on the overall comment, without a search through the diff.
- The owner always sees which lines a comment is about.
- The owner can discuss a comment in place, and the agent can update it in place.
- The owner can read each review that they sent on this pull request, with the answers.
- The owner learns about an answer without a visit to GitHub.

## Non-goals

- A history across pull requests. Reviews shows only the pull request of the session.
- Reviews of other people as entries of their own in the list. Other comments holds them.
- A way to resolve or reopen a thread from a sent review.
- Changes to the Git tab, or to sessions that are not review sessions. Shared components can improve for both.

## Anti-goals

- Nothing that the owner did not choose to send goes to GitHub. A discussion with the agent stays private.
- The agent never changes a comment that the owner did not discuss with it.
- Proposals that wait are never lost without a word at Submit.

## Approaches

The owner tried each of these in Storybook.

1. **Better cards in the diff.** It is the smallest change, but the comments stay spread over the files.
2. **A list of comments with the code beside it.** It is compact, but it shows one comment at a time.
3. **One page with every comment under its code.** It is longer, but it reads as the author will read the review. The owner developed this one further, and it is the choice.

The first sketch had a switch between the page and the diff inside one tab. The owner disliked it. The page and the diff are now two tabs.

## Design

### Tabs

A review session has the tabs Terminal, Overview, Changes and Reviews. Changes is the tab that is named "Review" in a review session today. Its name is then the same in every session. Reviews is new.

The Reviews tab shows a count: the proposals to decide plus the new comments. The session in the sidebar of the app names the same thing, for example "4 suggestions to decide".

Suggestions that wait and comments that notify both turn the session to "Needs you". The state ends when the owner decided on the suggestions and opened the comments. While the agent works, the session shows that it works. A question of the agent goes before both. Suggestions do not send a notification of their own.

### The Reviews tab

A list on the left holds these entries, and the selected one shows on the right:

- **Your review**: the review in progress. When it is empty and an earlier review exists, its name is "New review".
- **Your past reviews**: each review that the owner sent, newest first, with its verdict, its time, and the number of comments and resolved comments.
- **From everyone else**: one entry, "Other comments", with everything on the pull request outside the reviews of the owner.

The owner can drag the edge of the list to change its width, as in the other lists of the app. The app keeps the width. The file list in Changes of a review session gets the same handle.

### Your review

The page shows, from top to bottom:

1. **The overall comment**, as formatted Markdown, with Edit and Discuss. It says when the agent wrote it.
2. **The line comments**, in the order of the files and lines. Each one is under its code: the lines that it is about, marked with a colored bar, and a few lines around them. A header names the file and the lines, and "Open in Changes" goes to them.
3. **The request for suggestions**, described below.

A proposal has Accept, Edit, Reject and Discuss. "Accept all" accepts every proposal that is still open. An accepted comment stays open to read, and the owner can still edit, discuss or reject it. A rejected one collapses to a line with Undo, which works until the next Submit. Edit has the microphone, as the other message fields have.

A comment whose code changed is marked "Outdated". Submit does not send it, as today. A draft reply from before this change also shows here, because Submit sends it.

The app keeps the overall comment, also after a restart. These rules apply when something changes:

- An overall comment of the agent that the owner did not edit or discuss works as today. After new commits it goes away, and a newer one of the agent replaces it.
- An overall comment that the owner wrote, edited or discussed stays. After new commits, a line says that the pull request changed since.
- When the agent then proposes another one, it shows under the text of the owner, with "Use this text". It never replaces that text.

### Ask for suggestions

The "Propose" button in the header goes away. When no suggestions were asked for, the page starts with a block, "Let Claude review this pull request". It says that the owner decides on each suggestion and that nothing goes to GitHub before Submit. Its button is "Suggest comments". The name of the agent is the name of the agent of the session.

While the agent reads, the block says so. Later, the block is at the end of the page, with "Suggest more comments". The request then lists the comments that are already in the review, and the ones that the owner rejected, so that the agent does not repeat them. When the agent finds nothing new, the block says that.

### Discuss a comment

Discuss opens a private conversation under a comment, or under the overall comment. It uses the private threads of today, tied to that comment. The agent gets the comment, its lines and the message of the owner.

A new tool lets the agent replace the text of a comment. These rules apply:

- The tool takes only a proposal or a draft of this review, or the overall comment, and only when it has a discussion.
- The agent calls it only after the owner agrees. The "Update the comment" button sends that request, and the owner can also say it in words.
- An update never changes the lines. An accepted comment is a proposal again after an update, so the owner accepts the words that go out.
- The comment then says "Updated by Claude after your discussion". The owner can show the old text and restore it.
- If the owner changed the text since the agent read it, the update is refused and the agent hears why. If the owner has the text open for an edit when the update arrives, the new text shows beside the field, and the owner chooses.

The discussion stays private. After Submit it stays with the sent comment, on the private side of its thread.

### Submit

A bar at the bottom of Changes and of Your review says what is ready, for example "the overall comment and 3 line comments". When proposals wait, it says how many, and that Submit leaves them out. From Changes, "Go through 4" opens Your review.

"Submit review…" opens a menu: Comment, Approve and Request changes. The verdict that the agent proposes is marked "Suggested". At its top, the menu shows the overall comment that goes out, because the owner can open it from Changes without a look at Your review. A choice sends the review at once. On the owner's own pull request, only Comment is available. An approval can go out without text. The other two need the overall comment or a line comment.

After Submit, the app opens the review that went out. Proposals that were not decided stay in Your review. When GitHub refuses the review, the error shows in the bar and nothing changes.

### Sent reviews

A sent review has the layout of Your review. The verdict and the time are beside the overall comment. Each line comment shows Resolved, Answered or "No reply yet", then the answers and "Reply or discuss".

The data comes from GitHub, so a review that the owner sent from the browser also shows. This includes a review without an overall comment, which the app does not read as a review today.

GitHub also makes a review of each direct reply. A review that has only replies does not show in the list, and it does not count as the last review for "changed since your review". If a Submit sends only draft replies, the app opens Other comments.

The code under a comment is the code at the commit of the review. If those lines changed after that, the comment is marked "Outdated". If the commit is gone, the page shows the comment without code and says why.

### Other comments

This entry shows, oldest first. Each one says what it belongs to, for example "on retry.go, line 51":

- the comments on the whole pull request
- the overall comments of other reviewers
- the threads that other reviewers started, each as one line that opens, with "Open in Changes"

The author often answers an overall comment of the owner here, because GitHub has no thread for it. Every comment of another person is then in Other comments or in a sent review, so each new comment has a place to open. The app already reads this data, but a review session does not keep all of it.

### Answer a thread, or discuss it with the agent

"Reply or discuss" on a thread of a sent review, or on a comment in Other comments, opens the control that the Git tab has (owner, 2026-12-23). It has two sides, and it opens on the private one:

- **Claude · Private**: a conversation with the agent of the session about this thread. The agent gets the thread and its lines. Nothing goes to GitHub.
- **GitHub · Public**: a reply that goes to GitHub at once. The field says that everyone on the pull request can see it.

Each side keeps its text while the other one shows. The private conversation stays with the thread. When the agent answers while the public side shows, the private side says "New reply", as in the Git tab. The actions of the Git tab that ask for a fix are absent, because a review session does not change the pull request.

The GitHub threads in Changes get the same control. A reply there then also goes out at once. Today it waits as a draft for the next Submit, and one control with two behaviors is a trap. Drafts of replies that exist at the time of the update still go out with the next Submit.

Other comments also has one field at its end for a new comment on the pull request. That field is public only.

### Comment on lines in Changes

When the owner selects lines in Changes, the form under them has the same control (owner, 2026-12-23). It replaces the buttons "Add draft comment" and "Ask the review session", and it has the microphone.

- **Claude · Private** asks the agent about the lines. The conversation then shows under the lines. "Turn into a comment" still makes a line comment from an answer.
- **GitHub · Public** adds a line comment to the review in progress. It goes out with Submit, and the field says so. A new line comment is part of a review, but an answer to a thread is not, so only the answer goes out at once.

The form opens on the private side, as everywhere. The two sides share one text here, so the owner can write first and then choose. For lines outside the diff, the GitHub side says that GitHub does not take a comment there.

### New comments and notifications

A comment by someone else is new until the owner opens the entry that holds it (owner, 2026-12-23). The counts then clear at once, in the list and on the tab. The "New" mark on the comment itself stays until the owner leaves the entry, the tab or the session. A reply on GitHub from the app also clears its thread, also from Changes. The app keeps this mark after a restart. Comments from before the start of the session are not new. Comments of bots are never new.

These comments send a desktop notification (owner, 2026-12-23):

- an answer in a thread that the owner started, from any person
- a comment that the author of the pull request writes anywhere on it

Comments of other reviewers count as new, but do not notify. Bots do not notify. A review session also turns to "Needs you" only for comments that notify.

One notification covers all the comments that one read of GitHub finds on a pull request. It says who wrote and how many. A click opens the entry with the oldest of them. The desktop draws the popup, as for every notification of the app, and the bell in the app keeps the same message. There is no new popup inside the app. The existing setting for notifications about review feedback applies. Each comment notifies once, also after a restart. A later edit of a comment does not notify.

None of these comments go to the agent on their own. It gets a thread only when the owner discusses it.

### Changes

- The lines of each comment have a colored bar, and the comment under them has the same color. This includes GitHub threads and private threads.
- Each kind of comment has one color, for its bar, its block and its count in the file list. Blue is a comment in the review of the owner. Purple is a private conversation with the agent. Amber is a suggestion to decide.
- Each file in the list shows a count per kind, with its own icon and a tooltip, so that color is not the only difference. A conversation counts until the owner resolves it. A comment counts until Submit. Today the list counts conversations and suggestions, both in amber, and not the comments of the owner.
- A resolved GitHub thread is one line: its author, the start of the text and the number of comments. A click opens it.
- The text of comments shows as formatted Markdown.
- The verdict, the review text and Submit leave the header. The bar at the bottom replaces them.

### The send icon

The triangle in the send button was off center in every message field. The correction is separate from this design and can go out first.

## Risks and limits

- The app stops its reads of a pull request after the merge, except for one read after a restart. A later answer can arrive late or never.
- GitHub reads arrive with a delay, so a notification can come up to one interval late.
- The app reads the last 100 comments and the last 100 reviews of a pull request. Older ones do not show. It reads all threads, so an old thread of the owner can lack its review. Such a thread shows in Other comments.
- A stored review from before this change has no other comments. The next read of GitHub adds it.

## Left to the builder

- How the store holds new marks, sent notifications, the old text of an updated comment, and the tie between a thread and a comment.
- The name and the exact input of the new tool.
- How the page behaves with very many comments, or with a comment on a long range of lines.
- Keyboard movement, within the rules of the design "Keyboard reach everywhere".

The Storybook sketch that this design came from is not in the repository. The real components have stories of their own.
