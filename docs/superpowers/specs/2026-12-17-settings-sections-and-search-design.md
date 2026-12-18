# Settings: subsections, search and a findable auto-fix

## Intent

The Settings page grew one setting at a time. Each tab is a flat column of fields, and some tabs start with a bare checkbox. The controls are the browser's own checkboxes, radio buttons and text boxes. The agents tab shows every field of every provider at once. Auto-fix hides in the middle of a tab called Review alerts. So the owner does not see from the Git settings that "Send new review feedback to the session to fix" is auto-fix.

The owner wants a page that is easy to scan and to search. It looks like the rest of the app, and auto-fix is easy to find on it. The approved mockups are on the UI sketch canvas, way 1: https://claude.ai/artifact/AVAvdFytcsHpKE1GaEUax8#artboard-SettingsRedesign. The controls board compares the old and new controls: https://claude.ai/artifact/AVAvdFytcsHpKE1GaEUax8#artboard-SettingsControls.

## Goals

- Each tab starts with its title and one line on what it is for. Its settings sit in titled subsections, each a card of rows.
- The sidebar lists the subsections of the selected tab under it. A click on one scrolls to it.
- A search box at the top of the sidebar finds a setting by its label, its hint or the name of its subsection or tab.
- The controls use the colors of the app: a switch for on and off, segmented buttons for two to four choices, a sunken monospace box for long text.
- Each agent provider is one collapsed line until the owner opens it.
- The GitHub tab is renamed Git. Review alerts is split: what waits for you goes to Git, auto-fix gets its own tab, and desktop notifications get a Notifications tab.
- Auto-fix is easy to find from Git. The Git tab ends with an Auto-fix card that shows On or Off and opens the Auto-fix tab. The sidebar marks the Auto-fix tab On or Off.

## Non-goals

- No change to the configuration file or its schema. Each control saves the same field as before, through the same `useSave` path, with the same approval prompt for a changed command.
- No new setting, and no setting removed.
- The Shortcuts and Prompts tabs keep their editors. They only move into the subsection layout.

## Anti-goals

- A search that shows a setting the owner cannot change from the results. Each result is the real control.
- A layout that drops a hint or an error message. Every hint and every save error that shows today still shows.
- Controls that a keyboard or a screen reader cannot use. A switch is a `button` with `role="switch"` and `aria-checked`. Segmented buttons are a `radiogroup` of `radio` buttons with arrow keys. The sidebar is a navigation list of tab buttons, with `aria-current` on the open tab, and it keeps the arrow keys, Home and End. A tab list cannot hold the links to the subsections, so it goes.

## The tabs

Every setting of today, in its new place. Labels and hints stay as they are unless the row says otherwise.

| Tab           | Subsection            | Settings                                                                                                                                         |
| ------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| General       | Launcher              | Folders that the launcher searches, Search depth, Pinned folders                                                                                 |
| General       | Apps                  | Editor command, External terminal command                                                                                                        |
| General       | Claude Code           | Claude configuration folders                                                                                                                     |
| Agents        | Providers             | One collapsed line for each agent, which opens to Start command, Resume command, Prompt arguments and Remove. Add an agent below the list        |
| Agents        | New sessions          | Default agent, Remind the agent to report its work at the end of a turn                                                                          |
| Agents        | Instructions          | Instructions for each session                                                                                                                    |
| Terminal      | Text                  | Font size, Lines kept to scroll back                                                                                                             |
| Terminal      | Mouse                 | Right click                                                                                                                                      |
| Terminal      | Shells                | Most shell rows                                                                                                                                  |
| Speech        | Model                 | Speech model, with the downloaded models and their Delete buttons                                                                                |
| Windows       | Floating panel        | Show the floating panel when the window is minimized, Run under XWayland                                                                         |
| Notifications | Desktop notifications | Show desktop notifications, Not while I look at this session, and the preview of a notification                                                  |
| Notifications | Sound                 | Play a sound, Sound with its Play button                                                                                                         |
| Git           | Pull requests         | Check GitHub for the status of pull requests, the two intervals                                                                                  |
| Git           | What waits for you    | Review threads on changed lines, Comments and review texts, Merge conflicts, Bots whose comments wait                                            |
| Git           | Auto-fix              | The Auto-fix card                                                                                                                                |
| Auto-fix      | Review feedback       | Send new review feedback to the session to fix, Send it, Your instructions with the preview of a message, Rule for sessions while auto-fix is on |
| Auto-fix      | CI results            | Tell the session about CI results, Your instructions for CI results                                                                              |
| Repositories  | New sessions          | Start new sessions in a worktree, Folder of a new session worktree, Files to copy into a new worktree                                            |
| Repositories  | Each repository       | The list of repositories with their overrides                                                                                                    |
| Prompts       | Saved prompts         | The prompt editor                                                                                                                                |
| Shortcuts     | Shortcuts             | The shortcut editor                                                                                                                              |

