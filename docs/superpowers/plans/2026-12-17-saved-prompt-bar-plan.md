# Saved prompt bar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner saves prompts in Settings and sends one to the agent from a bar under the terminal (issue #161).

**Architecture:** `config.prompts` holds the list. A new request, `sessions.sendPrompt`, types the text into the agent through `sendToAgent`, which gets a `submit` option. The renderer gets a `prompts` shortcut action, a `PromptBar` in the agent column of `TerminalView`, and a `PromptsSection` in Settings.

**Tech Stack:** TypeScript, zod, React, vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-17-saved-prompt-bar-design.md`

## Global Constraints

- Default key: `Alt+P`. On macOS: `Ctrl+Alt+P`.
- The daemon types the text with `toInputText`, the same as every other message. No agent-specific code.
- The text always goes to the agent terminal of the session.
- A prompt with an empty name or empty text (after trim) stays in `config.json`, and the bar does not show it.
- Keys 1 to 9 jump to the first nine shown prompts.
- One PR, `Closes #161`. Commits end with `(#161)`.
- Run tests through the bounded wrapper (memory: bounded-heavy-commands), `--memory 4G --cpus 4` for targeted files.

## Review Focus

- Alt+P pressed while a text field of the app has the focus (for example the rename field): `appShortcut` returns null for Alt keys in a text field, so the bar does not open. That is the expected result. Task 2 pins it.
- Enter pressed twice fast in the bar: the bar closes on the first send, so it sends once. Task 4 pins it.
- The agent stops while the bar is open: the send returns false, the bar shows "The agent does not run." and stays open. Task 4 pins it.
- A prompt with line breaks: the daemon turns them into soft new lines, and it presses Enter once at the end. Task 1 pins it.
- The session changes while the bar is open: when another session opens, the bar closes, because it belongs to one session. Task 4 pins it.

---

### Task 1: Config entry and `sessions.sendPrompt`

**Files:**

- Modify: `packages/protocol/src/config.ts` (new `prompts` entry, after `shortcuts`)
- Modify: `packages/protocol/src/methods.ts` (beside `sessions.choose`)
- Modify: `packages/daemon/src/sessions/session-service.ts` (`sendToAgent`, new `sendPrompt`)
- Modify: `packages/daemon/src/daemon.ts` (register the method)
- Modify: `apps/desktop/src/main/renderer-methods.ts` (allow it)
- Test: `packages/protocol/src/config.test.ts`, `packages/daemon/test/daemon.test.ts`

**Interfaces:**

- Produces: `Config['prompts']: Array<{ name: string; text: string }>`. The default is `[]`.
- Produces: `'sessions.sendPrompt': { params: { sessionId: string; text: string; submit: boolean }; result: boolean }`.
- Produces: `SessionService.sendToAgent(sessionId: string, text: string, options?: { submit?: boolean }): boolean` (submit defaults to true).
- Produces: `SessionService.sendPrompt(sessionId: string, text: string, submit: boolean): Promise<boolean>`.

- [ ] **Step 1: Write the failing tests**
  - config: `configSchema.parse({}).prompts` equals `[]`. A list of two prompts parses unchanged, also one with empty text.
  - daemon, next to the `sessions.choose` tests: with a running agent, `sendPrompt` with `submit: true` and text `"a\nb"` writes `"a\x1b\rb"` and then `"\r"` to the agent terminal and returns true. With `submit: false`, it writes the text and no `"\r"`. With no running agent, it returns false and writes nothing. After a send with submit, a session in `needs_you` becomes `working` with no attention, as after `sessions.choose`. After a send without submit, the state does not change.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** `prompts: z.array(z.object({ name: z.string(), text: z.string() })).default([])` with a doc comment. With `submit === false`, `sendToAgent` skips the Enter write. `sendPrompt` calls `refreshAgents()` first, like `chooseOption`, and on a submitted send sets `state: 'working', attention: null` and notifies `sessions`.
- [ ] **Step 4: Run the tests and see them pass.** Also `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat(daemon): send a saved prompt to an agent, with or without Enter (#161)`

### Task 2: The `prompts` shortcut action

**Files:**

- Modify: `apps/desktop/src/renderer/keys/shortcuts-map.ts` (`ActionId`, `defaultShortcuts`)
- Modify: `apps/desktop/src/renderer/shortcuts.ts` (`appActions`)
- Modify: `apps/desktop/src/renderer/features/settings/ShortcutsSection.tsx` (label `Open the saved prompts`)
- Test: `apps/desktop/src/renderer/keys/shortcuts-map.test.ts`, `apps/desktop/src/renderer/shortcuts.test.ts`

**Interfaces:**

- Produces: `appShortcut` returns `'prompts'` for Alt+P from the terminal. `ActionId` includes `'prompts'`.

- [ ] **Step 1: Write the failing tests.** Default is `Alt+P` on `other` and `Ctrl+Alt+P` on `mac`. If a test checks that no two defaults share a key, it covers the new action too. `appShortcut` gives `'prompts'` for Alt+P with `inTextField` false, and null with `inTextField` true.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** `feat(desktop): add a shortcut that opens the saved prompts (#161)`

### Task 3: The keys of the bar, as pure functions

**Files:**

