# Phases beside the agent terminal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The right column of the Terminal tab shows either the session's phases or its shells, with tabs in the column header and a shortcut to switch.

**Architecture:** A pure function decides which side the column shows from the owner's choice, the number of shells and whether phases exist. `TerminalView` renders the column: a tab header, the `Phases` component, and the shell strip, which stays mounted and hidden while the phases show. `App` keeps the choice per session, like the shell placement, and the new `phases` shortcut flips it. A new focus zone `phases` lets the moves reach the column.

**Tech Stack:** React 19, TypeScript, CSS modules, TanStack Query, Vitest with Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-16-phases-beside-terminal-design.md`

**Issue:** #127. One PR into `main`, `Fixes #127`.

## Global Constraints

- Default key of the new action: `Mod+Shift+P`. Action id `phases`. Settings label: `Show the phases or the shells`.
- Tab labels: `Phases` and `Shells`, with the number of open shells beside `Shells`.
- Styles come from the app: `.bar` and `.shellTabs` in `Terminal.module.css`, CSS variables only, no new colors.
- A hidden shell stays mounted: its terminal keeps running and keeps its screen.
- No Claude-specific names or paths outside the Claude adapter (project rule).

## Review Focus

- A session whose status report has an empty phase list and open shells: the column must look as it does today, with no tab header.
- The overview query fails or is still loading: the shells must show as today, and no error may cover the column.
- Shift+Right from the agent terminal while the phases show must reach the phases, not a hidden shell row.
- Closing the last shell while the phases show must not move the focus to a hidden element.
- The `phases` shortcut pressed while the focus is in the agent terminal: the key must not reach the terminal.

---

### Task 1: The `phases` shortcut action

**Files:**

- Modify: `apps/desktop/src/renderer/keys/shortcuts-map.ts` (`ActionId`, `defaultShortcuts`)
- Modify: `apps/desktop/src/renderer/shortcuts.ts` (`appActions`)
- Modify: `apps/desktop/src/renderer/features/settings/ShortcutsSection.tsx` (`actionLabels`)
- Test: `apps/desktop/src/renderer/shortcuts.test.ts`

**Interfaces:**

- Produces: `ActionId` gains `'phases'`; `appShortcut` returns `'phases'` for Ctrl+Shift+P on Linux and Windows, and Cmd+Shift+P on macOS.

- [ ] **Step 1: Write the failing tests** in `shortcuts.test.ts`: `appShortcut(key({ code: 'KeyP', ctrlKey: true, shiftKey: true }))` is `'phases'`; `defaultShortcuts('mac').phases` is `'Mod+Shift+P'`.
- [ ] **Step 2: Run them and see them fail.** `python3 W --cpus 4 --memory 4G -- pnpm exec vitest run apps/desktop/src/renderer/shortcuts.test.ts`
- [ ] **Step 3: Add the action** to the three files.
- [ ] **Step 4: Run the tests and the settings tests** (`features/settings/SettingsView.test.tsx`) and see them pass. A settings test that counts the rows may need the new row.
- [ ] **Step 5: Commit** `feat(desktop): add a shortcut that switches the terminal side column (#127)`

### Task 2: Which side the column shows

**Files:**

- Create: `apps/desktop/src/renderer/features/terminal/side.ts`
- Test: `apps/desktop/src/renderer/features/terminal/side.test.ts`

**Interfaces:**

- Produces:
  - `export type Side = 'phases' | 'shells';`
  - `export function shownSide(chosen: Side | null, shells: number, hasPhases: boolean): Side | null` returns null when there is nothing to show; `'phases'` with no shells; `'shells'` with no phases; else `chosen ?? 'shells'`.
  - `export function otherSide(side: Side): Side`

- [ ] **Step 1: Write the failing tests** with `it.each` over: `(null, 0, false) → null`, `(null, 0, true) → 'phases'`, `('shells', 0, true) → 'phases'`, `(null, 2, false) → 'shells'`, `('phases', 2, false) → 'shells'`, `(null, 2, true) → 'shells'`, `('phases', 2, true) → 'phases'`, `('shells', 2, true) → 'shells'`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement** `shownSide` and `otherSide`.
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** `feat(desktop): decide what the terminal side column shows (#127)`

