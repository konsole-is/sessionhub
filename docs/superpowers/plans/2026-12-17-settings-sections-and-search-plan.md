# Settings: subsections, search and an Auto-fix tab, implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the Settings page into titled groups with app-styled controls, collapsed providers, a sidebar that lists the groups of the open tab, a search, and an Auto-fix tab that the Git tab points to.

**Architecture:** The field components in `fields.tsx` share one row layout (`SettingRow`) and get the new controls. A static list of tabs and their groups (`tabs.ts`) feeds the sidebar, the tab headers, the group titles and the search words. `SettingsGroup` renders one group. Search renders every tab, and each `SettingRow` hides itself when it does not match.

**Tech Stack:** React 19, CSS modules, vitest with Testing Library and jest-dom, Storybook stories.

**Spec:** `docs/superpowers/specs/2026-12-17-settings-sections-and-search-design.md`

**Issue:** #179

## Global Constraints

- No change to `packages/protocol` or to any saved field. Every control saves through the `save(field, change)` of `useSave`, with the same field key as today, so errors still show by that key.
- Every label and hint of today stays word for word, except the hints that the spec moves into a group description.
- Colors come from `apps/desktop/src/renderer/styles/tokens.css`. No new color values.
- Commits: `<type>(desktop): <summary> (#179)`.
- Heavy commands through the bounded wrapper of `feature-dev-workflow:bounding-heavy-commands`.

## Review Focus

1. A save that the owner cancels or that the schema refuses, on the new switch and segmented controls: the control shows the saved value and the error, as the checkbox and radio did.
2. A text field with an unsaved edit when the search starts: the edit saves on blur and is not lost when the page re-renders all tabs.
3. Keyboard: Tab reaches each switch and the selected segment. Arrow keys move between segments and save. Arrow keys, Home and End move between tabs.
4. Search for a word in a group title (such as "sound") shows the whole group. Search for a word in a hint shows only that row. A search with no match says so.
5. The XWayland row exists only on Linux. On other platforms the Floating panel group still renders without it.

---

### Task 1: New controls in one row layout

**Files:**

- Modify: `apps/desktop/src/renderer/features/settings/fields.tsx`, `FolderList.tsx`, `Settings.module.css`
- Test: `apps/desktop/src/renderer/features/settings/fields.test.tsx` (new), and each test that finds a checkbox or radio

**Interfaces:**

- Produces: `SettingRow({ label, labelFor?, labelId?, hint, error, wide?, faded?, children })`. Every field renders through it. `wide` puts the control under the text. `faded` sets the class `faded` (opacity 0.45) and nothing else.
- Every field component gains the optional prop `faded?: boolean`.
- `CheckSetting` renders `<button type="button" role="switch" aria-checked aria-labelledby aria-describedby>`. A click saves `!checked`.
- `RadioSetting` renders a `role="radiogroup"` labelled by its label, of `role="radio"` buttons with `aria-checked`, a roving `tabIndex`, Left/Right/Up/Down that move and save.
- `TextAreaSetting` and `FolderList` are `wide` rows. The text box is sunken and monospace.

- [ ] **Step 1: Write failing tests in `fields.test.tsx`**: `CheckSetting` is a switch named by its label, with `aria-checked` from `checked`, and a click calls `onSave(!checked)`; `RadioSetting` exposes a radiogroup of radios, a click on the other radio saves it, and ArrowRight from the selected radio saves and focuses the next one. `faded` gives the row the class `faded` and the control stays enabled.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement `SettingRow` and the new controls**, then update the tests that used `getByRole('checkbox')` or `getByRole('radio')` with a click on a label to use the switch and radio roles.
- [ ] **Step 4: Run the settings tests and see them pass.**
- [ ] **Step 5: Commit** `feat(desktop): draw the settings controls in the colors of the app (#179)`.

### Task 2: Tabs, groups and the Auto-fix, Git and Notifications tabs

**Files:**

- Create: `tabs.ts`, `SettingsGroup.tsx`, `GitSection.tsx`, `AutoFixSection.tsx`, `NotificationsSection.tsx` and their tests (`GitSection.test.tsx`, `AutoFixSection.test.tsx`, `NotificationsSection.test.tsx`)
- Delete: `ReviewAlertsSection.tsx`, `ReviewAlertsSection.test.tsx` (their tests move to the new files)
- Modify: `SettingsView.tsx`, `SettingsView.test.tsx`, `SettingsView.stories.tsx`, `RepositoriesSection.tsx`, `SpeechSection.tsx`, `ShortcutsSection.tsx`, `PromptsSection.tsx`, `Settings.module.css`, `App.tsx` only if a section id it uses changes

**Interfaces:**

