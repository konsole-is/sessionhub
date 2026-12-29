# A shortcut to the next session that needs you

## Intent

Ctrl+Tab goes through every active session in the sidebar. An owner with many sessions has to step past the ones that work or are idle to reach the one that waits for an answer. The owner wants a second key that works like Ctrl+Tab and stops only at sessions that need them.

## Goals

- One quick press opens the first session that needs the owner.
- Each session that the sidebar shows as "Needs you" is within reach of the key.
- The owner sees the target before it opens, and can cancel.

## Non-goals

- A change to what Ctrl+Tab visits.
- A change to when a session needs the owner.

## Approaches

1. Extend the Ctrl+Tab switcher with a second list. Chosen: both keys share the outline, the release and the cancel, and only one switch can run at a time.
2. Open the next session on the key press, without a hold. It is simpler, but the owner cannot see or skip a session before it opens.

The owner chose Ctrl+Alt+J. Ctrl+J adds a new line in the prompt of Claude Code, so the app must not take it from the terminal. The key can be changed or turned off in Settings, under Shortcuts. The default is off when the owner already gave Ctrl+Alt+J to another action.

## Design

Hold Ctrl+Alt and press J. The sidebar outlines the first session from the top that needs the owner. If the session on screen needs the owner too, the outline starts at the next one below it. Each further J goes to the next one and wraps at the end. Shift+J goes back. The release of Ctrl or Alt opens the outlined session. Escape, or a window that loses the focus, cancels.

The list holds the sessions with the state "Needs you", in the order of the sidebar: projects, active sessions, reviews. It also holds a review whose pull request changed while its agent does not run, because the sidebar says "Needs you" for it. A session in a folded project is in the list too, and the outline then goes on the row of the project.

If no other session needs the owner, nothing happens. The terminal does not get the key then either, because the agent would read it as a new line.

The key does nothing while a dialog is open. Like the other shortcuts with Alt, it does nothing in a text field, where Ctrl+Alt can type a character on some keyboard layouts.
