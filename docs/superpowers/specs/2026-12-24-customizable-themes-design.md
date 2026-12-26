# Customizable themes

Status: approved by the owner on 2026-12-24.

Entries marked "(call)" are choices of the author that the owner did not make. The owner can overrule each one.

## Intent

People want sessionhub to look the way they like. Today its look is fixed in the code. With this feature, a person can restyle every section of the app, by hand in Settings or by asking the agent in a session. A theme changes colors and the styling of panels and components. It never changes the layout.

## Goals

- Every section of the app is stylable on its own.
- Each session state has its own color.
- sessionhub picks the text colors and makes sure that text stays readable on every theme.
- sessionhub ships six themes, and a seasonal one for Christmas.
- A person can keep up to five themes of their own.
- An agent can draw animations of its own for a theme.
- An agent can propose a look. The old look returns after 10 seconds unless the owner keeps the new one.

## Non-goals

- Layout: position, size, spacing and text size stay as they are.
- Free CSS, code in a theme, and images or fonts from the web.
- Animations that react to the app, such as a figure that waves when a session is done. They need code from the agent. (call)
- Sharing, importing and exporting themes. A theme is one block of JSON, so this can come later. (call)
- Following the light or dark mode of the system. (call)
- The launch animations, the logos of agents and code hosts, and windows that the system draws. (call)

## What would make this a failure

- A theme makes the app unusable, and the owner cannot get back.
- A theme makes text hard to read.
- An update of sessionhub breaks a saved theme.
- The default look changes in a way that people notice, apart from the brighter gray text described below.

## How it works today

- `apps/desktop/src/renderer/styles/tokens.css` holds the shared colors, fonts and corner sizes. Most of the 61 style files use them. The rest hard-code some colors, corners and shadows.
- Session states share colors with other parts. Working and Waiting use the accent color of links and buttons. Idle and Done share one green.
- The code view uses the fixed Shiki theme `vitesse-dark`. Diagrams use the fixed dark theme of Mermaid. A terminal reads its colors only when it opens.
- `confirm-commands.ts` opens a window that the main process draws, with a fixed style. The page cannot draw or press it.
- The daemon refuses to start with a configuration file that is not valid.

## Approaches

1. A base look with overrides per section. A theme holds known values for the whole app, and a section can replace any of them. It gives each section its own look, and pickers can edit it. People can change only the values that sessionhub offers.
2. One global palette. It is the smallest job, but every section shares one look.
3. Free CSS. It allows the most, but it cannot keep layout out, pickers cannot edit it, and themes break when internal names change.

The owner went on with approach 1 after the comparison and added the rule about text contrast.

## The theme

A theme has a name, base values, section overrides, state colors and code colors. A missing value falls back: a section to the base, and the base to the default theme. An unknown value is ignored, so a theme from a newer version still loads.

### Base values, which a section can override

| Value            | Accepts                                                                               |
| ---------------- | ------------------------------------------------------------------------------------- |
| Background       | A color, or a gradient of 2 to 4 colors with an angle                                 |
| Panel background | A color or a gradient, for cards, lists and inputs                                    |
| Border           | A color, a width from 0 to 3 px, and solid, dashed or dotted                          |
| Corners          | One roundness from square to very round, which scales the three corner sizes of today |
| Shadow           | A color and a strength, from none to strong                                           |
| Glow             | A color and a strength, from none to strong, around panels and active items           |
| Accent           | A color, for links, buttons, focus and selection                                      |
| Meaning colors   | Attention, success, danger, recording, agent and private                              |
| Fonts            | An installed font for the interface and one for code                                  |

Hover, raised and sunken backgrounds and the pale tints of each color come from these values. A person does not set them. (call)

### Sections

- Title bar
- Sidebar
- Session header and tabs
- Terminals, with the column beside them and all its tabs, such as Phases, Artifacts and Worktrees
- Overview
- Changes, also in a review session
- Git
- Reviews, the tab of a review session
- Projects
- Settings
- Dialogs, with the launcher, menus, tooltips and notifications
- Floating panel

The place decides the look, not the component. A Git item that shows inside Projects uses the values of Projects. The only exception is a dialog, a menu or a tooltip, which uses the values of Dialogs wherever it opens. (call)

Terminals accept a solid background only, because the terminal library measures contrast against one color. (call) Terminals can also set the cursor, the selection and the 16 standard terminal colors.

### State colors