- `tabs.ts` exports `type SectionId = 'general' | 'agents' | 'terminal' | 'speech' | 'windows' | 'notifications' | 'git' | 'autofix' | 'repositories' | 'prompts' | 'shortcuts'`, `type GroupId`, and `settingsTabs: ReadonlyArray<{ id: SectionId. Label: string. Description: string. Groups: ReadonlyArray<{ id: GroupId. Title: string. Description?: string. Words?: readonly string[] }> }>`. The groups and their order follow the table of the spec. `words` is set for the groups that match as a whole (spec, Details).
- `SettingsGroup({ id: GroupId, children, card = true })` renders `<section id={'settings-' + id} aria-labelledby>` with an `h3` title and its description from `settingsTabs`, and the children in a card when `card`.
- `SettingsView` re-exports `SectionId` from `tabs.ts`. The page shows the tab's label as an `h2` and its description under it.
- `AutoFixCard({ reviews, onOpen })` in `GitSection.tsx`: text "Auto-fix", an On or Off mark (On when `reviews.autoFix || reviews.ciResults`), one line of what it sends, and a button "Auto-fix settings" that calls `onOpen`.

- [ ] **Step 1: Write failing tests**: each tab of the spec shows its `h2` and the `h3` of each of its groups in order. The Git tab holds the waits settings and the Auto-fix card, and the card's button opens the Auto-fix tab. The card says On while only `ciResults` is on and Off when both are off. The Notifications tab holds the notification settings and their preview. The moved tests of Review alerts pass in their new files. The faded rows of the spec's table get `faded` while their switch is off.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement `tabs.ts`, `SettingsGroup` and the three new sections. Regroup General, Agents (without the provider change), Terminal (Right click and Most shell rows as segmented `RadioSetting`), Speech, Windows, Repositories, Prompts and Shortcuts into their groups. Update the stories to one story for each new tab.**
- [ ] **Step 4: Run the settings tests and the App tests and see them pass.**
- [ ] **Step 5: Commit** `feat(desktop): split Settings into titled groups, with Git, Auto-fix and Notifications tabs (#179)`.

### Task 3: Collapsed agent providers

**Files:**

- Modify: `SettingsView.tsx` (the Agents section), `Settings.module.css`
- Test: `SettingsView.test.tsx`

**Interfaces:**

- The Providers group is a card of rows. Each row is a `button` with `aria-expanded`, named by the agent, showing its name, a "Default" mark on the default agent, its start command, and "cannot resume" when `resume` is null. Open, it shows the three text fields and the Remove button of today. All rows start closed. The add form ends the card.

- [ ] **Step 1: Write failing tests**: the provider rows start closed and show the start command. A click opens the row and shows Start command, Resume command and Prompt arguments. An edit there saves as before. Gemini with no resume command shows "cannot resume".
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement the rows.**
- [ ] **Step 4: Run the settings tests and see them pass.**
- [ ] **Step 5: Commit** `feat(desktop): collapse each agent provider in Settings to one line (#179)`.

### Task 4: Sidebar groups and search

**Files:**

- Create: `search.ts` (the context and the match rule), `SettingsSearch.test.tsx`
- Modify: `fields.tsx` (`SettingRow` reads the search), `SettingsGroup.tsx`, `SettingsView.tsx`, `SettingsView.test.tsx`, `Settings.module.css`

**Interfaces:**

- The sidebar is `<nav aria-label="Settings sections">` with a search box (`type="search"`, label "Search settings") and a list of tab buttons. The selected tab has `aria-current="page"`. Arrow keys, Home and End move the selection as today. Under the selected tab, a list of links (`href="#settings-<group>"`) to its groups. A click scrolls the panel to the group. The tab Auto-fix shows an On or Off mark, by the rule of the card.
- `search.ts`: `matches(query: string, ...texts: Array<string | undefined>): boolean` (case-insensitive substring of any text) and `SearchContext` with `{ query: string. Whole: boolean }`.
- During a search the panel renders every tab, each under its label as a button that opens it. `SettingsGroup` provides `whole` when its title, description, words or tab label match. A group with `words` never filters its rows. `SettingRow` sets `hidden` and `data-setting` when it does not match by label or hint and the group is not whole. A group with no visible row and not whole is hidden. After each render the panel counts, per tab, the visible `[data-setting]` rows plus the visible groups with `words`, and the sidebar shows each count. No match shows "No setting matches.". Ctrl F on the page focuses the search box.

- [ ] **Step 1: Write failing tests**: the sidebar lists the groups of the open tab as links. A search for "sound" shows the Sound group under Notifications with working controls and a count of 2 on Notifications. A search for "XWayland"-free hint text such as "focused window" shows only that row. A search for "codex" shows the Providers group; "zzz" says "No setting matches."; Clear the search and a tab click end the search; Ctrl F focuses the search box. An unsaved text edit saves when the search box takes the focus.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement**, and replace the `tab` role queries in the tests with the tab buttons of the navigation.
- [ ] **Step 4: Run the whole suite, typecheck and lint and see them pass.**
- [ ] **Step 5: Commit** `feat(desktop): search Settings and list the groups of a tab in the sidebar (#179)`.
