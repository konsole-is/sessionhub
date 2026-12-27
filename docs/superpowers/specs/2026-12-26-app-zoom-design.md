# Zoom for the whole app

The owner approved this design on 2026-12-26, after they tried three controls in Storybook.

## Problem

Only the font size of the terminals can change. The text, the icons and the spacing of the rest of the app have a fixed size, which is too small for some people and some screens.

## Goals

- One setting makes everything in sessionhub bigger or smaller, in steps of 5%, from 75% to 200%.
- A change shows at once and stays after a restart.
- Keys change the zoom from anywhere, also when Settings is hard to read.

## Not in this design

- A zoom of its own for each window or each pane.
- A change to the terminal font size. That setting stays, and the zoom applies on top of it.

## Design

- The configuration holds `zoom`, in percent, with 100 as the default.
- The main process applies it with the page zoom of Electron, to the main window and to the floating panel. The windows that confirm a command or a look open at the zoom of their parent.
- The floating panel and the confirmation windows grow with the zoom, up to the size of the screen. The main window keeps its size.
- The setting is at the top of **Settings** > **General**, under Accessibility: a minus button, the percentage, a plus button and Reset. The number changes on each click. The app follows after a short pause, so that the button does not move away from the pointer between two clicks.
- Ctrl + zooms in, Ctrl − zooms out and Ctrl 0 resets, with Command on macOS. The owner can change them under Shortcuts. The plus and the minus match the character and not the position of the key, because they sit on other keys outside the US layout.
- On macOS, the system draws the window buttons at a fixed size, so the title bar keeps its size on the screen.

## Approaches

- The page zoom of Electron. Chosen: it scales text, icons, spacing, media queries and terminals together.
- Bigger font sizes. Rejected: icons, spacing and fixed widths stay small.
- The CSS property `zoom` on the page. Rejected: code that places popups or reads the pointer in the terminal mixes scaled and unscaled pixels.

For the control, a slider and a list were the alternatives. The owner chose the buttons.
