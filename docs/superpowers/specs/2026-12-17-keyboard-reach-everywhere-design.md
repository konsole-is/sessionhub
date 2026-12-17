# Keyboard reach for every part of the app

## Intent

The owner wants to reach every part of sessionhub from the keyboard, and to leave it again, with few key presses. The focus zones of the 2026-12-14 design cover the frame of the session view. An audit of the renderer found many places that only the mouse or a long run of Tab presses reaches. This design closes each gap with one rule for the whole app.

## The rule

The same keys do the same kind of move everywhere.

1. Shift and an arrow move between parts. A part is a zone of the window, or a column, a header, a filter row or a list inside a tab. Past the last part of a tab in a direction, the move goes on to the next zone, as today.
2. The plain arrows move between the items of a list inside a part: Up and Down in a list that goes down, Left and Right in a row of tabs or filters. Home and End go to the first and the last item. A list is one Tab stop, the item that had the focus last.
3. Enter or Space acts on the item. Escape leaves a field or goes back to the agent terminal, as today.
4. Tab keeps working everywhere outside a terminal.

Two hooks carry the rule, so each view adds a few lines and not its own key code. `useParts` names the parts of a view and their order, and takes the Shift moves through `useOwnMoves`. `useArrowList` gives a list its roving Tab stop and its plain arrow keys. The Overview columns and the Changes file list already work this way, and move to the two hooks.

## The gaps and their fixes

### Views outside a session

Settings, the project view, the view of a session that still starts and the empty view register no zone. When one of them shows, Shift Right from the sessions list goes nowhere, and Shift Left does not go back.

If the main column shows no session view, a new zone, `page`, holds it. Shift Right from the sessions list goes to it. Shift Left from it goes back to the sessions list. In the project view, the summary, the plan and the repositories are parts, and the plan steps are a list.

### Sidebar

The floating panel button, the Open a repo button and the install and version notices are outside the sessions zone. So Up from the first row stops there.

The sessions zone holds the whole sidebar. It still focuses the selected row first.

### Git tab

1. No key moves from the item list to the open item, or back. Shift Right from the list goes to the open item, and Shift Left goes back to its row.
2. The filter row, the Session menu and the rows are parts of the list column.
3. The open item has the parts header, item tabs and tab content.
4. In the Conversation, each entry is a part, with the filter row above them and the Comment box below. So Shift Down walks the conversation one entry at a time, and Tab reaches the buttons of the entry.
5. The rows of the Summary, Commits, Checks and Pull requests tabs are lists.

### Changes tab and Review tab

1. No key moves from the file list to the file, or back. Shift Right and Shift Left do that, as in the Git tab.
2. In a file, the header and each comment thread or form are parts. Shift Down walks from thread to thread.
3. Each line number is a Tab stop, so a comment on line 300 takes about 300 presses of Tab. The line numbers become one list. Up and Down move between lines, and Page Up and Page Down move by a screen. Enter selects the line for a comment, and Shift Enter extends the selection to the line.
4. The tests drawer is a part with its tests as a list.
5. In the Review tab, the drafts and the proposed comments are parts, like the threads.

### Overview tab

The artifacts, the worktrees and the phases are lists.

### Phases

1. A phases column whose phases have no toggle and no link has nothing that takes the focus. So Shift Right from the agent terminal does not reach it, and its text does not scroll. If the column has no control, it takes the focus itself.
2. The phase toggles and the links are a list. Right opens a phase and Left closes it, as in a tree.
3. The Phases and Shells tabs above the side column are a part. Shift Up from the phases or from the top shell row goes to them, and Left and Right switch.

### Shells and the agent terminal

1. The header of a shell row holds its tabs and its Close button. Tab cannot leave a terminal, so only the shortcuts reach them. Shift Up from a shell terminal goes to its header, where Left and Right move between the tabs and Close. Shift Down goes back into the terminal.
2. The header of the agent terminal holds the prompt button and the microphone. Shift Up from the agent terminal goes to that header, and Shift Up again goes to the tab row.
3. The handles between the panes take the arrow keys, but no key puts the focus on them. A new shortcut, `resizePane`, `Mod+Shift+R` by default, focuses the handle next to the pane that holds the focus. The arrows move the handle, and Escape goes back to the agent terminal.

### Handles

Only a double click sets the default size of a handle. Enter does it too, on every handle.

## Not changed

- The file links in terminal output open with the mouse only. A changed file opens from the Changes tab. Any file opens in the editor with the editor shortcut. So the keyboard reaches the same files.
- The title bar buttons of Linux and Windows. The window manager has keys for them.
- The floating panel window. It is one short list that Tab reaches.

## Alternatives

- Letters such as J and K to walk lists. The plain arrows already do this in the sessions list and the file list, and letters already run session actions.
- Four shortcuts that grow and shrink the focused pane. They take four keys from the terminal for one rare task.

## Risks

- The header stops above the terminals add one Shift Up on the way from a terminal to the tab row. The tab shortcuts, `Mod+1` to `Mod+4`, still jump there at once.
- `Mod+Shift+R` goes to the app and not to a program in the terminal. The owner can change it or turn it off.

## Implementation breakdown

The work ships as four pull requests, in this order:

1. The two hooks, the page zone, the sidebar and the handles.
2. The Git tab.
3. The Changes and Review tabs.
4. The phases, the Overview lists, the project plan and the terminal headers.
