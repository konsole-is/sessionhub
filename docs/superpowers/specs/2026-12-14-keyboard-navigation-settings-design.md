# Keyboard navigation and a Settings page

## Intent

The owner wants to use sessionhub almost without the mouse. Today the keyboard can open the launcher, switch tabs, open a shell and move between sessions, but it cannot reach the sidebar, the session header or the header buttons from the terminal. Every change to the configuration also means editing `config.json` by hand.

This feature adds two things:

- **Keyboard navigation:** Shift and the arrow keys move the focus between the parts of the window, and every header action has a shortcut.
- **A Settings page:** it edits the configuration and every shortcut.

The design sketch is in the "sessionhub UI sketch" artifact, on the boards "Keyboard: move between panes without the mouse" and "Settings: configuration and shortcuts".

## Goals

- From the agent terminal, the owner can reach any part of the session window with Shift and the arrow keys, and act on it with Enter.
- The focused part always shows a visible focus ring, so the owner knows where keys go.
- Every action in the session header has a shortcut. The keys follow one rule that is easy to remember.
- The owner can change every setting of `config.json` and every shortcut on a Settings page.
- A change on the Settings page can never run a program unless the owner approves it.

## Non-goals

- Navigation inside the Overview and Changes tabs. They keep their own keys, for example the file list of the Changes tab.
- Shortcuts for the floating panel.
- Settings that live outside `config.json`, such as the size of the sidebar.
- Chords, which are shortcuts of two key presses in a row.

## Anti-goals

- A key that programs in the terminal need is never taken without the owner seeing it. The shortcuts table names each key that the terminal loses.
- Movement never depends on where things happen to sit on the screen. The same key from the same place always goes to the same place.

## The focus zones and the moves

The window has these zones:

- the sessions list in the sidebar;
- the session name;
- the header buttons, followed by the More button;
- the tab row;
- the agent terminal;
- each shell row, from top to bottom.

The moves are fixed:

| From                        | Key                        | To                                                                |
| --------------------------- | -------------------------- | ----------------------------------------------------------------- |
| Agent terminal              | Shift ←                    | Sessions list                                                     |
| Agent terminal              | Shift →                    | The shell row that last had the focus, else the top shell row     |
| Shell row                   | Shift ←                    | The agent terminal                                                |
| Shell row                   | Shift ↓                    | The row below. From the bottom row, nothing.                      |
| Shell row                   | Shift ↑                    | The row above, or the current tab in the tab row from the top row |
| Agent terminal              | Shift ↑                    | The current tab in the tab row                                    |
| Tab row                     | Shift → or →               | Next tab                                                          |
| Tab row                     | Shift ← or ←               | Previous tab                                                      |
| Tab row                     | Shift ↑                    | Session name                                                      |
| Tab row                     | Shift ↓                    | Back to the terminal                                              |
| Session name                | Shift →                    | First header button                                               |
| Header buttons              | Shift → or →               | Next button, ending at the More button                            |
| Session name                | Shift ↓                    | Tab row                                                           |
| Header buttons              | Shift ← or ←               | Previous button, then the session name                            |
| Header buttons              | Shift ↓                    | Tab row                                                           |
| Sessions list               | Shift ↓ or ↓, Shift ↑ or ↑ | Next or previous session, ending at the gear button               |
| Sessions list               | Shift →                    | The agent terminal                                                |
| Any zone outside a terminal | Esc                        | The agent terminal                                                |

A key that the table does not list does nothing: the focus stays where it is, and nothing wraps around. Esc is never taken from a terminal, because Claude Code uses it to stop the agent and editors such as vim need it.

Outside the terminal, plain arrows also move inside a zone. Enter acts on the focused item: it opens a session, opens a tab, renames from the session name, presses a button, or opens the More menu.

When the Overview or Changes tab is open, Shift ↓ from the tab row goes to the first focusable control of that tab, and Shift ↑ from any control in the tab goes back to the tab row.

## Shell rows and shell tabs

The agent terminal stays on the left. To its right, one strip holds the shells, stacked as rows from top to bottom, up to a maximum that the owner sets: the `terminal.shellRows` setting, from 1 to 4, default 2. With no shell open, the agent terminal takes the full width. When every row is in use, the next shell becomes a tab in a row instead. New shells go to the rows in turn: the first extra shell becomes the second tab of the top row, the next one the second tab of the second row, and so on. A row with more than one shell shows a tab strip with the shell names.

The setting was `terminal.shellColumns` while the shells stood in columns. A configuration file that still has `terminal.shellColumns` and no `terminal.shellRows` uses that value as `terminal.shellRows`.

A vertical handle between the agent terminal and the strip changes their widths, and a horizontal handle between two rows changes the heights of those rows. A handle moves with a drag, or with the arrows along its axis while it has the focus. A double click shares the width, or the heights, equally. The app keeps the sizes for the next start.

Closing a shell removes its tab. A row whose last shell closes disappears, and the other shells keep their places, so nothing moves under the owner's eyes. When the closed shell had the focus, the focus goes to the next tab of its row, else to the row above, else to the agent terminal.

Movement follows the rows. Each row is one zone. Shift → from the agent terminal goes to the row that last had the focus, else the top row, and Shift ← from any row goes back to the agent terminal. Shift ↑ and Shift ↓ move between the rows and focus the visible shell of each. Ctrl Page Down and Ctrl Page Up switch to the next and previous tab inside the focused row. Ctrl Shift W closes the focused shell. With the focus outside the shells, it closes the open shell of the row that last had the focus, else of the top row, while the shells show. Lowering `terminal.shellRows` while shells are open moves the shells of the removed rows into the remaining rows as tabs, in the same turn order.

## Shortcuts

The keys follow one rule:

