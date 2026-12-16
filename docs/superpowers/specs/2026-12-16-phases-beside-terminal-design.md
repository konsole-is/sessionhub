# Phases beside the agent terminal

## Intent

The owner wants to see the progress of a session while they work in its terminal, without a switch to the Overview tab. The phase list from the Overview goes into the right column of the Terminal tab, the column that holds the shells today. The phases and the shells take turns in that column. When the phases show, the owner must still see that shells are open.

## Goals

- The Terminal tab shows the phases of the session in the right column.
- One shortcut switches the column between the phases and the shells.
- When the phases show and shells are open, the column header shows that, with the number of open shells.
- The column looks like the app today: the same header bar, tab style, colors, and spacing as the shell rows and the Overview phases.

## Non-goals

- The phases and the shells do not show at the same time.
- No change to the phase list itself. The Terminal tab uses the `Phases` component as it is.
- No change to the Overview tab.

## Anti-goals

- A shell that is out of view must not stop, and its screen must not clear.
- The sketch canvas is not the style reference. The app is.

## Approaches

1. Tabs in the column header, "Phases" and "Shells (N)". The shortcut or a click switches. Picked by the owner, because the column always says what it holds and what is behind it, and the shell rows already use the same kind of tab bar.
2. The phases with a thin vertical bar on the column edge that says "N shells". Rejected: easy to miss, takes space all the time, and its text reads sideways.
3. A "N shells" button in the agent terminal header. Rejected: the control is far from the column that it changes.

Sketches of all three: the "Phases beside the agent terminal" row of the sessionhub UI sketch canvas.

## Design

- The right column of `TerminalView` gets a header with two tabs: "Phases" and "Shells", with the number of open shells beside "Shells". The tabs use the look of `.shellTabs` in `Terminal.module.css` and the `bar` header of the shell rows.
- With the Shells tab selected, the column holds the shell rows as today, with their resizers and their own tab strips.
- With the Phases tab selected, the column holds `Phases` with the phases of the session's last status report. The shell rows stay mounted and hidden, as hidden shell tabs are today, so they keep running and keep their screen.
- With no shells open, the header shows only "Phases". With no phases and no shells, the column does not show, as today.
- The column keeps the width that the owner set for the shell strip.
- A new action `phases` in `shortcuts-map.ts`, default `Mod+Shift+P`, switches the column. It shows in Settings with the other shortcuts, and the owner can change it.

Defaults (the agent's calls, which the owner can correct):

- A session with phases and no shells shows the phases.
- When the owner opens a shell, the column shows the shells.
- When the owner closes the last shell, the column shows the phases again.
- Each session keeps its own choice while the app runs, as the shell placement does today.

## Left to the builder

- Where the choice per session lives. The shell placement in `App.tsx` is the model.
- How the keyboard moves into the phases column (the focus zones in `keys/FocusZones.tsx`), so the owner can reach it without a mouse, as they can reach a shell.
- Where the column gets the phases from. The Overview reads them with `useOverview`.
