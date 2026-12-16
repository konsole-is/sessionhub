# Terminal file links

## Intent

Agents print file paths in their terminal, such as `src/foo.ts:42`. Today the terminal shows them as plain text, and a click does nothing. The owner then has to find the same file in the Changes tab by hand.

With this change, a path in the terminal becomes a link. A click on a changed file shows it in the Changes tab, at the line. A click on any other file of the session opens it in the editor, after the owner accepts a prompt.

## Goals

- A path that resolves to a file in one of the session's workspaces is a link in the agent terminal and in shell terminals.
- The link shows where it goes before the click: an underline and a tooltip, "Show in Changes" or "Open in editor".
- Ctrl and a click (Cmd and a click on macOS) on a changed file opens the Changes tab on that file and scrolls to the line, when the path has one.
- Ctrl and a click on any other file asks "Open `<path>` in your editor?". Yes runs the editor command of the settings at the line.

## Non-goals

- Links for paths outside the session's workspaces, such as `~/.claude/settings.json`. They get no link.
- Web links (`https://…`) in the terminal. That is a separate change.
- Links for folders.

## Anti-goals

- The link must not change the bytes that the agent wrote. A full-screen program, such as Claude Code, must redraw as before.
- A plain click must still select text and focus the terminal.
- A dead link: a path is a link only when the daemon finds a regular file there.

## Constraints

- xterm.js 6. Its link providers (`registerLinkProvider`) draw the underline as an overlay, and its `linkHandler` option handles OSC 8 hyperlinks (links that the program marks with an escape code). The tooltip is our own element, shown from the link's `hover` and `leave` callbacks.
- The daemon decides which paths are inside the session's folders. `ChangesService.resolveFile` already does this for `files.openInEditor`. The renderer cannot see the file system.
- The renderer already has a request to show a file in the Changes tab: `ThreadFocus.path` (from #124). It has no line yet.

## Approaches

1. Link only the changed files. The renderer matches text against the file list of the Changes view that it already has. There is no daemon change, but the owner asked for other files too.
2. Link every path-like text, and check it only on a click. It is cheap, but it shows dead links, which is an anti-goal.
3. Find path-like text in the renderer, and ask the daemon which of them are files of the session. Picked: it meets every goal, and the daemon keeps the file system rule in one place.

## Design

- A pure module `features/terminal/file-links.ts` finds path-like text in one terminal line: text with a `/` or a file extension, with an optional `:line` or `:line:col`, and without surrounding quotes, backticks, brackets or end punctuation. It also reads `file://` URLs from OSC 8 links.
- A new daemon method `files.locate` takes `{ sessionId, cwd, paths }`. It resolves each relative path against `cwd` (the terminal's folder), and returns `{ root, path }` for a regular file inside one of the session's folders, or `null`. A cache in the renderer keeps the answers for a short time, so hover does not send a request each time.
- The terminal pane registers a link provider that combines the two, and uses the Changes view in the query cache to label each link.
- On a click with Ctrl or Cmd, a changed file goes through `onOpenFile(path, line)`. `ThreadFocus` gets a `line`, and the Changes view selects the file and scrolls to the row of that line. When the diff does not show the line, the view switches to the whole file.
- Any other file opens a small `Dialog`. Yes calls `files.openInEditor` with the root, the path and the line (1 when the path has none).

## Calls made by Claude

- Paths outside the workspaces get no link, because `files.openInEditor` refuses them, and a dead link is worse than none.
- A click needs Ctrl or Cmd, as in VS Code and most terminals, because a plain click selects text.
- The tooltip text is "Show in Changes" or "Open in editor", with the key to hold, such as "(Ctrl+click)", so the owner learns the click from the tooltip.

## Left to the builder

- The exact pattern for path-like text, and how long the renderer keeps a `files.locate` answer.
