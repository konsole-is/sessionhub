# Answer options: the owner answers an agent's question with a button

## Intent

An agent ends a turn with `end_turn`, `waiting_for: "answer"`, and a one-line question. The overview then shows "Needs you" with the question, and the owner types the answer in the terminal. Many questions have a few short answers, such as "Merge now" or "Wait for CI". The owner wants to answer those with one click in the overview. A question that needs a longer answer stays as it is today: the owner reads the output in the terminal and types there.

## Goals

- `end_turn` takes an optional list, `options`: two to four short answers to `question`.
- When the turn ends with options, the "Needs you" panel of the overview shows one button for each option, under the question.
- A click types the text of that option into the agent as a message, the same way that `send_to_session` types a message. The session then counts as working.
- A question without options shows as it does today.

## Non-goals

- A free-text answer in the overview. The terminal stays the place for that.
- Buttons in desktop notifications.
- A tool that blocks the turn until the owner answers.
- Guessing options from the text of a question.

## Constraints

- The feature belongs to the sessionhub tools, not to one agent. Any agent that calls `end_turn` can send options.
- `options` is allowed only with `"answer"`. Each option is one line of 1 to 60 characters. The list holds 2 to 4 options with no duplicates.
- If the session no longer waits on that question, the daemon refuses the click. This happens, for example, after the owner answered in the terminal. If the agent does not run, the daemon also refuses the click. The overview then shows an error and asks the owner to answer in the terminal.
- A second click on the same question is refused, as for the permission buttons.

## Approaches

1. An approve-or-deny flag on `end_turn`. Rejected: the owner wants answers other than yes and no.
2. A list of short answer options on `end_turn`. Chosen: it covers approve and deny, it uses the existing "Needs you" state and the existing way to type a message into an agent.
3. A separate tool that blocks until the owner clicks, and returns the answer as its result. Rejected: an MCP call can time out during a long wait. The session also shows as working while it waits for the owner. And the tool repeats what `end_turn` does.

## Design

`end_turn` gets `options: string[]`, validated as above. `TurnEnd` keeps the options next to the question. At `Stop`, the adapter sets the session to `needs_you` with kind `question`, as today. It also stores the options in a new session field, `attentionOptions`. A new column, `attention_options`, holds them as JSON. The store clears `attentionOptions` whenever it clears `attention`, as it does for `attentionKind`.

A new request, `sessions.choose`, takes the session id and the index of the option. The daemon makes sure that the session is `needs_you` with kind `question` and has that option. Then it types the text of the option into the agent with `sendToAgent`, and sets the session to working with no attention. If it typed nothing, it returns false.

The "Needs you" panel shows the buttons for a question with options. If a short answer is enough, the agent gives options. The tool description of `end_turn`, the server instructions and the sessionhub skill say so.

## Left to the builder

- The look of the buttons: the first option as the primary button, the others as plain buttons.
- The exact text of the tool description.