- **Ctrl Shift** opens something outside the app.
- **Alt** acts on the session inside the app.
- **Single letters** work only while the focus is outside the terminal and outside a text field.

| Action                                    | Shortcut                      | Single key |
| ----------------------------------------- | ----------------------------- | ---------- |
| Open the launcher                         | Ctrl Space (kept)             |            |
| Terminal, Overview, Changes tab           | Ctrl 1, Ctrl 2, Ctrl 3 (kept) |            |
| Open a shell                              | Ctrl ` (kept)                 |            |
| Close the focused or last used shell      | Ctrl Shift W                  |            |
| Next or previous shell tab in a row       | Ctrl Page Down, Ctrl Page Up  |            |
| Previous or next session                  | Alt ↑, Alt ↓ (kept)           |            |
| Open the session in the editor            | Ctrl Shift E                  | E          |
| Open the session in an external terminal  | Ctrl Shift X                  | X          |
| Rename the session                        | Alt R                         | R          |
| Archive the session, after a confirmation | Alt A                         | A          |
| Back to the agent terminal                | Esc, outside a terminal       | T          |
| Open settings                             | Ctrl ,                        |            |
| Move the focus                            | Shift ← → ↑ ↓                 |            |

The More menu holds the actions that the owner needs less often: open in editor, open in an external terminal, rename, stop or reopen, archive, and, after a divider, Settings. Each menu item shows its single key and its shortcut. In the open menu, ↑ and ↓ move, Enter runs the item, its letter runs it, and Esc closes the menu.

A shortcut that the app takes no longer reaches the program in the terminal. Alt R, for example, resets the line in bash and zsh. The Settings page lists such keys with a warning.

On macOS, the app reads the physical key, so Option R still renames although Option types a character there. Command Shift replaces Ctrl Shift, and the existing Command K and Command 1 to 3 stay.

"Open the session in the editor" is new. It runs the editor command with the session folder as `{file}` and `1` as `{line}`.

## The Settings page

Settings opens in three ways, so it is reachable when no session is open:

- Ctrl , from anywhere;
- a gear button at the bottom of the sidebar, next to the restart status, whose tooltip names Ctrl ,;
- the last item of the More menu of a session.

The screen that shows when no session is open also links to Settings, next to "Open a repo". In the keyboard map, the gear button is the last item of the sessions list zone.

The page replaces the session view and has a section list on the left. Only the chosen section shows:

- **General:** the folders that the launcher searches, the search depth, the pinned folders, the editor command, the external terminal command and the Claude configuration folders. Folder lists are lists of items with an Add button.
- **Agents:** the agents with their start and resume commands, the default agent, and the switch for the end-of-turn reminder.
- **Terminal:** the font size, the lines kept to scroll back, what a right click does, and the most shell rows.
- **Windows:** the floating panel on minimize, and XWayland on Linux.
- **GitHub:** the switch, and the two check intervals.
- **Shortcuts:** every action with its keys, a Change button that records new keys, and Reset all.

A change is saved when the owner makes it, and most changes apply at once. Open terminals already restart with a new font size or scroll-back length. XWayland applies only when the app starts again, and the page says so next to the switch. The daemon checks each value against the configuration schema and refuses one that does not fit, and the page shows the error next to the field.

### Saving safely

The window may read the configuration but not change it. That block stays. Some settings are programs that sessionhub runs: the agent commands, the editor command and the external terminal command. If anything took control of the window, it could set one of them to a harmful program.

So the Settings page saves through the main process of the app. The main process compares the new configuration with the current one. When a command setting changed, it shows a native dialog that names each old and new command, and saves only when the owner approves. Changes to the other settings save without a question.

### Shortcut configuration

Shortcuts live in a new `shortcuts` entry of `config.json`, declared in the configuration schema so that the daemon keeps it. The daemon does not use it. The entry maps an action name to one key string for every platform, such as `"rename": "Alt+R"` or `"editor": "Mod+Shift+E"`, or to `null` to turn the shortcut off. `Mod` is Ctrl on Linux and Command on macOS. Keys are matched by physical key, so a shortcut works on every keyboard layout and with Option on macOS. A missing action uses its default.

The owner can change every shortcut and single key in the shortcuts table, and the four moves with Shift and an arrow. Esc, Enter and the plain arrows inside a zone stay fixed. A key that two actions share is refused when the owner saves it, single keys included, and the page names the other action.

## Approaches

- **A fixed map of zones and moves** (chosen). Each zone registers its element, and one pure function maps a zone and a key to the next zone. Every move is predictable and easy to test without a window.
- **Spatial navigation by position on screen.** The app would find the nearest element in the direction of the arrow. It needs no map, but a move changes when the layout changes, for example when the sidebar is resized or a shell opens.
- **Tab order only.** It is free, but it is a long walk through every button and does not match the owner's mental model of panes.

For the Settings page:

- **Editable commands with a native confirmation** (chosen). The owner can change everything in one place, and only the owner can approve a new command.
- **Read-only commands with a button that opens `config.json`.** It is simpler and needs no dialog, but the owner still edits a file by hand for the settings they change most.

For the tab keys, F1 to F3 were sketched first. The owner chose to keep Ctrl 1 to 3 instead.

## Risks

- Shift and the arrow keys no longer reach programs in the terminal. Few terminal programs use them, and the owner can change them on the Settings page.
- A focus that the app moves can fight with xterm.js, which keeps its own focus. The terminal zone must focus the terminal through its API, not the DOM element.
- Two windows of the app write the same configuration file. The daemon owns the file and applies the last write. The Settings page reloads the configuration when the daemon reports a change.

## Implementation breakdown

Three PRs, merged one after the other: the shortcuts and the More menu, then the movement between zones, then the Settings page.
