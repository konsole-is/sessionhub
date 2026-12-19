# One session panel for Terminal and Overview

Switching between Terminal and Overview should change only the left side. If you scroll back through Activity in Terminal and switch to Overview, the same messages stay in view. The selected tab, panel width and scroll position belong to the session.

## Opening and minimizing

Start each new session with the panel open, even when Activity is all it has to show. Put a right panel icon at the far right of the session tab row, outside the tab list. Keep the button in place when the panel closes. Its icon, tooltip and accessible name change between “Minimize session panel” and “Show session panel”. Keyboard users can reach it with Tab and activate it with Enter or Space.

Minimizing gives the main view the full width. Reopening restores the previous tab and width. Remember the choice for that session while switching views or visiting another session. A background update should never reopen a minimized panel.

## Where it appears

Show the panel and its button only in Terminal and Overview. Hide both in Changes, Git and Review. Returning restores the session’s previous state. An overlay would cover code or discussion, and a permanent third column would narrow the diff or details.

## Contents

Use the same tabs in both views. Offer Phases when reported, Artifacts when present, Activity, Worktrees and Shells when open. Keep the phases in the Overview summary column when the panel is minimized or showing other content. Avoid repeating the same list when Phases is open. Project sessions retain the summary list because the panel can display the project plan. The panel retains its Phases tab and any project switcher even when Overview is open.

Keep the current Terminal default order of Shells, Phases and Artifacts, with Activity as the fallback. Keep a chosen tab while it remains available. If the last shell closes while Shells is selected, fall back to the first available default. Opening a shell explicitly reveals Shells. An explicit link to an artifact reveals it. Handle each agent request once across both views and preserve the existing focus safeguards.

## Implementation choice

Keep one resizable panel mounted in the session layout alongside the active main view. Two panels that share only a tab selection would still have separate scroll positions and shell lifetimes. Keep the terminal and shell screens alive while hidden. Preserve keyboard navigation and ensure hidden controls cannot receive focus. Use the daemon’s file lookup for session artifacts. Changes can preview unchanged text. Git and Review keep their layouts.

## Appearance and file links

Keep the Terminal tab strip, count badges, spacing, scroll area and divider in both views. Open artifacts from session folders in Changes where available. Use the configured editor for external text and source files, and keep the system viewer for common images and media. Keep the existing safeguards for executable files.
