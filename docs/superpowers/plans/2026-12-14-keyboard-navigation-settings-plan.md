# Keyboard navigation and Settings page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can drive the sessionhub window from the keyboard, and can change the configuration and every shortcut on a Settings page.

**Architecture:** One shortcut map, built from a new `config.shortcuts` entry, turns key events into actions. A pure focus map turns a focus zone and a key into the next zone. Shell placement into columns and tabs is a pure function of the open shells and `terminal.shellColumns`. The Settings page saves through a new main-process IPC that asks the owner before a changed command is saved.

**Tech Stack:** Electron 45, React 19, TanStack Query, xterm.js 6, zod, Vitest with Testing Library, TypeScript, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-14-keyboard-navigation-settings-design.md`

## Global Constraints

- The repository is public. Test data stays synthetic (widgets-api, `test@example.com`).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- The renderer may not call `config.set`. `renderer-methods.ts` keeps blocking it.
- Esc is never taken from a terminal.
- The existing shortcuts stay: Ctrl Space (Command K on macOS), Ctrl 1 to 3 (Command 1 to 3), Ctrl `, Alt Up and Alt Down.
- New defaults: `Mod+Shift+E` editor, `Mod+Shift+X` external terminal, `Alt+R` rename, `Alt+A` archive, `Mod+Shift+W` close shell, `Mod+,` settings, `Shift+ArrowLeft/Right/Up/Down` moves, `Mod+PageDown` and `Mod+PageUp` shell tabs. Single keys: `T`, `R`, `A`, `E`, `X`.
- `Mod` is Ctrl on Linux and Windows, Command on macOS. Keys are matched by `event.code`.
- `terminal.shellColumns`: integer 1 to 4, default 2.
- Copy in the app follows the existing style: short plain sentences, no em-dashes.
- Heavy commands run through the bounded wrapper (the dispatch prompt gives the command lines).

## Review Focus

- A non-Latin keyboard layout (Cyrillic, Greek): shortcuts still fire, because they match `event.code`. Test in Task 1.
- A text field with the focus (session rename, launcher, comment composer): single keys and plain arrows type text and never trigger an action. Test in Task 4.
- An open dialog (archive confirmation, restart): no shortcut and no move fires behind it. Test in Task 2 and Task 4.
- An outside or ended session: actions that need a live hosted session (shell, close shell) do nothing, and the More menu shows Reopen instead of Stop. Test in Task 2.
- A `config.json` with an unknown action name or a key string that does not parse: the daemon keeps the file loadable, the app ignores that entry and uses the default. Test in Task 1.

---

## PR 1: Shortcuts for every session action, and a More menu (#35)

Branch `feat/session-shortcuts` from `origin/main`. PR body: `Towards #34`, `Closes #35`.

### Task 1: Shortcut map from the configuration

**Files:**

- Modify: `packages/protocol/src/config.ts` (add `shortcuts`)
- Create: `apps/desktop/src/renderer/keys/shortcuts-map.ts`
- Modify: `apps/desktop/src/renderer/shortcuts.ts` (use the map), `apps/desktop/src/renderer/platform.ts` (labels from the map)
- Test: `apps/desktop/src/renderer/keys/shortcuts-map.test.ts`, `packages/protocol/src/node.test.ts` or a new `config.test.ts`

**Interfaces:**