- Create: `apps/desktop/src/renderer/features/prompts/prompt-bar.ts`
- Test: `apps/desktop/src/renderer/features/prompts/prompt-bar.test.ts`

**Interfaces:**

- Produces: `type SavedPrompt = { name: string; text: string }`.
- Produces: `shownPrompts(prompts: SavedPrompt[]): SavedPrompt[]`: drops a prompt whose name or text is empty after trim.
- Produces: `promptBarKey(input: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }, index: number, count: number): { kind: 'pick'; index: number } | { kind: 'send'; submit: boolean } | { kind: 'close' } | null`.

- [ ] **Step 1: Write the failing tests.** ArrowRight and ArrowDown go to the next prompt and wrap. ArrowLeft and ArrowUp go back and wrap. `'3'` with 4 prompts picks index 2, `'5'` with 4 prompts gives null. Enter gives `send` with `submit: true`, Shift+Enter gives `submit: false`. Escape gives `close`. With `count` 0, only Escape does something. A key with Ctrl, Alt or Meta gives null, so app shortcuts still work.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** `feat(desktop): decide what a key does in the prompt bar (#161)`

### Task 4: The prompt bar in the terminal view

**Files:**

- Create: `apps/desktop/src/renderer/features/prompts/PromptBar.tsx`, `PromptButton.tsx`, `Prompts.module.css`
- Modify: `apps/desktop/src/renderer/features/terminal/TerminalView.tsx` (header button beside `SpeechControls`, bar under the agent `TerminalPane`)
- Modify: `apps/desktop/src/renderer/features/session/SessionView.tsx` (pass the props through)
- Modify: `apps/desktop/src/renderer/App.tsx` (state, the `prompts` action, opening Settings at a section)
- Modify: `apps/desktop/src/renderer/features/settings/SettingsView.tsx` (App passes `initialSection`)
- Test: `apps/desktop/src/renderer/features/prompts/PromptBar.test.tsx`

**Interfaces:**

- Consumes: Task 1 `sessions.sendPrompt`, Task 2 `'prompts'`, Task 3 `shownPrompts`, `promptBarKey`.
- Produces: `PromptBar({ sessionId, prompts, onClose, onOpenSettings }: { sessionId: string; prompts: SavedPrompt[]; onClose: () => void; onOpenSettings: () => void })`.
- Produces: `TerminalView` props `promptsOpen: boolean` and `onPrompts: (open: boolean) => void`. App keeps the id of the session whose bar is open. When another session opens, the bar closes.

- [ ] **Step 1: Write the failing tests** (`PromptBar.test.tsx`, with the `request` mock that `Overview.test.tsx` uses):
  - On mount the bar has the focus. It shows one button per shown prompt and the full text of the picked one.
  - ArrowRight then Enter calls `sessions.sendPrompt` with the second text and `submit: true`, then `onClose`.
  - Shift+Enter sends with `submit: false`. A click sends with `submit: true`, a Shift+click with `submit: false`.
  - Enter twice sends once.
  - A `false` result shows "The agent does not run." and does not call `onClose`.
  - Escape calls `onClose` and sends nothing.
  - With no shown prompts, the bar shows "No saved prompts yet." and a button "Add them in Settings" that calls `onOpenSettings`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** The bar is a `role="group"` with `aria-label="Saved prompts"` and `tabIndex={-1}`, focused on mount. Its `onKeyDown` uses `promptBarKey` and stops the events that it uses. The chips are buttons with `aria-pressed`. On close, App moves the focus back to the agent zone (`goToZone(agentZone)`). The header button uses `IconButton`, label "Saved prompts" with the key from `useShortcuts().label('prompts')`, and `onMouseDown` prevents the focus move, like `MicButton`. If `Icon.tsx` has no list icon, add one. The slide-up uses a CSS animation that `prefers-reduced-motion` turns off. Follow the sketch boards PromptBar and PromptSettings.
- [ ] **Step 4: Run the tests and see them pass.** Then the `TerminalView` and `App` tests, which must still pass.
- [ ] **Step 5: Commit** `feat(desktop): open saved prompts in a bar under the agent terminal (#161)`

### Task 5: The Prompts section in Settings

**Files:**

- Create: `apps/desktop/src/renderer/features/settings/PromptsSection.tsx`
- Modify: `apps/desktop/src/renderer/features/settings/SettingsView.tsx` (section `prompts` after `shortcuts`)
- Test: `apps/desktop/src/renderer/features/settings/PromptsSection.test.tsx`

**Interfaces:**

- Produces: `PromptsSection({ prompts, error, onSave }: { prompts: SavedPrompt[]; error?: string; onSave: (prompts: SavedPrompt[]) => void })`.

- [ ] **Step 1: Write the failing tests.** Typing in a name or text field calls `onSave` with the changed list. "Add prompt" adds `{ name: '', text: '' }` at the end. Move up and move down swap rows, and the first row has no enabled move up. Delete removes the row. The section shows the key of the `prompts` shortcut.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** Follow `ShortcutsSection` and `fields.tsx` for the look. Save on change, as the other sections do, with `save('prompts', …)`.
- [ ] **Step 4: Run and see them pass.** Then the whole suite, typecheck, both lints and the build.
- [ ] **Step 5: Commit** `feat(desktop): edit the saved prompts in Settings (#161)`