The order of the tabs: General, Agents, Terminal, Speech, Windows, Notifications, Git, Auto-fix, Repositories, Prompts, Shortcuts.

## Behavior

- A row has its label and hint on the left and its control on the right. Long text, folder lists and other wide controls span the row below the label.
- Some settings have effect only while a switch is on. While that switch is off, such a setting shows faded, and the owner can still change it. The section below names each such setting.
- Search starts at the first typed character. It matches, without case, the label and hint of a setting, and the title of its subsection and its tab. A match on a subsection or tab title shows the whole subsection. The page then lists the matching subsections under the name of their tab, which opens the tab, and shows only the matching rows of each. Each tab in the sidebar shows its count of matches. A search with no match says so. Clear the search, or a click on a tab, ends it.
- Some subsections hold an editor of their own: Providers, Speech model, Each repository, Saved prompts and Shortcuts. Such a subsection matches as a whole, on its title and on a list of words that it names.
- The Auto-fix card shows "Auto-fix" with an On or Off mark. One line says what goes to the session now, from the two switches of the Auto-fix tab and Send it. The button of the card opens the Auto-fix tab.
- `SectionId` becomes `general`, `agents`, `terminal`, `speech`, `windows`, `notifications`, `git`, `autofix`, `repositories`, `prompts`, `shortcuts`. Callers that open Settings at a section use the new ids.

## Settings that depend on a switch

| Setting                                                             | Switch                                               |
| ------------------------------------------------------------------- | ---------------------------------------------------- |
| The two intervals                                                   | Check GitHub for the status of pull requests         |
| Sound                                                               | Play a sound                                         |
| Not while I look at this session                                    | Show desktop notifications                           |
| Run under XWayland                                                  | Show the floating panel when the window is minimized |
| Folder of a new session worktree, Files to copy into a new worktree | Start new sessions in a worktree                     |
| Send it, Your instructions, Rule for sessions while auto-fix is on  | Send new review feedback to the session to fix       |
| Your instructions for CI results                                    | Tell the session about CI results                    |

## Details

- Auto-fix is On when its switch for review feedback is on. The switch for CI results does not change the mark. The card in Git and the mark in the sidebar read the same configuration fields as the Auto-fix tab. The button of the card selects the Auto-fix tab and does not scroll.
- A faded row only changes its look. Its control is not disabled.
- Search does not look in previews or in the values of fields. It looks only in labels, hints, and the titles of subsections and tabs.
- The words of the subsections that match as a whole:
  - Providers: agent, provider, claude, codex, gemini, command, resume, prompt arguments.
  - Speech model: speech, voice, model, moonshine, parakeet, download.
  - Each repository: repository, worktree, override, files to copy.
  - Saved prompts: prompt, saved, bar.
  - Shortcuts: shortcut, key.
- The counts of the sidebar and the message for no match come from the rendered page. After each change of the search, the page counts the settings that show in each tab.
- A field saves its text when it loses the focus. A click in the search box takes the focus, so a text that the owner typed saves before the search starts.
- The sidebar lists the subsections of the tab that shows. A click scrolls the panel to the subsection. Nothing marks the subsection while the owner scrolls.
- Ctrl F works anywhere on the Settings page, also in a text field.
- No stored value or link holds a section id. Only the code that opens Settings uses the ids, so the old ids need no mapping.
- Choices of two to four short options become segmented buttons: Right click, Most shell rows, and Send it. Default agent, Sound, and the worktree choice of a repository stay lists that open on click, with the new look. The speech models become cards with a round mark.
- Number fields, text fields and folder lists keep their behavior and get the new look.
- The collapsed line of a provider shows its name, a Default mark on the default agent, its start command, and "cannot resume" when it has no resume command.
- The canvas is the reference for spacing and for the look. The tokens in `tokens.css` give the colors.
- The tests of Review alerts and of the Settings view move with their settings. The builder can split `ReviewAlertsSection.tsx` into a file for each new tab.

## Approaches

1. Restyle and regroup the components that exist, and search them in place (chosen). The field components in `fields.tsx` get the new look. A `SettingsGroup` component gives a subsection its title, its description and its card. During a search, the page renders the subsections of every tab. Each field hides itself when it does not match. The field already holds its label and hint, so no second list of labels exists to drift from the controls.
2. A central list of every setting, which both the page and the search read. Search would be simple. But the labels and hints would then live in that list and in the components. The other way, every section becomes data, which rewrites each section.
3. A search over the text of the rendered page. It needs no new structure, but it finds words in previews and in values, and it cannot say which setting a word belongs to.

## Decisions left to the builder

These are my calls, from the mockups. The owner can correct them while reading:

- Ctrl F focuses the search box while Settings is open.
- The subsection links in the sidebar scroll the panel, they do not filter it.
- The look follows the mockups: 34 by 20 pixel switches, the app's accent for on and for the selected choice, `--bg-sunken` and the mono font for long text.
- Settings ships as one pull request, built in four tasks: the controls, the layout and tabs, the providers, and the sidebar with search.
