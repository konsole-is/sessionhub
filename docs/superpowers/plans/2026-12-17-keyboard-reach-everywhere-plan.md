# Keyboard reach everywhere Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every part of the desktop app is reachable by keyboard with one rule: Shift and an arrow between parts, plain arrows inside a list.

**Architecture:** The zone map in `keys/focus-map.ts` gains a `page` zone and, in PR 4, three header zones. Two hooks in `keys/` carry the rule inside a view: `useParts` reads `data-part-column` and `data-part` attributes and takes Shift moves through the existing `useOwnMoves`. `useArrowList` gives a list a roving Tab stop and its plain arrow keys. Views adopt the rule by marking attributes and calling the hooks.

**Tech Stack:** React 19, TypeScript, Vitest with Testing Library, Electron renderer.

**Spec:** `docs/superpowers/specs/2026-12-17-keyboard-reach-everywhere-design.md`

## Global Constraints

- Shift and an arrow move between parts. The plain arrows move between the items of a list. Enter or Space acts. Tab keeps working outside a terminal.
- A move that no part takes goes on to the next zone, as today. Nothing wraps around.
- New shortcut id `resizePane`, default `Mod+Shift+R` on every platform, label "Focus the handle next to the focused pane".
- Enter on any handle (`WidthResizer`, `PaneResizer`) sets its default size.
- Code comments follow `feature-dev-workflow:writing-code-comments`. `docs/architecture.md` gets the new zones and hooks in the paragraph on focus zones.
- Run tests, typecheck and lint only through the bounded command lines in memory (`bounded-heavy-commands`), targeted vitest at `--memory 4G --cpus 4`.

## Review Focus

- A part with nothing focusable (an empty conversation, a file with no threads): a move skips it and goes on, it does not stop. Test in Task 1.
- A part inside a `[hidden]` tab panel: never a target. Test in Task 1.
- Shift and an arrow inside a text field: stays with the field (`focusKey` already returns null there). Test in Task 1 with a textarea in a part.
- The roving Tab stop of a list after its items change (a filter hides the current item): the first item becomes the stop. Test in Task 2.
- The page zone while a session view also exists in the tree: only one main column renders, so `page` and `agent` never both exist. Test in Task 3.

---

## Contracts

The pull requests run in order, each stacked on the one before, so no contract needs a stub. PR 2 to PR 4 consume these names from PR 1.

| Name            | Producer | Consumer         | Shape                                                                                                                        | Realization  |
| --------------- | -------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `useParts`      | #237     | #238, #239, #240 | `useParts(ref: RefObject<HTMLElement \| null>): void`                                                                        | code in PR 1 |
| part attributes | #237     | #238, #239, #240 | `data-part-column` on a column, `data-part` on a part, `data-part-start` on the part a column move lands on                  | data-only    |
| `useArrowList`  | #237     | #238, #239, #240 | `useArrowList(ref, { items: string; orientation?: 'vertical' \| 'horizontal'; onStep?: (item: HTMLElement) => void }): void` | code in PR 1 |

## Conventions

- A view marks parts with attributes and calls `useParts` once, on the element that holds all its columns. It writes no key code of its own for Shift moves.
- A list calls `useArrowList` with an item selector. It does not set `tabIndex` on its items. The hook does.
- Item selectors use a `data-` attribute named for the item, such as `[data-git-row]`, never a class name.
- Tests sit beside the file under test, `*.test.tsx`, and press keys with `userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}')`.
- Commit subjects carry the sub-issue: `feat(desktop): ... (#237)`.

## PR 1 (#237): hooks, page zone, whole sidebar, pane handles

Branch `feat/keyboard-parts-and-page-zone` off `main`.

### Task 1: `useParts`

**Files:**

- Create: `apps/desktop/src/renderer/keys/useParts.ts`
- Test: `apps/desktop/src/renderer/keys/useParts.test.tsx`
- Modify: `apps/desktop/src/renderer/features/overview/Overview.tsx:230-258` (Columns moves to the hook)

**Interfaces:**

- Consumes: `useOwnMoves(ref, handler)` and `Move` from `keys/FocusZones.tsx` and `keys/focus-map.ts`.
- Produces: `useParts(ref)`, `focusPart(part: HTMLElement): boolean`.

Rules the hook implements:

