# Keyboard reach for every part of the app

## Intent

The owner wants to reach every part of sessionhub from the keyboard, and to leave it again. The focus zones of the 2026-12-14 design cover the session view well. An audit of the renderer found the places that they do not cover. This design closes each gap with the simplest key that fits the keys the app already has.

## What already works

The session view has focus zones for the sessions list, the name, the header buttons and the tab row. It also has zones for the open tab, the agent terminal, the shell rows and the phases column. Shift and an arrow move between them. Inside a tab and in Settings, Tab and the arrows reach every control. Menus, dialogs, the launcher and the prompt bar take the keyboard. The terminal has keys for copy and paste, so its right-click menu has a keyboard path.

## The gaps

1. Only the session view registers a zone for the main column. Settings, the project view, the view of a session that still starts, and the empty view with no session register none. When one of them shows, Shift Right from the sessions list goes nowhere. Shift Left from one of them does not go back to the list. A project opened from the list keeps the focus in the list, and only Tab, through many controls, reaches the project.
2. The sessions zone starts below the top of the sidebar. Four controls are outside it: the button that opens the floating panel, the Open a repo button, and the install and version notices. So Up from the first row of the list stops there.
3. The handles between the terminal panes take the arrow keys, but the keyboard cannot reach them. Tab in a terminal goes to the program in it, so no key puts the focus on a handle.
4. A double click on a handle sets the default size again. No key does that.

## Design

1. If the main column shows no session view, a new zone, `page`, holds it. That is Settings, the project view, the starting view and the empty view. If the page shows, Shift Right from the sessions list goes to it. Else it goes to the agent terminal as before. Shift Left from the page goes to the sessions list. The other moves from the page go nowhere, so Shift and an arrow keep selecting text there. The page focuses its own start: the heading of Settings, the main column of the project view, the first button of the starting and empty views.
2. The sessions zone holds the whole sidebar. Up from the first row steps to the buttons above it, as Down steps to the gear button below. The zone still focuses the selected row first.
3. A new shortcut, `resizePane`, `Mod+Shift+R` by default, focuses the handle next to the terminal pane that holds the focus. From the agent terminal or the phases, that is the handle between the agent and the side column. From a shell row below the first, it is the handle above the row. From the first shell row, it is the handle between the agent and the side column. The arrows then move the handle, as they do today, and Escape goes back to the agent terminal. The shortcut shows in Settings, like the others, so the owner can change it.
4. Enter on a handle sets the default size, as a double click does. This holds for every handle: the terminal panes, the sidebar, the file list of the Changes tab and the item list of the Git tab.

## Not changed

- The file links in terminal output open with the mouse only. A changed file opens from the Changes tab. Any file opens in the editor with the editor shortcut. So the keyboard reaches the same files.
- The title bar buttons of Linux and Windows. The window manager has keys for them.
- The floating panel window. Its buttons are a plain list that Tab reaches.

## Alternatives

- Four shortcuts that grow and shrink the focused pane, one per arrow. They take four keys of the terminal for one rare task. One key that focuses the handle reuses the arrows the handles already take.
- A stop on each handle in the Shift and arrow moves. Every move between the agent and the shells then takes two presses.

## Risks

`Mod+Shift+R` goes to the app and not to a program in the terminal. Few terminal programs use Ctrl+Shift+R, and the owner can change or turn off the shortcut.
