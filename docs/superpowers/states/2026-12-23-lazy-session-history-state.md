---
feature: lazy-session-history
spec: docs/superpowers/specs/2026-12-23-lazy-session-history-design.md
plan: docs/superpowers/plans/2026-12-23-lazy-session-history-plan.md
tracking_issue: 420
status: pr-review
---

# Load session history on demand

## Phases

One change covers the current screen, older rows and Activity jumps for #420.

## PRs / worktrees

| Issue | Branch                    | Worktree path          | PR   | Status      |
| ----- | ------------------------- | ---------------------- | ---- | ----------- |
| #420  | feat/lazy-session-history | ../sessionhub-fa43e0ad | #428 | in-progress |

## Resume checklist

Read the design and plan, inspect the worktree and compare the latest commit with the PR. The owner delegated routine decisions and requires local review, clean Copilot review and green checks before merge.

## Local review

The branch includes the terminal query changes in #424. Twelve rounds found issues with resizing, terminal state, history expiry, page boundaries and keyboard focus. Each fix has a regression test. The thirteenth review covered 9fed5fac668817d7d6db21da4b00fc09364a9ccd through 4cb7d6f14837c352d9db73209b0ad3149c8ee9db and found no high or medium issues.

## Copilot review

Review base a2f8e548665daa6e74c2674d4ab4b3f70099ec82. The first review found that a quoted launch task could count as the original and that reopening a link cleared the underline of later output. Regression tests cover both.

The second review confirmed those fixes. It also found that a bell could expose part of an unfinished control string and that resizing after a terminal reset could move the reader to the wrong line. Regression tests cover both fixes.

The third review confirmed the terminal fixes. A delayed owner message could change the count of duplicate messages during a jump. The overview and Activity now track insertion order separately from timestamps so the desktop can cancel the jump and wait for the refreshed list.

The fourth review confirmed the delayed-message fix and asked for a closer look at character sets and resizing. Reopening a session now preserves national character sets and later shifts. When a snapshot exceeds the pane's scrollback limit, widening the pane no longer joins older pages across the discarded rows.

The fifth review asked for validation with xterm 6 in Electron. A Playwright test now compares every visible row before and after reopening a live PTY on the normal and alternate screens. It checks typing and the top row after narrowing the pane, then checks the reading position again after a terminal reset. The test uses a Unix PTY because Windows ConPTY translates the control sequences.

Further review found two differences from a live terminal. Repeating the current size could reset the scroll region and lose a pending line wrap in a long session. A long unfinished cursor command could print its remaining characters after the user reopened the session. The daemon now skips redundant resizes and keeps the parameters xterm can use for both forms of CSI, including U+009B.

Resizing while reading a wrapped line could move the viewport by a row. The desktop now excludes the empty cell that xterm leaves when a wide character wraps. Tests cover narrower and wider panes with live output arriving during a history read.

Reopening a session during a control string could expose its remaining text when the program used a single C1 character to start it. The daemon now recognizes both forms. It also applies controls such as backspace immediately inside an unfinished cursor command and keeps them out of the replay.

When trimming split a string terminator between ESC and the backslash, replay for older clients lost the command. The saved prefix now includes the command and ESC. Before dropping an oversized command, the daemon removes redundant leading zeroes and control bytes that xterm ignores. The current snapshot keeps the color or unanswered reply that xterm produces at ESC, so reopening does not answer a query twice.

If a program sent a backspace between ESC and the next part of a command, reopening could print the rest of the command as text. The daemon now preserves the unfinished command and applies the cursor move once.

A reset or scrollback clear during a history read could leave a launch-task jump pointing at the old screen. The desktop now stops that jump and lets a new one search the replacement screen.

The new Electron test runs on both Linux and Windows CI. A test program asks for the cursor position before the app opens and again in a full-screen editor. It prints each reply so the test can detect missing or repeated answers across a resize, reload and return to the shell. Unix also checks the order of the background color and status replies. On Linux, a separate comparison with an uninterrupted session matched all 27 visible rows. Selection and link targets survived paging through 500 lines.