- Produces:
  - `configSchema.shortcuts: z.record(z.string(), z.string().nullable()).default({})`.
  - `type ActionId = 'launcher' | 'tab1' | 'tab2' | 'tab3' | 'shell' | 'closeShell' | 'prevSession' | 'nextSession' | 'editor' | 'external' | 'rename' | 'archive' | 'settings' | 'moveLeft' | 'moveRight' | 'moveUp' | 'moveDown' | 'nextShellTab' | 'prevShellTab'`.
  - `type LetterId = 'letterTerminal' | 'letterRename' | 'letterArchive' | 'letterEditor' | 'letterExternal'`.
  - `DEFAULT_SHORTCUTS: Record<ActionId | LetterId, string>`. Launcher default is `Ctrl+Space` on Linux and `Mod+K` on macOS: store it as the platform-specific string returned by `defaultShortcuts(platform)`.
  - `parseKey(text: string): ParsedKey | null`, where `ParsedKey = { mod: boolean; ctrl: boolean; alt: boolean; shift: boolean; code: string }`. Text form: modifiers then key, joined by `+`; a letter `R` means code `KeyR`, a digit `1` means `Digit1`, `,` means `Comma`, `` ` `` means `Backquote`, arrow and page names are codes as written.
  - `buildShortcutMap(overrides: Record<string, string | null>, platform: Platform): ShortcutMap`, which drops unknown action names and keys that do not parse.
  - `matchShortcut(map: ShortcutMap, input: KeyInput): ActionId | LetterId | null`.
  - `keyLabel(text: string, platform: Platform): string`, such as `Ctrl Shift E` or `⌘ ⇧ E`.

- [ ] **Step 1:** Write tests: defaults match every key listed in Global Constraints; an override `"rename": "Alt+N"` moves rename; `null` turns it off; an unknown name and a bad string are ignored; `Alt+R` matches `{ code: 'KeyR', key: 'к', altKey: true }` (Cyrillic layout); `Mod+Shift+E` matches Ctrl on `other` and Meta on `mac`; the schema parses a config without `shortcuts` and keeps a given entry.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement the schema field and `shortcuts-map.ts`. Make `appShortcut` in `shortcuts.ts` take the map and return the action through `matchShortcut`; letters are not matched there yet (Task 4 does that).
- [ ] **Step 4:** Run the new tests and `apps/desktop/src/renderer/shortcuts.test.ts`, and make sure they pass.
- [ ] **Step 5:** Commit `feat(desktop): read app shortcuts from the configuration (#35)`.

### Task 2: New session actions and the More menu

**Files:**

- Modify: `packages/protocol/src/methods.ts` (add `sessions.openInEditor`), `packages/daemon/src/daemon.ts`, `apps/desktop/src/main/renderer-methods.ts`
- Create: `apps/desktop/src/renderer/features/session/MoreMenu.tsx`
- Modify: `apps/desktop/src/renderer/features/session/SessionHeader.tsx`, `Session.module.css`, `apps/desktop/src/renderer/App.tsx`
- Test: `packages/daemon/test/daemon.test.ts`, `apps/desktop/src/renderer/features/session/MoreMenu.test.tsx`, `apps/desktop/src/renderer/App.test.tsx`

**Interfaces:**

- Consumes: `buildShortcutMap`, `matchShortcut`, `keyLabel` from Task 1.
- Produces:
  - RPC `'sessions.openInEditor': { params: { sessionId: string }; result: null }`. It runs the editor command with `{file}` = the session folder, `{line}` = `1`, `{dir}` = the session folder.
  - `SessionActions` in `SessionHeader.tsx`: `{ openEditor(): void; openExternal(): void; startRename(): void; askArchive(): void; stopOrReopen(): void }`, exposed through a ref or a callback prop so that `App.tsx` and later the focus map can call them.
  - `MoreMenu` props: `{ items: MenuItem[]; open: boolean; onOpenChange(open: boolean): void }`, `MenuItem = { id: string; label: string; keys: string; onSelect(): void; disabled?: boolean }`.
  - App events: `closeShell` closes the focused shell (the shell whose pane holds `document.activeElement`), `settings` sets an app state `view: 'session' | 'settings'` (the Settings view is a placeholder heading until PR 4).

- [ ] **Step 1:** Write tests:
  - daemon: `sessions.openInEditor` spawns the editor command with the session folder (use the existing fake-command pattern of the daemon tests);
  - MoreMenu: opens on Enter and click; Up and Down move; Enter runs; Esc closes and returns the focus to the More button; each item shows its keys;
  - App: Alt R starts the rename input; Alt A opens the archive dialog and archives only after Archive is pressed; Ctrl Shift E calls `sessions.openInEditor`; Ctrl Shift X calls `terminals.openExternal`; Ctrl Shift W closes the focused shell; no shortcut fires while a dialog is open; for an ended session the menu shows Reopen and the shell actions do nothing.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement the RPC, add it to `RENDERER_METHODS`, move External terminal, Stop or Reopen, and Archive into `MoreMenu` with Open in editor, Rename and Settings. Keep Shell as a visible button. Wire the new actions in the `App.tsx` key handler.
- [ ] **Step 4:** Run the tests, then typecheck and lint.
- [ ] **Step 5:** Commit `feat(desktop): add a More menu and shortcuts for session actions (#35)`.

### Task 3: Docs and PR

- [ ] Update `README.md` (shortcut table and the `shortcuts` row in the configuration table) and `docs/architecture.md` (the shortcut map).
- [ ] Run typecheck, lint, lint-promises and the full test suite. Open the PR and run the review loop until clean, then merge.

## PR 2: Move between the parts of the window (#36)

Branch `feat/focus-zones` from `origin/main` after PR 1 merges. PR body: `Towards #34`, `Closes #36`.

### Task 4: Focus map, zones, single keys and the focus ring

**Files:**

- Create: `apps/desktop/src/renderer/keys/focus-map.ts`, `apps/desktop/src/renderer/keys/FocusZones.tsx` (context and `useFocusZone`)
- Modify: `App.tsx`, `Sidebar.tsx`, `SessionHeader.tsx`, `SessionView.tsx` (tab row), `TerminalView.tsx`, `TerminalPane.tsx`, `styles/global.css` (focus ring)
- Test: `apps/desktop/src/renderer/keys/focus-map.test.ts`, `apps/desktop/src/renderer/App.test.tsx`

**Interfaces:**

- Consumes: `ActionId`, `LetterId`, `matchShortcut` (Task 1), `SessionActions` (Task 2).
- Produces:
  - `type Zone = { kind: 'sessions' } | { kind: 'name' } | { kind: 'buttons' } | { kind: 'tabs' } | { kind: 'agent' } | { kind: 'shell'; column: number }`.
  - `type Move = 'left' | 'right' | 'up' | 'down'`.
  - `nextZone(from: Zone, move: Move, layout: { shellColumns: number }): Zone | null`, exactly the moves table of the spec, null for every unlisted move.
  - `useFocusZone(zone: Zone, ref: RefObject<HTMLElement>, focus?: () => void)`: registers the element; terminals pass `focus` that calls the xterm `focus()`.
  - `focusZone(zone: Zone): void` from the context, used by `App.tsx`.

- [ ] **Step 1:** Write tests: every row of the spec's moves table; three unlisted moves return null; Shift Right from the agent with zero shells returns null; App tests for the three flows in issue #36 (Shift Left, Down, Enter opens a session; Shift Up, Shift Right, Enter opens Overview; Shift Up twice, Enter renames); Esc in the agent terminal is not prevented; T, R, A, E, X act only outside the terminal and outside a text field; typing `r` in the rename input types it. With the Overview or Changes tab open, Shift Down from the tab row focuses the first focusable element of the tab panel, and Shift Up from that element returns to the tab row.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement. Inside the sessions list and the tab row, plain Up, Down, Left and Right move with a roving `tabIndex`. The gear button for Settings is not built yet; leave the sessions list ending at its last row. The focus ring uses the accent token and `:focus-visible`, plus a `data-zone-focused` attribute on the zone container.
- [ ] **Step 4:** Run the tests, typecheck and lint.
- [ ] **Step 5:** Commit `feat(desktop): move between the parts of the window with Shift and the arrows (#36)`.

### Task 5: Docs and PR

- [ ] README shortcut table and `docs/architecture.md`. Full checks, PR, review loop until clean, merge.

## PR 3: Shell columns with tabs (#37)

Branch `feat/shell-columns-tabs` from `origin/main` after PR 2 merges. PR body: `Towards #34`, `Closes #37`.

### Task 6: Shell placement and tabs

**Files:**

- Modify: `packages/protocol/src/config.ts` (`terminal.shellColumns`)
- Create: `apps/desktop/src/renderer/features/terminal/placement.ts`
- Modify: `TerminalView.tsx`, `Terminal.module.css`, `keys/focus-map.ts` (shell zones by column)
- Test: `apps/desktop/src/renderer/features/terminal/placement.test.ts`, `TerminalView` test

**Interfaces:**

- Consumes: `Zone`, `nextZone` (Task 4).
- Produces:
  - `type Placement = Array<{ shells: string[]; active: string }>`.
  - `placeShells(previous: Placement, openShellIds: string[], maxColumns: number): Placement`. New shells fill empty columns first, then go to the columns in turn. A closed shell leaves its tab; an empty column goes away; other shells do not move. A lower maximum moves the shells of removed columns into the remaining columns in turn.
- [ ] **Step 1:** Write tests: open three shells with max 2 gives `[[s1, s3], [s2]]`; a fourth gives `[[s1, s3], [s2, s4]]`; closing `s2` and `s4` removes the second column and keeps `s1, s3`; lowering max from 3 to 1 merges in turn; the active tab of a column stays when another tab closes; Ctrl Page Down and Page Up switch the active tab of the focused column; Ctrl Shift W closes the active shell of the focused column.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 1b:** Write tests for resizing: a drag handle between the agent terminal and the shells and between two shell columns; dragging it, or Left and Right while it has the focus, changes both widths; a double-click shares the width equally; no column gets narrower than the minimum; the widths stay after a remount (stored like the sidebar width, see `SidebarResizer.tsx`).
- [ ] **Step 3:** Implement. Reuse the pattern of `SidebarResizer.tsx` for the handles. Keep the placement in the session view state, keyed by session id. Hidden tabs keep their terminals mounted, so their screens are not lost.
- [ ] **Step 4:** Run the tests, typecheck and lint.
- [ ] **Step 5:** Commit `feat(desktop): open shells as tabs once the shell columns are full (#37)`.

### Task 7: Docs and PR

- [ ] README configuration table. Full checks, PR, review loop until clean, merge.

## PR 4: The Settings page (#38)

Branch `feat/settings-page` from `origin/main` after PR 3 merges. PR body: `Towards #34`, `Closes #38`, and finally `Closes #34`.

### Task 8: Safe save through the main process

**Files:**

- Create: `apps/desktop/src/main/save-config.ts`
- Modify: `apps/desktop/src/main/index.ts`, `apps/desktop/src/preload/index.ts`, the bridge type and the fake test bridge, `packages/daemon/src/daemon.ts` (notify the `config` topic after `config.set` and after a file reload)
- Test: `apps/desktop/src/main/save-config.test.ts`, `packages/daemon/test/daemon.test.ts`

**Interfaces:**

- Produces:
  - `changedCommands(before: Config, after: Config): Array<{ label: string; before: string | null; after: string | null }>`, which covers each agent's `command`, `resume` and `prompt`, `editor` and `externalTerminal`, including added and removed agents.
  - `saveConfig(daemon, next: unknown, confirm: (changes) => Promise<boolean>): Promise<{ saved: boolean; config: Config }>`; it parses `next` with `configSchema`, and calls `config.set` only after `confirm` returns true when commands changed.
  - Bridge method `saveConfig(config: Config): Promise<{ saved: boolean; config: Config; error?: string }>` on channel `'sessionhub:save-config'`; `index.ts` passes a native `dialog.showMessageBox` as `confirm`.
- [ ] **Step 1:** Write tests: no command change saves without asking; a changed editor command asks and saves on yes; a refusal saves nothing; an added agent counts as a change; an invalid config is refused with the zod error; `config.set` stays out of `RENDERER_METHODS`; the daemon notifies `config` after a set.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests.
- [ ] **Step 5:** Commit `feat(desktop): save the configuration through the main process (#38)`.

### Task 9: The Settings page and its entry points

**Files:**

- Create: `apps/desktop/src/renderer/features/settings/SettingsView.tsx`, `Settings.module.css`, `ShortcutsSection.tsx`, `FolderList.tsx`
- Modify: `App.tsx` (the `settings` view), `Sidebar.tsx` (gear button), the empty screen, `MoreMenu` Settings item, `keys/focus-map.ts` (the gear button ends the sessions list)
- Test: `apps/desktop/src/renderer/features/settings/SettingsView.test.tsx`, `ShortcutsSection.test.tsx`

**Interfaces:**

- Consumes: `saveConfig` bridge (Task 8), `DEFAULT_SHORTCUTS`, `parseKey`, `keyLabel` (Task 1).
- Produces: `SettingsView` props `{ onClose(): void }`; section ids `'general' | 'agents' | 'terminal' | 'windows' | 'github' | 'shortcuts'`.
- [ ] **Step 1:** Write tests: only the chosen section shows; a folder added to the launcher list is saved; a font size outside 8 to 32 shows the daemon's refusal next to the field; recording `Alt+N` for rename saves `"rename": "Alt+N"`; recording a key that another action uses is refused with that action's name; Reset all clears `shortcuts`; Esc cancels a recording; the gear button, Ctrl comma, the More menu item and the empty screen link each open Settings; XWayland shows the restart note.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement, following the Settings board of the design artifact.
- [ ] **Step 4:** Run the tests, typecheck and lint.
- [ ] **Step 5:** Commit `feat(desktop): add a Settings page for the configuration and shortcuts (#38)`.

### Task 10: Docs, PR and wrap-up

- [ ] README: Settings page, and a note that `config.json` stays editable by hand. Full checks, PR, review loop until clean, merge. Delete the plan and the state file in the last commit of the feature.

## Contracts

The PRs run one after the other, so no contract is needed between parallel workers. Each PR builds on the interfaces that the previous PR merged.

## Conventions

- New keyboard code lives in `apps/desktop/src/renderer/keys/`.
- Action names in `config.shortcuts` are the `ActionId` and `LetterId` strings, in camelCase.
- Key strings use `+` between parts and `Mod` for the platform modifier.
- Labels shown to the owner come from `keyLabel`, never from hand-written strings.
- Components test through Testing Library roles and labels, as the existing tests do.