Starting and Working share one color. Needs you, Waiting, Idle, Done and Ended each have their own. Archived follows Ended. In the default theme they have the colors of today. A state looks the same in every section.

### Code colors

Comment, keyword, text string, number, function, type, variable, punctuation, added line and removed line. Diagrams take their colors from the section that shows them.

## Readable text

A theme has no value for the text color. sessionhub works out the text shades of each section, from strong to faint, from its backgrounds. A dark section gets light text, and a light section gets dark text.

- All text has a contrast ratio of at least 4.5 to 1 by the WCAG 2 formula, against every background it can sit on. This includes hover, tints, added and removed lines, and a colored button. Disabled controls are exempt. (call)
- A chosen color stays exact in dots, borders and fills. Where it is used as text, sessionhub shifts its lightness to the nearest shade that passes. The editor shows both.
- The focus outline follows the same shift with a ratio of 3 to 1, so that keyboard users always see it. (call)
- A state dot below 3 to 1 gives a warning. It is not changed or refused. (call)
- A gradient is measured along its whole length. A see-through color is blended with what lies below it first.
- If no single text color passes on all the backgrounds of one section, sessionhub refuses the theme and names the section and the two colors that clash. So one section cannot mix white panels with a black background. Two sections can differ. (call)
- Text that a program prints in a terminal follows the same minimum through the `minimumContrastRatio` option of xterm.js. That library asks only half the ratio for text that the program marks as dim, and this design accepts that. (call)
- Midnight is the exception for terminals. It shows the colors of the program as they are, as today. (call)

Two gray shades of today do not pass. The faintest one scores between 3.1 and 3.8 on the solid backgrounds, and 2.7 to 2.9 on a selected line of code. The next one scores 4.49 on a hover background and 4.2 on a tint. So both become slightly brighter in the default theme, the second one by very little.

The same code decides this for the built-in themes, Settings and the agent tools, so all three give the same answer.

## The built-in themes

Each one shows a different part of what a theme can do. The names and looks are proposals, and the owner approves them in Storybook. (call)

| Name             | Look                                                                 |
| ---------------- | -------------------------------------------------------------------- |
| Midnight         | The look of today, and the default                                   |
| Daylight         | A light theme with soft shadows                                      |
| Neon             | Deep purple with a gradient sidebar, bright borders and glow         |
| Phosphor         | Near black and green, with square corners and a code font everywhere |
| Ember            | Warm browns and amber, with very round corners                       |
| Octopus's Garden | Deep water with the sessionhub octopus, fish and a reef that move    |

A built-in theme cannot be changed or deleted. Editing one starts a copy.

Christmas is a seventh built-in theme with snow, lights and a walking Santa. The Themes page marks it as "Seasonal". It is there all year, and sessionhub never applies it by itself. (call)

## Animations

A theme can hold animated drawings. Each one is an SVG file, and the theme says where it goes:

- the section
- the place: over the whole section, along its top edge, or along its bottom edge
- the opacity, and for the bottom edge the height and the distance from the edge

A drawing is a layer of the background of its section, so text always stays in front of it. The contrast rule does not count drawings. The owner decided that how well text reads over a drawing is up to the person who makes the theme.

- A browser plays an SVG image without running scripts and without loading other files. sessionhub also refuses a file that holds a script or a link to another file. (call)
- A theme can hold up to 8 drawings of at most 256 KiB each. (call)
- Terminals show no drawings, because a terminal paints its own solid background.
- A switch on the Themes page turns all animations off. They also do not show when the system asks for less motion. (call)
- The agent gives the paths of its SVG files to `propose_theme`. After "Keep", sessionhub holds its own copy, so a later change of the files does nothing. (call)
- The drawings of the Christmas theme move in steps, because each smooth animation makes the app draw the page 60 times a second. In a test, the theme uses about 16% of one processor core. It used about 30% with smooth motion, and the page without drawings uses about 6%.
- The drawings of Octopus's Garden also move in steps, but 30 times a second. The owner found 8 steps a second too rough for its slow, large movements. In a test with a graphics card, a sample page used about 31% of one processor core, and 14% with the Christmas drawings.

## The Themes page in Settings

The page is a new tab in Settings. It shows the built-in themes, then the saved themes, each as a small picture of the app in that theme. The theme in use is marked. One click on Apply changes the whole app at once, without a restart.

