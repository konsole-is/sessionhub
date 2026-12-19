# Shared Session Panel Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans for this single change.

**Goal:** Keep one resizable panel beside both session views.

**Architecture:** Keep Terminal's existing SideColumn mounted and switch its left neighbor. App holds session preferences. SessionView places the toggle outside the tab list.

**Tech Stack:** React, TypeScript, Electron, Vitest.

**Spec:** docs/superpowers/specs/2026-12-19-shared-session-panel-design.md

## Conventions

Keep Terminal styles, keyboard zones and the current request and shell placement state. Use the existing Changes focus path and editor command.

## Shared session layout

- [x] Verify worktree and external file routing with App, open-path and editor tests.
- [ ] Add failing App tests for both directions, minimizing and full-width views.
- [ ] Share the Terminal layout and SideColumn, move Worktrees and phase link focus into it, and remove Overview's panel state.
- [ ] Exercise keyboard, shell and artifact navigation. Run type checks, lint, tests and a build.
- [ ] Commit and review locally until clean before publishing.
