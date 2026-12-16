# Messages between a session and its child sessions

## Intent

A session can start child sessions with `spawn_session`, but after the first prompt the two cannot talk. A child cannot tell its parent that it finished, and a parent cannot give a child more work. The owner must carry each message by hand.

The owner wants a parent and its children to send messages to each other through sessionhub, in both directions.

## Goals

- A new MCP tool, `send_to_session`, that sends a message from a session to its parent or to one of its direct children.
- A child reaches its parent without an id.
- `read_status` shows the caller's parent and children, with id, title and state. An agent can then find its targets again after its context was shortened.
- Both sessions get an activity line for each message.

## Non-goals

- Messages to siblings, grandchildren or unrelated sessions.
- A queue for a target whose agent does not run.
- A view of the messages in the desktop app. The activity log is enough for now.
- A separate tool that lists sessions.

## Anti-goals

- A session must never reach a session outside its own parent and children.
- A message must never go to a shell whose agent exited.
- No Claude-only paths or behavior outside the Claude adapter. The tool is plain MCP and works for every agent.

## Constraints

- `SessionService.sendToAgent` types text into the agent terminal and presses Enter. Callers must await `refreshAgents` first. If the agent does not run, it returns false.
- When the target agent is in the middle of a turn, Claude Code holds the typed text and runs it after the turn. Other agents can differ.
- `read_status` returns the shape that `report_status` takes. Fields that `report_status` does not take must be ignored by it, as `reportedAt` is today.

## Approaches

1. One tool, `send_to_session`, over the existing `sendToAgent` path, with the family in `read_status`. This is the chosen approach.
2. At each turn end of a child, the daemon sends a note to the parent. Not chosen: the child knows best if its work is done. A note at every turn end is noise. It also gives the parent no way to send.
3. A separate `list_sessions` tool. Not chosen: agents already call `read_status` each turn, and a new tool costs tokens in every session.

## Design

`send_to_session` takes `text` and an optional `session_id`. Without `session_id`, the target is the caller's parent, and a session without a parent gets an error. With it, the target must be the caller's parent or a direct child. For any other target, the error lists the valid targets with id and title. If the target's agent does not run, the tool returns an error and sends nothing.

The target agent receives the text after a first line `[sessionhub message from session <id> "<title>"]`. The server instructions, the tool description and the bundled skill describe such a message. It comes from a related session, and the agent does the work. If the sender waits for an answer, the agent answers with `send_to_session`.

The caller's activity gets "Sent a message to <title>", and the target's activity gets "Message from <title>".

`read_status` adds `parent` (or nothing for a top-level session) and `children`, each entry with `id`, `title` and `state`. Archived children are left out. If the session has no status yet, it still returns these fields.

## Left to the builder

- The exact wording of the tool description, the instructions and the skill text.
- A size limit for `text`, in line with the limit of `spawn_session`.
- Whether the activity line holds the first words of the message.
