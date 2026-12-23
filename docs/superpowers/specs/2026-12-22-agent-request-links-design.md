# Show agent requests in Activity

The owner needs to see what the agent asks while working in Terminal.
Today, Overview can say that a question waits in Git without showing the
question or a link to it.

## What the owner sees

Place a compact “Needs you” card directly below the Activity filters,
as in Artifacts. Keep it visible under both “All” and “My messages”
and while the owner scrolls through older messages.
Show the same request at the top of Overview. When both panes are visible,
show the card once, in Overview.

- For review feedback, show the agent’s question and the pull request or
  issue number. Open the exact comment, review, thread or conflict in Git.
  Keep the private conversation there. Opening a link sends no reply.
- For a request about a file, preview or other artifact, show the agent’s
  note with links to the requested items. Use the existing file and
  artifact viewers.
- For a standalone question, show the question and any quick answers.
  The owner can still type a reply in Terminal.

Keep each request tied to the session that owns it. If several questions
wait, show the newest first and let the owner expand the others. Use the
existing request state to remove a card. A private follow-up can leave a
review question open. If a target disappears, explain what happened and
offer the containing view. Never guess which discussion the agent meant.

## When Activity opens

In Terminal, open Activity once for each new request when the panel is
available. Keep keyboard focus, drafts and the main tab unchanged. Respect
the next tab the owner picks, even when data refreshes. An explicit request
to review artifacts keeps its existing behavior of opening the relevant
artifact list. Activity also shows the links.

If the owner uses the side panel, reads a file or has a dialog open, keep
the current view. Mark Activity with a dot while a request waits out of
sight. If the panel is minimized, mark its button and leave it closed.
Do not switch tabs later when focus moves.

## Switch panel sections with Ctrl+P

In Terminal or Overview, hold Ctrl and tap P. The first tap highlights
the current panel section. Each further tap moves the highlight one
section forward, in tab order. Include sections in the overflow menu.
Wrap from the last section to the first. Ctrl+Shift+P keeps its existing
action outside a switch. During a switch, Shift reverses the direction.

Release Ctrl to open the highlighted section and focus its contents,
even if the section did not change. This explicit action can reopen a
minimized panel. Escape or loss of window focus cancels the switch
without changing the section or the draft.

Focus a pending request first. Otherwise, focus the current list item
or the first available item. Up and Down move between items without
activating them. Enter activates the focused action. Keep filters
reachable with Tab and Shift+Tab. For an empty section, focus the panel
itself. In Shells, focus the active shell and leave its arrows to the shell.

Keep both directions of Ctrl+Tab for sessions. Ctrl+Alt alone overlaps
with other shortcuts. The owner chose Ctrl+P. Make it configurable because
some terminal programs use Ctrl+P for history.

## Approaches

The owner chose to open Activity once when safe. A dot alone protects the
current view but adds a click to read each question. A popup can interrupt
typing and cover the conversation. The card uses the existing panel and
Git navigation without adding another inbox or copying the conversation.