### Task 3: The side column in `TerminalView`

**Files:**

- Modify: `apps/desktop/src/renderer/features/terminal/TerminalView.tsx`
- Modify: `apps/desktop/src/renderer/features/terminal/Terminal.module.css`
- Modify: `apps/desktop/src/renderer/features/overview/Phases.tsx` (export `phaseLinkContext`)
- Modify: `apps/desktop/src/renderer/features/overview/Overview.tsx` (use `phaseLinkContext`)
- Test: `apps/desktop/src/renderer/features/terminal/TerminalView.test.tsx`

**Interfaces:**

- Consumes: `Side`, `shownSide` (Task 2).
- Produces:
  - `TerminalView` takes two new props: `side: Side | null` (the owner's choice) and `onSide: (side: Side | null) => void`, plus optional `onOpenGitItem?: (url: string) => void` and `onOpenFile?: (path: string) => void` for the phase links.
  - `export function phaseLinkContext(artifacts: Artifact[], gitItems: GitItem[], handlers: Pick<PhaseLinkContext, 'onOpenGitItem' | 'onOpenFile' | 'onShowArtifact'>): PhaseLinkContext` in `Phases.tsx`, which holds the `states`, `artifacts` and `gitUrls` lines that `Overview` builds today. `Overview` calls it; it does not change what the Overview shows.

Behavior:

- `hasPhases` is `(useOverview(session.id).data?.status?.phases.length ?? 0) > 0`. `shown = shownSide(side, shown shell count, hasPhases)`.
- When `shown !== side`, an effect calls `onSide(shown)`, as the placement effect does, so the stored choice always names what shows.
- When the list of shells grows after it loaded once, an effect calls `onSide('shells')`. The first load does not count.
- The column (width handle, then a `div` with class `side`, `flex-grow` from the saved width) shows when `shown !== null`.
- With `hasPhases`, the column starts with a header of class `bar` that holds a `role="tablist"` of class `shellTabs`, `aria-label="Side column"`, with a `Phases` tab and, when shells are open, a `Shells` tab with the count in a `span` of class `count`. A click calls `onSide`. Without `hasPhases`, there is no header, as today.
- The phases panel: a `section` with `aria-label="Phases"`, class `phases`, scrolls on its own, holds `<Phases phases={…} links={phaseLinkContext(artifacts, gitItems, { onOpenGitItem, onOpenFile })} />`. It renders only while `shown === 'phases'`.
- The shell strip renders whenever shells are open, with `hidden` while `shown !== 'shells'`. Add `.strip[hidden] { display: none; }`.
- `ShellRow` gets `hidden: boolean` and registers its zone only when not hidden: `useFocusZone(hidden ? null : { kind: 'shell', row: index }, …)`.
- New CSS: `.side` (flex column like `.strip`), `.phases` (`flex: 1; min-height: 0; overflow: auto; padding: var(--space-3)`), `.count` (small pill: `var(--surface)` background, `var(--text-sm)`, `border-radius: 999px`, `padding: 0 6px`, `margin-left: var(--space-1)`). Tabs in the header get the height of the bar.

- [ ] **Step 1: Write the failing tests** in a new `describe('TerminalView side column')`. The harness keeps `side` in `useState` and passes it down, and the bridge answers `overview.get` with a status that has two phases (`overview.get` returns `{ session, status: { summary, phases, at }, children: [], artifacts: [], activity: [], lastMessage: null }`; copy the shape from `features/overview/Overview.test.tsx`) and `git.list` (the name `useGit` requests) with no items:
  - `shows the phases and no tab for shells when the session has phases and no shells`: `getByRole('region', { name: 'Phases' })` holds the phase titles; `queryByRole('tab', { name: /Shells/ })` is null.
  - `shows the shells, and a Shells tab with their count, when shells are open`: two shells; `getByRole('tab', { name: 'Shells 2' })` has `aria-selected="true"`; no Phases region.
  - `switches to the phases on a click and keeps the hidden shells mounted`: click the Phases tab; the Phases region shows; `getByRole('group', { name: 'Shells', hidden: true })` is still in the document with `hidden`; `terminals.detach` was not called.
  - `shows the shells when a shell opens while the phases show`: start with phases shown and one shell, re-answer `terminals.list` with two shells, refetch; the Shells tab is selected.
  - `shows the phases again when the last shell closes`: use `setupClosable([1])` with phases; close the shell; the Phases region shows.
  - `keeps today's column, with no header, when the session has no phases`: no status; one shell; no `tablist` named `Side column`.
- [ ] **Step 2: Run and see them fail.** Also run the existing `TerminalView.test.tsx` cases; they must keep passing once the harness passes `side` and `onSide`.
- [ ] **Step 3: Implement** the behavior above and `phaseLinkContext`.
- [ ] **Step 4: Run** `TerminalView.test.tsx`, `Phases.test.tsx` and `Overview.test.tsx` and see them pass.
- [ ] **Step 5: Commit** `feat(desktop): show the phases in the side column of the terminal (#127)`

### Task 4: Keep the choice per session, the shortcut, and the focus zone

**Files:**

- Modify: `apps/desktop/src/renderer/App.tsx`
- Modify: `apps/desktop/src/renderer/features/session/SessionView.tsx`
- Modify: `apps/desktop/src/renderer/keys/focus-map.ts`
- Modify: `apps/desktop/src/renderer/features/terminal/TerminalView.tsx` (register the zone)
- Test: `apps/desktop/src/renderer/keys/focus-map.test.ts`, `apps/desktop/src/renderer/App.test.tsx`

**Interfaces:**

- Consumes: `Side`, `otherSide` (Task 2); `TerminalView` props `side`, `onSide`, `onOpenGitItem`, `onOpenFile` (Task 3); action `'phases'` (Task 1).
- Produces:
  - `Zone` gains `{ kind: 'phases' }`. `Layout` gains `phases: boolean` (the phases column is on the screen).
  - `nextZone`: from `agent`, `right` goes to `phases` when `layout.phases`, else to a shell row as today. From `phases`: `left` → `agent`, `up` → `tabs`, others null.
  - `SessionView` takes `side: Side | null` and `onSide: (side: Side | null) => void` and passes them, with its `onOpenGitItem` and `onOpenFile`, to `TerminalView`.

Behavior:

- `App` keeps `sides: Record<string, Side | null>` and `sideOf(sessionId)` like `placements` and `placeShellsOf`.
- On the `phases` action with a hosted session in the session view: set the tab to `terminal` and set the side of the session to `otherSide(sides[id] ?? 'shells')`. `shownSide` in `TerminalView` puts it back when the other side has nothing to show.
- `moveFocus` passes `phases: zones.has({ kind: 'phases' })` in the layout.
- `TerminalView` registers `{ kind: 'phases' }` on the phases section while it shows.

- [ ] **Step 1: Write the failing tests:**
  - `focus-map.test.ts`: `nextZone(agent, 'right', { shellRows: 0, tab: 'terminal', lastShellRow: null, phases: true })` is `{ kind: 'phases' }`; from `phases`, `left` is `agent`, `up` is `tabs`, `right` and `down` are null. Add `phases: false` to the existing layouts.
  - `App.test.tsx`: with a session that has phases and one open shell, pressing Ctrl+Shift+P shows the Phases region in the Terminal tab, and pressing it again shows the shells. Pressing it while the Overview tab is open opens the Terminal tab.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the four touched test files and see them pass.
- [ ] **Step 5: Commit** `feat(desktop): switch the terminal side column with a shortcut, per session (#127)`

### Task 5: Whole-branch checks

- [ ] Run the typecheck, both lints and the full unit test suite with the bounded command lines from memory. All pass.
- [ ] Run the app (the `run` skill) on a session with phases and two shells. Switch with the shortcut and the tabs, and see that the shells keep their screen. Take a screenshot for the PR.
