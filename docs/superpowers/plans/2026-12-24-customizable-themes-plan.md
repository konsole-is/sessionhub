# Customizable themes implementation plan

**Goal** Let people restyle every section of sessionhub, by hand or with an agent, with text that stays readable. See [the design](../specs/2026-12-24-customizable-themes-design.md) and [#447](https://github.com/konsole-is/sessionhub/issues/447).

**Architecture** `packages/protocol/src/themes` turns a theme into style values for each section and names the sections without a readable text color. The desktop app, the daemon and the CLI import it from `@sessionhub/protocol/themes`. The renderer writes the values as one style sheet, and components read only custom properties. Each part is one pull request into `main`, one after the other. The local branch `themes-preview` holds the approved page and editor until parts 2 and 4 take them.

## Conventions

- A theme is data. Its values become CSS only after `readTheme` read them as colors, numbers or font names.
- `Place` is a section or `base`. `data-section` in the page names the section. The place decides the look, not the component.
- `--X` is the chosen color for dots, borders and fills. `--X-text` is the readable shade for text. `--on-X` is text on that color.
- `clash` is a place without a readable text color. `shift` is a chosen color that text shows in another shade.
- A drawing is a named SVG. A theme holds its name, never its content.
- The configuration key is `theme`: `{ use, kept, saved, animations }`. A value that cannot be read falls back and never makes the file invalid.

## Review focus

- A stored theme from a newer version, or one edited by hand, with missing and wrong values: the app starts with a complete look.
- A font name or color with CSS in it: it never reaches the style sheet.
- A main window that closes, or a daemon that stops, while a proposal waits: the old look returns.
- A person who changes another setting while a proposal waits, or in a second window: neither change is lost.
- An open terminal, code view and diagram when the theme changes: they follow without a reopen.

## 1. Look of each section and readable text (#448)

- [ ] Move `theme.ts`, `color.ts`, `resolve.ts` and the theme data to `packages/protocol/src/themes`. A drawing becomes `drawing: string`, and the renderer holds the SVG of each built-in one. `themeCss(theme, scope?)` stays in the renderer.
- [ ] Add `readTheme(value: unknown, fallback: Theme): Theme`. Test missing, unknown and wrong values, and text that tries to leave a CSS value.
- [ ] Test the contrast promise against the built-in themes from outside: each text value against each background value of the same place, with the WCAG formula written in the test.
- [ ] Use the shades of Midnight for a place with the backgrounds of Midnight, not for the id, so that a copy with another accent keeps them.
- [ ] Render `ThemeStyles` in `main.tsx` and in Storybook. Keep in `tokens.css` only values that no theme sets.
- [ ] Add the missing sections (notifications, file page), let diagrams follow the theme, and let chat corners follow the corner setting.
- [ ] Add the test that finds fixed colors in style files, with a reason for each exception.

## 2. Pick a built-in theme (#449)

- [ ] Add `theme.use` and `theme.animations` to the configuration, both read with a fallback. Add `themeInUse(config)`.
- [ ] Bring the Themes page from the preview as a picker. Apply saves the configuration. Both windows follow a change of it.
- [ ] Open the main window in the ground color of the theme, read from the file as `readSetting` does.
- [ ] Add `sessionhub theme reset`, with and without a daemon. Document it.
- [ ] Add an app test: apply a theme, restart, and find it again.

## 3. An agent restyles the app (#450)

- [ ] Add `ThemeProposals` in the daemon: one waiting proposal, its deadline, and its end on an answer, a timeout or a lost app. The app reports whether it can show a proposal.
- [ ] Add `read_theme` and `propose_theme` with their schemas, and explain them in the skill. The answer lists the outcome and the shifts.
- [ ] Draw the window in the main process beside `confirm-commands.ts`, without focus. Broadcast the look to try to each window.
- [ ] Write `theme.kept` after "Keep" only. Fall back per section when a stored theme no longer passes.
- [ ] Add end-to-end tests with the scripted agent: keep, change back, no answer, refused.

## 4. Editor and saved themes (#451)

- [ ] Bring the editor from the preview, on top of `theme.saved`. Keep the sample in view while the page scrolls.
- [ ] Add save, save and apply, replace, rename and delete, and the "Not saved" banner.
- [ ] Let `propose_theme` name a saved theme to update.

## 5. Drawings from an agent (#452)

- [ ] Store checked copies of SVG files in the state folder by their hash. Refuse scripts, handlers, links and large files.
- [ ] Give the renderer the content of a stored drawing. Delete copies that no theme uses.
- [ ] Lower the cost of the Christmas drawings, and measure it before and after.
- [ ] Remove the plan and the state file.
