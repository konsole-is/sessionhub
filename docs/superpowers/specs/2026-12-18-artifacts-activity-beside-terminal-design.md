# Artifacts and activity beside the agent terminal

## Intent

The owner works in the Terminal tab and wants three things there. They want to see the artifacts and the activity of the session without a switch to the Overview. They want the agent to show them the artifacts that matter now. They want to go back to a message that they sent earlier, because an old part of a conversation is hard to find by hand.

## Goals

- The side column of the Terminal tab has the tabs Phases, Artifacts, Activity and Shells.
- The agent can name artifacts for the owner to look at. The column then opens Artifacts and marks them.
- A click on a message of the owner in Activity scrolls the agent terminal to that message.

## Non-goals

- No copy of the conversation in the app. The owner rejected a version that shows the turn in the column.
- No jump from other activity, such as "Added Retry plan". Only the messages of the owner are links.
- No change to the main tabs of a session. A request of the agent never moves the owner from Changes or Git to the Terminal.

## Anti-goals

- A request of the agent must not take the keyboard focus from the terminal.
- A jump must not change or send the draft in the input box of the agent.
- A jump must not stop at the wrong message. If it is not sure, it says that it did not find the message.

## Approaches to the jump

1. Scroll the agent terminal. Picked by the owner. Claude Code draws on the second screen of the terminal and keeps its own history, so the app sends Page Up to the agent and reads the screen until the message shows.
2. Show the turn in the column, from the saved conversation file. Rejected by the owner: they want the session itself at that place.
3. Scroll the history of xterm.js. Not possible for Claude Code, because the second screen has no history. It fits an agent that prints to the first screen.

A test on 2026-12-18 with Claude Code 2.1.352 and a conversation of 120 messages reached the right message in 6 of 6 tries. It took 0.3 seconds for the message before the last one, 1.4 seconds for 20 messages back and 7 seconds for the first message. A draft in the input box stayed.

A second test on the same day used xterm.js 6.0.0, the terminal of the app, with code, tables, emoji, wide characters and long lines. It compared the text and the style of every cell.

- With correct emoji widths, the screen after each of 5 jumps was the same as after a full redraw. Back at the bottom, only the blinking cursor of Claude Code was different.
- While Claude Code wrote an answer, two jumps reached their message, and the view stayed there as new text came. The finished answer was complete and in order.
- After `/compact` in a running session, the older messages were still there, and two jumps reached them.
- With the emoji widths that the app uses today, a row with an emoji gets wrong letters, such as "whith" for "with". The mouse wheel alone causes the same damage, so this fault is in the app now.

The tests did not cover a compacted conversation that is resumed later, or another agent.

## Design

The look follows the sketch that the owner approved. The stories `Terminal/Side column` show it.

### The tabs

- Artifacts uses the `Artifacts` component of the Overview. Activity moves out of `Overview.tsx` into a component that both places use.
- The shells stay mounted when another tab shows, as today.
- A tab with nothing in it does not show. The column shows when the session has phases, artifacts or shells. Activity shows whenever the column shows, but it does not open the column, because every session has activity.
- Until the owner chooses a tab, the column shows the shells, else the phases, else the artifacts. A shell that opens still shows the shells.
- The shortcut that switches between the phases and the shells, `Mod+Shift+P`, now goes to the next tab.

### The request of the agent

- A new MCP tool, `show_artifacts`, takes one or more artifacts and an optional note. The agent names an artifact by the URL or the path that it gave to `add_artifact`. An unknown artifact is an error that names it.
- The daemon keeps one request for each session. A new request replaces the old one. The owner can end it with Mark as read. Each requested link the owner clicks shows an Opened badge for that request.
- The column opens Artifacts once for each request. The note sits under the filters and above the list. The artifacts have the accent mark, and the first one scrolls into view. A filter that hides one of them gives way, as it does for a phase link.
- If the keyboard focus is in the column, such as in a shell, the column stays at its tab and only the dot shows. To hide that shell would take the focus from it.
- Activity is the exception, because its content is not a place to type. A request that one tab can show replaces Activity, also when Activity has the focus. It also replaces Activity when the last question or permission prompt beside it is gone. Activity shows the request only together with a prompt, or when its items are in both Artifacts and Repositories.
- If the owner goes to another tab, a dot on Artifacts says that the request is still there.
- If the owner looks at another session or tab, the request waits and shows when they open the Terminal tab. The Overview shows the same note and marks. It opens its Artifacts tab once for each request, with the same rule for the focus.
- The instructions and the sessionhub skill tell the agent to use the tool only when the owner must look at something in this turn.

### The activity

- Messages of the owner stand out and are buttons. Other entries are dim text. A filter shows "All" or "My messages".
- The daemon stores a message as a message, not only as the text "You asked: ...". Old entries with that text count as messages. A message that sessionhub types, and a notice that Claude Code sends itself about a background task, do not count.
- Today a session keeps 200 entries and the app gets the newest 50. The messages of the owner get their own limit, 500 for each session, and the app gets all of them.

### The jump

- It runs in the app, because the app has the screen of the terminal. It goes to the bottom, then up page by page, until the message shows. Then it puts the message near the top and marks its row in Activity.
- "Back to the latest" goes to the bottom of the conversation.
- It compares the start of the message without spaces and line breaks, because the terminal wraps lines. The short copy of a message that Claude Code keeps on the top row does not count as a match.
- If the owner sent the same text more than once, the jump counts the matches from the bottom.
- A key press or a wheel turn of the owner in the terminal stops the jump.
- If the top of the history comes first, the terminal goes back to the bottom, and Activity says "This message is no longer in the terminal."
- The keys and the look of a message row belong to the agent, so they come from its adapter. An agent without them shows its messages as plain text. Claude Code is the first with them.
- If the agent does not run, the messages are plain text.

## Delivery

1. The emoji widths of the terminal: xterm.js gets its grapheme add-on, `@xterm/addon-unicode-graphemes`, so that it counts an emoji as two cells, as Claude Code does. The Unicode 11 add-on counts an emoji with a variation selector, such as a warning sign, as one cell. This is a fix of its own.
2. The tabs, with the shared Activity component.
3. The request of the agent.
4. The jump.

Part 3 needs part 2. Part 4 needs parts 1 and 2.

## Left to the builder

- Larger steps for a far message, if they stay correct.
- Where the request lives in the database, and how an older daemon or app acts without it.
- The keys that reach the new tabs, by the rules of the keyboard reach design.
