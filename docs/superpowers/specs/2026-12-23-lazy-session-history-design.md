# Load session history on demand

Opening a busy session can show old output scrolling past before the prompt appears. Show the current screen first. Fetch earlier output only when the owner scrolls back or chooses an older message in Activity. Keep the existing limits on stored history.

## Approaches

The owner chose to load older history on demand. Keeping recent terminals open speeds up repeat visits but costs memory and leaves the first visit slow. Fetching the last block of raw output can miss earlier cursor movements, colors and screen changes.

I propose that the daemon track the current screen as output arrives. This adds work while sessions run. It lets the desktop open a terminal without fetching or parsing up to two million characters. Replaying all that output inside the daemon on every open can still delay the prompt.

## Opening a terminal

Use the existing headless terminal library in the daemon to follow writes and resizes in order. The current snapshot covers only the output that fell out of the history buffer. Extend the design to capture the latest screen, including the underlying shell screen when a full-screen agent runs.

Return the screen, a small amount of recent scrollback and an opaque reference to earlier rows. Include the terminal size, cursor, input modes and any unfinished control sequence. Capture the process generation and output position at the same instant. Apply subsequent live output once, in order, and accept input without waiting for older pages.

Bound the initial response by screen size and a fixed allowance for recent rows. Keep older rows compact and bounded. Avoid a second full history of uncompressed terminal cells for each session. Leave the choice of compression and page sizes to the implementer. Measure the extra daemon memory and CPU cost with several busy sessions.

## Reading earlier output

When the owner scrolls near the oldest loaded row, fetch one earlier page. Support the wheel, keyboard and scrollbar. Keep the same text under the reader when the page arrives, even if the agent prints more output. Keep selection, copying, file links, colors and wrapped lines usable across page boundaries.

Keep historical rows separate from live terminal commands. Inserting history must never move the live cursor, send old commands, or change the prompt. When a full-screen program handles scrolling, keep sending input to it. When it exits, the owner can scroll through the shell history again.

I propose keeping the current shared terminal size when two windows show one session. Store wrap boundaries so each pane can fit ordinary scrollback to its width. Anchor the reader to a logical line and the position within it. Keep the existing layout for full-screen programs.

Keep enough recent rows for a narrow pane to widen. If a taller pane needs more rows to fill the screen, read one earlier page before fitting it. This keeps the cursor and live output in place. A resize alone must never start paging through the remaining history.

Allow one request at a time per pane. Ignore stale replies after a switch, restart or reconnect. Release each pane's history reference when it closes. Stop at the configured scrollback limit or the oldest available row. If a page fails, keep the live terminal usable and allow a retry. If older rows expire, indicate that the reader reached the available history.

## Activity

I propose 50 entries per page, newest first. Show a keyboard-accessible “Show older” button below the list while more entries exist. Append the next page without losing the reading position. Keep the current entries on failure and let the owner retry.

Limit the data that the daemon reads and sends on open and refresh. Apply the filter before paging. All includes activity from child sessions. My messages includes only messages to this session. Keep the current question pinned and retain its timestamp even when it falls outside the first page.

Use the time and unique entry ID together to order pages. Keep pages contiguous as new entries arrive. Reset pagination on session or filter changes and ignore late replies. Preserve the existing retention limits. Leave other consumers of stored messages, including agent hooks, intact.

Selecting a message must still locate the right occurrence of repeated text. For ordinary scrollback, fetch older pages as needed until the message appears or history runs out. Stop on user input or a new jump. Preserve the existing controls for jumping inside full-screen agents and returning to the latest output.

## Compatibility and evidence

Keep the existing replay path for older clients and daemons. New peers must agree on support before using the new requests. A current client with a current daemon must avoid full replay on an ordinary session switch.

Compare opening a short session with opening one near the retention limit. Record time to a usable prompt, bytes transferred and history requests. With no scrolling or message jump, expect zero older-page requests. Compare the restored screen and subsequent typing with an uninterrupted terminal through resizes, partial writes and full-screen transitions.

Exercise scrolling during live output, rapid switching, failed requests and two windows on the same terminal. Cover both Activity filters, matching timestamps, repeated messages and new entries during paging. This change keeps the current session lifetime and adds no permanent transcript archive.
