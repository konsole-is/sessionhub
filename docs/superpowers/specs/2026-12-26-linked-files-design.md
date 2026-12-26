# Choose how linked files open

Status: approved on 2026-12-26, with the menu that the owner asked for.

## Problem

- A Markdown file that an agent shares opens in the file reader, which has no way to its changes. The same file clicked in the terminal opens in Changes, which has no rendered view.
- The daemon refuses files outside the session folders. The reader shows "File unavailable", and the terminal shows no link.
- "Open externally" sends an HTML file to the editor. The owner wants the browser.

## Design

### The menu

- Ctrl+click on a file link (Cmd+click on macOS) shows a menu at the pointer. Each entry has an icon.
- The entries are "Read here", "See in Changes", "Open in browser", "Open in editor" and "Show in folder".
- The menu shows only the entries that fit: "See in Changes" for a file that the session changed, and "Open in browser" for an HTML file. A file that the reader cannot show, such as an image, has "Open" in place of "Read here".
- The menu works from the keyboard: the arrow keys move, Enter chooses, and Escape closes it.
- In the terminal, Ctrl+click is the only way to open a link, so the menu always shows there. It replaces the question about the editor.
- In the Overview and the artifact list, a plain click opens the file in sessionhub as it does today. Ctrl+click shows the menu.

### The reader and Changes

- The reader has the same choices as buttons, so the owner can go from the rendered file to its changes.

### Files outside the session folders

- The reader opens these files read-only, with their full path. The terminal also links these paths.
- The present limits stay: regular UTF-8 text files, the size limit, and no network shares.

### HTML files

- "Open in browser" runs only when the owner chooses it, because the page can run scripts that an agent wrote.

## Risk

The app window can then read any text file that the user account can read. Today it can read only files in the session folders and saved copies. The reader runs no scripts from a file.

## Approaches

- A menu on Ctrl+click (chosen by the owner). Each click states where the file opens, so there is no default to guess.
- Remember the last view for Markdown. It needs no extra click, but the result of a click changes over time.
- Outside files: read any linked path (chosen), or only files that an agent registers. With the second one, outside paths in the terminal stay without a link.

## Not included

- Editing a file in the reader.
- Showing an HTML page inside sessionhub.
