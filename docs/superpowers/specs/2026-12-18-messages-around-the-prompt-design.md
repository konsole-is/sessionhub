# Messages to an agent without the terminal prompt

## Intent

The daemon types each message for an agent into its terminal and presses Enter. The owner types in the same input box. When a message arrives while the owner writes, the message joins the draft and both are submitted. The owner wants messages to arrive without this.

## Goals

- A message from sessionhub or from another session never mixes with a draft of the owner.
- An idle agent wakes up, and a busy agent gets the message during or after its turn.
- The agent knows who sent the message and why.
- It works for Claude Code and for Codex. Any other agent gets typed messages that wait for the draft.

## Design

Each agent can have an inbox: a way to take a message without typed input. The daemon tries the inbox first. If there is none, or it fails, the daemon types the message, and waits while the input box holds a draft.

- Claude Code: the message socket of the session. Claude Code gives its address to hooks. This was tested in a real session: a message reached it during a turn, woke it when it was idle, and left the draft of the owner in place.
- Codex: `codex queue --thread <id> --message <text>`. This was tested in a real session too: an idle session took the message after 11 seconds, and the draft stayed. The installed Codex hooks give the session id. The daemon starts Codex with `--no-daemon`, because hooks on the shared server of Codex cannot tell their session.

Claude Code introduces a message from its socket as one of another Claude session, not of the user. So each message ends with a line that names its real sender and purpose, and the system prompt of the session explains that line. Permission prompts are outside this: no message approves one.

Saved prompts and answer buttons stay typed, because the owner starts them and looks at the prompt.

## Alternatives

- A background hook (`asyncRewake`) that waits for a message and ends to deliver it. It must start again after each message, and nothing starts it after an interrupt or an API error.
- Claude Code channels. They need a flag for development channels and a dialog at each start.
- Only waiting for the draft. A forgotten draft then delays every message, so this is the fallback.

## Risks

- The form of a socket message is not documented. If it changes, Claude Code can drop messages without an error.
- Claude Code can hold a message for approval in some permission modes. The daemon then types the message.
- The daemon follows keys, not the screen, so it can miss a draft that the agent puts into the input box itself.
