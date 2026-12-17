# Saved prompts: send a standing order to a session with one key

## Intent

The owner types the same long orders into sessions again and again. One example: "work autonomously, review locally, open the PR, loop Copilot reviews until clean, then merge". Another is "run the review loop". These are standing orders: they change how the agent continues, often in the middle of a session. The owner wants to save them once and send one with one or two key presses, with the text exact and whole.

## Goals

- The owner keeps a list of saved prompts in Settings. Each prompt has a short name and its text.
- A shortcut, Alt+P by default, opens a prompt bar that slides up under the agent terminal. A list button in the agent header, beside the mic button, also opens it.
- In the bar, the left and right arrows pick a prompt. Keys 1 to 9 jump to a prompt. The full text of the picked prompt shows under the names.
- Enter, or a click, types the text into the agent and presses Enter.
- Shift+Enter, or Shift+click, types the text into the agent's input box without Enter, so that the owner can add to it first.
- Esc closes the bar and gives the keyboard back to the terminal.

## Non-goals

- A different list for each repository. The examples of the owner describe how they work, not one codebase.
- Placeholders in a prompt, such as `{branch}`.
- Prompts in the launcher, the overview, or the floating panel.
- Sending a prompt to a shell tab.

## Constraints

- sessionhub supports more than one agent, so the feature must work for any agent. The daemon types the text the same way that it types a message for the answer buttons. It never uses a feature of one agent.
- The text arrives exactly as saved. Line breaks become soft new lines, which add a line without sending. Control characters are dropped, so a prompt cannot press Escape, Tab, or Ctrl+C.
- Also when a shell tab has the focus, the text goes to the agent terminal of the session.
- While the bar is open, it takes the arrow keys, Enter, and Esc. The terminal does not get them.
- If the agent does not run, the daemon types nothing. The bar then shows a message, and it stays open.

## Approaches

1. A new bar in the terminal pane, and the daemon types the text. Chosen. It matches the bar that the owner described, and it reuses the tested way to type into an agent.
2. The same bar, but the app writes the keystrokes to the terminal itself. Rejected. The app then needs its own copy of the text cleaning, and it must find the agent terminal among the shell tabs.
3. A "Send prompt" mode in the launcher. Rejected. The launcher opens in the middle of the window. It also needs a search before a pick, so it is slower than the arrow keys.

## Design

`config.json` gets a new entry, `prompts`: an ordered list of `{ name, text }`, empty by default. A prompt with an empty name or empty text stays in the list, so that a half-typed prompt in Settings is not lost. The bar does not show it.

A new request, `sessions.sendPrompt`, takes the session id, the text, and `submit`. The daemon calls `sendToAgent`, which gets an option to leave out the Enter. If the agent does not run, the request returns false. After a send with Enter, the state of the session changes the same way as after a click on an answer button.

The shortcuts get a new action, `prompts`. The default is Alt+P, and Ctrl+Alt+P on macOS, because Option and a letter type a character there. The Shortcuts section of Settings lists the action, and you can change it there.

A new section of Settings, Prompts, comes after Shortcuts. It shows one row for each prompt: a number, the name, the text, buttons to move the row up or down, and a delete button. An "Add prompt" button adds a row. The section shows the key that opens the bar. A field saves when it loses the focus, as in the other sections.

The prompt bar lives in the agent pane of the terminal view. It is hidden until the shortcut or the header button opens it. When the list is empty, the bar says so and links to the Prompts section of Settings. The sketch is in the sessionhub UI canvas, boards PromptBar and PromptSettings.

## Left to the builder

- The look of the bar and of the rows in Settings, within the sketch.
- The words of the empty state and of the error message.
