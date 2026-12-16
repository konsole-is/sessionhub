# Turn end: the agent says whether it waits for the owner

## Intent

A session often shows as "Idle" when it waits for the owner. The agent ended its turn with a question in plain text, for example "Want me to push this?". Today the session goes to `needs_you` only for `AskUserQuestion`, a permission prompt or a Claude Code notice. Every other turn end sets the session to idle. The owner then misses questions, because an idle session looks like one that has nothing to say.

The owner wants the agent to state at the end of every turn whether it waits for an answer. sessionhub must also catch the agent when it forgets, so the state is reliable.

## Goals

- A new MCP tool, `end_turn`, that the agent calls last in every turn. It says whether the agent waits for an answer from the owner, and if so, the question.
- When the agent waits for an answer, the session shows "Needs you" with the question as its attention text, in the sidebar, the overview and the panel count.
- When the agent waits for nothing, the session shows "Idle", as today.
- When a turn ends without `end_turn`, the Stop hook keeps the agent going once with a reminder to call it.
- The question stays until the owner sends the next prompt.

## Non-goals

- A guess from the text of the last message, such as a final question mark. It can come later as a fallback for agents without a blocking stop hook.
- A reminder for other agents than Claude Code. Only the Claude adapter has a stop hook that can block today.
- Changes to the look of the desktop app. It already shows the state and the attention text.
- More outcomes than "answer" and "nothing", such as "waits for a review".

## Anti-goals

- The reminder must never loop. A turn gets at most one reminder, as today.
- A declared question must not turn into "Idle" by itself while the owner has not answered.
- No Claude-only paths or behavior outside the Claude adapter. The tool itself is plain MCP and works for every agent.

## Constraints

- The tool call comes before the Stop event. The `PreToolUse` and `PostToolUse` events of later tool calls in the same turn set the session to working. So the daemon stores the choice and applies it at Stop. It does not set the state when the tool runs.
- On the first Stop of a turn, `TurnReports.end` deletes the turn. If the reminder fires, the agent calls `end_turn` after that, with no turn open. So the choice is stored per session, apart from the turn, and the next `UserPromptSubmit` clears it.
- Claude Code sends a `Notification` of type `idle_prompt` when its prompt waits for some time. Today that sets the session to idle. It must keep a declared question.
- The restart check in `SessionService.restartStatus` counts every `needs_you` session as in the middle of a turn. A session that waits on a declared question is between turns, so the check must count it as idle.
- The review service sets an idle session to `needs_you` with review feedback, and back to idle when the feedback is settled. That must not clear a declared question.
- The setting `remindToReport` turns off all reminders. It turns off this one too.
- Sessions outside sessionhub, such as a scripted `claude -p` run, get no reminder, as today.

## Approaches

1. A separate tool, `end_turn`, with the Stop hook as the check. This is the chosen approach. Every turn ends with the call, also a short reply with no tool use.
2. A new field on `report_status`. Rejected: that tool is for turns that made progress, and a turn without progress would need a second meaning for it.
3. A guess from the last assistant message. Rejected as the main signal: it is not reliable. It stays a possible fallback for later.

## Design

`end_turn` takes `waiting_for`, which is `"answer"` or `"nothing"`, and `question`. The `question` field is a short line of at most 160 characters. It is required when `waiting_for` is `"answer"`, and the tool refuses it with `"nothing"`.

The daemon keeps the last choice of each session in memory. At Stop, the Claude adapter applies it. With `"answer"`, the session goes to `needs_you`, its attention is the question, and the activity log gets the question. The attention kind is a new value, `question`, so other code can tell a question from a permission prompt or review feedback. With `"nothing"`, or with no choice, the session goes to idle, as today.

At Stop, `TurnReports.end` adds "Call end_turn" to its reminder when the turn has no `end_turn` call. The reminder is one message with the other reasons, as today.

The server instructions, the tool description and the bundled sessionhub skill tell the agent to call `end_turn` as its last call in every turn, after `report_status`.

## Left to the builder

- The exact wording of the tool description, the reminder and the skill text.
- Where the per-session choice lives, as long as the adapter can read it at Stop and the next prompt clears it.
- How the restart check and the review service read the `question` attention kind.