- Columns are the `[data-part-column]` elements inside ref, in document order. With none, ref is the one column.
- The parts of a column are its `[data-part]` elements that hold no other `[data-part]`, in document order, outside `[hidden]`.
- The current part is the innermost part that holds the target.
- Up and Down go to the part before or after it in the column. Left and Right go to the column before or after, to its `[data-part-start]` part, else its first part.
- `focusPart` looks inside the part for the first of `[aria-current="true"]`, `[aria-current="page"]`, `[aria-selected="true"]` and `[aria-checked="true"]`. Else it takes the first focusable control. Else it takes the part itself. That needs a `tabindex` on the part. If nothing took the focus, it returns false and the move tries the next part in the same direction.
- At the edge the handler returns false, so the move goes on to the zone map.

- [ ] **Step 1: Write the failing tests** in `useParts.test.tsx`, on a fixture with two columns. Column A has the parts `filters` (two radio buttons, the second `aria-checked`) and `rows` (`data-part-start`, three buttons, the second `aria-current`). Column B has the parts `header` (a link), `empty` (no control and no tabindex), `entry` (an `article` with `tabIndex={-1}`) and `box` (a textarea). A hidden part sits between `header` and `empty`. Tests: `Shift Down from a filter focuses the current row`. `Shift Right from a row focuses the header of column B`. `Shift Left from the entry focuses the current row`. `Shift Down from the header skips the hidden and the empty part and focuses the entry`. `Shift Up from the filters leaves the move to the zone map` (assert `claimMove` returns false). `Shift Down in the textarea stays in the textarea`.
- [ ] **Step 2: Run** `python3 "$W" --memory 4G --cpus 4 -- pnpm exec vitest run apps/desktop/src/renderer/keys/useParts.test.tsx`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `useParts` and `focusPart` in `keys/useParts.ts` with `useOwnMoves`.
- [ ] **Step 4: Move Overview Columns to the hook.** Mark the main scroller column `data-part-column` with the scroller as its `data-part`. Mark the side column `data-part-column` with the tab list and the tab panel as parts. Delete the Columns handler. `Overview.test.tsx` passes unchanged.
- [ ] **Step 5: Run** the two test files. Expected: PASS.
- [ ] **Step 6: Commit** `feat(desktop): move between the parts of a view with Shift and an arrow (#237)`.

### Task 2: `useArrowList`

**Files:**

- Create: `apps/desktop/src/renderer/keys/useArrowList.ts`
- Test: `apps/desktop/src/renderer/keys/useArrowList.test.tsx`

**Interfaces:**

- Produces: `useArrowList(ref, { items, orientation = 'vertical', onStep })`.

Rules: the items are `ref.querySelectorAll(items)` outside `[hidden]`. The plain Down and Up (or Right and Left) focus the next or previous item and call `onStep(item)`. Home and End focus the first and last. No wrap. Exactly one item has `tabindex="0"`: the last focused one while it is in the list, else the `aria-current` or `aria-selected` one, else the first. The others get `tabindex="-1"`. The hook sets the attributes in a layout effect after each render and on `focusin`. A key with a modifier is not its key.

