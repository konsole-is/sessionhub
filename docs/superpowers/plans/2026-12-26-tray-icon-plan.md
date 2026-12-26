# Tray icon Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Closing the window keeps sessionhub in the tray, and users learn that agents keep working.

**Architecture:** The main process owns the tray, decides what a close does, and sends the one-time notice to the page. Pure modules hold the decisions, and `index.ts` connects them to Electron.

**Spec:** docs/superpowers/specs/2026-12-26-tray-icon-design.md

One pull request. Work in this session, test first.

## Review Focus

- A page that crashed or never loaded: the second close works.
- Quit from the tray, Cmd+Q and a sign-out end the app, also when the notice did not show yet.
- A full-screen window on macOS hides without a black screen.
- The desktop loses its tray while the app is hidden: a new start of sessionhub shows the window.
- A daemon that restarts: the menu shows no old sessions as if they were live.

## Tasks

1. **What the tray shows.** `src/shared/active-sessions.ts` holds `isLive`, `isDone`, `awaitsClear` and `activeSessions(sessions): Session[]`, which `sessionState.ts` and `grouping.ts` use too. `src/main/tray/tray-view.ts`: `trayView(sessions): { waiting; working; summary; rows: { id; title; dot }[]; more }`.
2. **If a tray exists.** `src/main/tray/tray-host.ts`: `hasTray(platform, run): Promise<boolean>`.
3. **What a close does.** `src/main/close-window.ts`: `CloseWindow` with `closing(event)`, and `quit()`.
4. **Icons.** `scripts/tray-icons.mjs` draws `src/main/tray/icons/*.png` from the logo. `src/main/tray/app-tray.ts` shows them.
5. **Setting.** `closeToTray` in the config, default true, with a group in Settings > Windows.
6. **Notice.** `bridge().appWindow.onCloseNotice`, and `CloseNotice` in the app outside a tour.
7. **A new version.** The second start sends its version, and a hidden app of another version starts again.
8. **End-to-end test and docs.** The app closes and the agent works on. README and `docs/architecture.md`.