The editor starts from any theme. It has a list of the sections with "Whole app" first, and the values of the chosen one beside it. A small sample of the app shows each edit at once. The app itself keeps its look while the person edits. (call)

- "Save and apply" saves the theme and changes the app.
- "Save" only saves it. The app does not change.
- The app follows the saved theme that is in use. So for an edit of that theme, or a new theme that replaces it, the page offers "Save and apply" and "Save as a new theme", but not "Save". (call)
- With five saved themes, saving a new one asks which theme to replace.
- A saved theme can be renamed, edited and deleted. If the theme in use is deleted, the app returns to Midnight. (call)

A theme that is applied from Settings has no 10-second window, because the person saw the sample first. The command `sessionhub theme reset` always returns to Midnight, also when the app is hard to use. (call)

## An agent changes the look

Two tools of the sessionhub MCP server serve every agent. The names are proposals. (call)

- `read_theme` gives the theme in use, the names of the other themes, and every value with what it accepts.
- `propose_theme` takes changes on top of the theme in use or of a named theme. It can also name a saved theme to update.

The tool descriptions tell the agent to propose a look only when the owner asks for one.

1. The agent calls `propose_theme`. If the theme is refused, the answer says why, and nothing changes on screen.
2. Every window of the app takes the new look. A small window opens above the main window, names the session, and counts down from 10 seconds. It has two buttons: "Keep" and "Change back".
3. If the owner presses "Keep", the look stays. In every other case the old look returns: "Change back", a closed window, no answer in 10 seconds, or a crash of the app or the daemon.
4. The tool waits for the outcome. Its answer says if the owner kept the look, changed it back or did not answer, and lists each color that sessionhub shifted.

Rules for this flow:

- The main process draws the window with a fixed style that no theme reaches.
- The window opens without taking the keyboard focus, so a key that the owner types in a terminal cannot press "Keep". (call)
- sessionhub writes the new look to disk only after "Keep".
- One proposal can wait at a time. A second one is refused.
- If the main window is closed or minimized, the proposal is refused, because nobody can see it. (call)
- A proposal can update a saved theme, so that the owner can work on one theme with an agent in many small rounds. The window then says which theme changes, for example "Update Deep water". "Keep" writes the new look into that theme and uses it. In every other case the saved theme stays as it was.
- A proposal that names no saved theme never changes one. A kept look then shows on the Themes page as "Not saved". While the app uses it, "Save" is enough. Later, the page offers "Save and apply" and "Save". The next proposal continues from that look, because it is the theme in use. (call)
- An agent cannot update a built-in theme, and it cannot add or delete a saved theme. (call)
- If the owner applies another theme while a look is not saved, the look stays on the page until the owner saves it, deletes it, or keeps the next one. (call)

## Constraints

- The configuration file holds the themes. A theme that sessionhub cannot read falls back to Midnight and never makes the file invalid, because the daemon must still start.
- The main window opens in the background color of the theme, without a flash of another color.
- A stored theme can fail the contrast rule later, after an edit by hand or an update of sessionhub. It still loads. A section that fails uses the base values, and a base that fails uses Midnight. The Themes page says so, and the stored theme does not change. (call)
- An open terminal, code view and diagram takes a new theme at once.
- The tools work the same for each agent.
- Theme values reach the page only after sessionhub reads them as colors, numbers or font names. No text of a theme becomes CSS as it is.

## Order of the work

The owner chose to start with the built-in themes and then to test with an agent.

1. The theme format, the readable text, the sections, and the five built-in themes with a page to pick one.
2. The agent tools and the 10-second window. The owner then tries them in a real session.
3. The editor and the saved themes. The agent tools then learn to update a saved theme.
4. Animations that an agent draws. The Christmas theme comes in step 1, because its drawings are part of the app.

## Tests

- Every text and background pair of each built-in theme passes the contrast rule, apart from the terminal output in Midnight.
- A test fails when a style file hard-codes a color, apart from a list of exceptions.
- End-to-end tests with a scripted agent cover Keep, Change back, no answer, a refused theme, and an update of a saved theme.

## Left to the builder

- How values reach the sections, and how shades are computed.
- How the font lists are read. The app denies the permission for local fonts to its page today.
- The exact names in the JSON, and the exact range of each strength.
- How the code view maps its many token kinds to the code colors, as long as Midnight keeps the code colors of today, apart from shifts for contrast.
- The arrangement of the editor, in the style of the other Settings pages. The owner reviews it in Storybook.