- [ ] **Step 1: Write the failing tests:** `Down and Up move between items`. `Home and End go to the ends`. `Down on the last item stays`. `only the current item is a Tab stop`. `when the stop leaves the list, the first item becomes the stop`. `Shift Down is left alone`. `horizontal lists use Left and Right`.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement** `useArrowList`.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): walk a list with the arrow keys (#237)`.

### Task 3: the `page` zone

**Files:**

- Modify: `apps/desktop/src/renderer/keys/focus-map.ts` (Zone, Layout, nextZone)
- Modify: `apps/desktop/src/renderer/App.tsx` (layout `page: zones.has({ kind: 'page' })`. A move from the body with a page goes to it. The empty view registers the zone)
- Modify: `features/settings/SettingsView.tsx`, `features/projects/ProjectView.tsx`, `features/session/StartingView.tsx`
- Test: `keys/focus-map.test.ts`, `App.test.tsx`, `features/projects/ProjectView.test.tsx`

**Interfaces:**

- Produces: `Zone` gains `{ kind: 'page' }`. `Layout` gains `page: boolean`.

Moves: If `layout.page` is true, `sessions` Right goes to `page`. Else it goes to `agent`. `page` Left goes to `sessions`. Every other move from `page` is null. Settings registers its `main` with a focus function that focuses its heading. The project view registers its section. Its main scroller column and its side are `data-part-column`, the summary, the plan and the repositories are parts, and it calls `useParts`. The starting view registers its `main`. The empty view in `App` registers its div.

- [ ] **Step 1: Write the failing tests:** in `focus-map.test.ts`, `sessions right goes to the page when it shows` and `page left goes to sessions, other moves go nowhere`. In `App.test.tsx`, `Shift Right from the sessions list focuses the Settings heading` and `Shift Left from Settings goes back to the selected session row`. In `ProjectView.test.tsx`, `Shift Down from the summary Edit button focuses the plan`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** the zone and the registrations.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): reach Settings, a project and the empty view with Shift and an arrow (#237)`.

### Task 4: the whole sidebar is the sessions zone

**Files:**

- Modify: `apps/desktop/src/renderer/features/sidebar/Sidebar.tsx` (register the `nav`, keep `zone` for the refocus queries)
- Test: `features/sidebar/Sidebar.test.tsx`

The zone gets a focus function: the `aria-current="true"` button, else the row with `tabindex="0"` in the list, else the first focusable control.

- [ ] **Step 1: Write the failing tests:** `Up from the first session row reaches Open a repo, then the floating panel button`. `the zone still focuses the selected row`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): the arrow keys reach the top of the sidebar (#237)`.

### Task 5: pane handles

**Files:**

- Modify: `keys/shortcuts-map.ts` (`resizePane`), `shortcuts.ts` (`appActions`), `features/settings/ShortcutsSection.tsx` (label), `App.tsx` (the action), `features/terminal/PaneResizer.tsx`, `components/WidthResizer.tsx`, `features/terminal/TerminalView.tsx` (`data-pane-handle`)
- Test: `keys/shortcuts-map.test.ts`, `shortcuts.test.ts`, `features/terminal/TerminalView.test.tsx`, `features/sidebar/SidebarResizer.test.tsx`

**Interfaces:**

- Produces: `ActionId` gains `resizePane`. `PaneResizer` and `WidthResizer` reset on Enter.

The vertical handle gets `data-pane-handle="side"`. The handle above shell row `n` gets `data-pane-handle="row-n"`. The action reads the zone of the focus: `agent` and `phases` focus `side`. `shell` row 0 focuses `side`. `shell` row n > 0 focuses `row-n`. Any other zone does nothing. It only runs in the session view.

- [ ] **Step 1: Write the failing tests:** default map has `resizePane: 'Mod+Shift+R'`. `appShortcut` matches Ctrl+Shift+R as `resizePane`. In `TerminalView.test.tsx`, `Enter on a pane handle resets the sizes`. In `SidebarResizer.test.tsx`, `Enter sets the default width`. In `App.test.tsx`, `the resize shortcut from a shell row below the first focuses the handle above it`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the files, then typecheck and lint with the bounded lines. Expected: PASS, no errors.
- [ ] **Step 5:** Update the focus zones paragraph of `docs/architecture.md` with the page zone, the hooks and the resize action. Commit `feat(desktop): focus and reset the pane handles from the keyboard (#237)`.

## PR 2 (#238): Git tab

Branch `feat/keyboard-git-tab`, stacked on PR 1.

### Task 6: Git list and item columns

**Files:** `features/git/GitView.tsx`, `features/git/GitItem.tsx`, `features/git/Conversation.tsx`, `features/git/SessionChat.tsx`. Tests in `features/git/GitView.test.tsx`, `GitItem.test.tsx`, `Conversation.test.tsx` (create the ones missing).

Marks: the `nav` and the main column are `data-part-column`. The filter row, the Session menu wrapper and the rows container (`data-part-start`) are parts. `useParts` on the layout div. In `GitItem`: the header, the item tab list and the tab panel are parts. In `Conversation`: the filter row, each entry `article` and the Comment box are parts, so the panel holds parts and is no leaf. The rows of the Summary actions, Commits, Checks and Pull requests use `useArrowList` with `[data-git-action]`, `[data-commit]`, `[data-check]`, `[data-pull]`.

- [ ] **Step 1: Write the failing tests:** `Shift Right from a row focuses the item header`. `Shift Left from the item goes back to the selected row`. `Shift Down from the filters focuses the selected row`. `Shift Down walks the conversation one entry at a time, then the Comment box`. `Down walks the Summary actions`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the marks and the hook calls.
- [ ] **Step 4: Run** the Git tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): move through the Git tab with the keyboard (#238)`.

## PR 3 (#239): Changes and Review tabs

Branch `feat/keyboard-changes-review`, stacked on PR 2.

### Task 7: columns, threads and the tests drawer

**Files:** `features/changes/ChangesView.tsx`, `FileNav.tsx`, `FileView.tsx`, `ThreadBlock.tsx`, `TestsDrawer.tsx`, `features/reviews/ReviewView.tsx`, `ReviewComments.tsx`. Tests beside them.

Marks: `FileNav` and the main column are `data-part-column`. The `nav` is the file column's one part and `data-part-start`, so its own group moves keep working inside it. In a file: the header, each `ThreadBlock`, each comment form, the tests drawer are parts. The tests drawer list uses `useArrowList` with `[data-test-row]`. In the Review view, each draft and each proposal is a part.

- [ ] **Step 1: Write the failing tests:** `Shift Right from the file list focuses the file header`. `Shift Down from the header goes to the first thread`. `Shift Left from a thread goes back to the selected file`. `Shift Down walks the review drafts`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): move between files, threads and drafts with Shift and an arrow (#239)`.

### Task 8: line numbers as one list

**Files:** `features/changes/CodeView.tsx`. Test `features/changes/CodeView.test.tsx`.

The line number buttons get `data-line-button` and the table body uses `useArrowList`. Page Up and Page Down move by the number of lines that fit the scroller's height, in an `onKeyDown` on the table. Enter selects the line, Shift Enter extends the selection: the existing `onClick` with `event.detail === 0` already does both, and a test pins it.

- [ ] **Step 1: Write the failing tests:** `the line numbers are one Tab stop`. `Down moves to the next line number`. `Page Down moves by a screen of lines`. `Enter selects the line and Shift Enter extends the selection`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): pick lines for a comment with the arrow keys (#239)`.

## PR 4 (#240): phases, Overview lists, project plan, terminal headers

Branch `feat/keyboard-phases-and-headers`, stacked on PR 3.

### Task 9: phases and lists

**Files:** `features/overview/Phases.tsx`, `features/overview/Artifacts.tsx`, `features/overview/Worktrees.tsx`, `features/projects/ProjectPlan.tsx`, `features/terminal/TerminalView.tsx` (phases section `tabIndex={-1}`). Tests beside them.

The phase toggles and links get `data-phase-control` and the phase list uses `useArrowList`. Right on a closed toggle opens it and Left on an open one closes it, in the toggle's `onKeyDown`. The artifacts, the worktrees and the plan steps use `useArrowList` with `[data-artifact]`, `[data-worktree]`, `[data-plan-step]`. The phases zone gets a focus function: its first control, else the section.

- [ ] **Step 1: Write the failing tests:** `a phases column without controls takes the focus`. `Down walks the phase toggles and links`. `Right opens a phase and Left closes it`. `Down walks the artifacts`. `Down walks the plan steps`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): walk the phases and the Overview lists with the arrow keys (#240)`.

### Task 10: terminal headers and the side tabs

**Files:** `keys/focus-map.ts`, `App.tsx`, `features/terminal/TerminalView.tsx`. Tests `keys/focus-map.test.ts`, `features/terminal/TerminalView.test.tsx`.

**Interfaces:**

- Produces: `Zone` gains `{ kind: 'agentBar' }`, `{ kind: 'shellBar'. Row: number }`, `{ kind: 'sideTabs' }`. `Layout` gains `sideTabs: boolean`. `itemStep` steps Left and Right in the three new zones.

Moves: `agent` Up goes to `agentBar`. `agentBar` Up goes to `tabs`, Down to `agent`, Left to `sessions`. `shell` row n Up goes to `shellBar` n. `shellBar` n Down goes to `shell` n. If `sideTabs` shows, `shellBar` 0 Up goes to it. Else it goes to `tabs`. `shellBar` n > 0 Up goes to `shell` n - 1. `shellBar` Left goes to `agent`. If `sideTabs` shows, `phases` Up goes to it. Else it goes to `tabs`. `sideTabs` Up goes to `tabs`, and Left goes to `agentBar`. If `phases` shows, `sideTabs` Down goes to it. Else it goes to `shellBar` 0. The agent header, each shell row header and the side tab list register these zones.

- [ ] **Step 1: Write the failing tests:** one `nextZone` test per move above. In `TerminalView.test.tsx`, `Shift Up from a shell terminal focuses its header and Shift Down goes back`, `Left and Right in a shell header step from the tabs to Close`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the files, then typecheck and lint with the bounded lines. Expected: PASS.
- [ ] **Step 5:** Update `docs/architecture.md` with the header zones. Commit `feat(desktop): reach the terminal headers and the side tabs with Shift and an arrow (#240)`.
