# Run Gemini in Antigravity’s native terminal

The owner chose Antigravity CLI and its shared local server. Selecting
Gemini opens the real `agy` terminal in Sessionhub. Antigravity handles
Google sign-in, Ultra access, slash commands, skills, menus and approvals.
Sessionhub keeps its existing terminal, shell tabs, projects and Git views.

## Launch and settings

Keep the Gemini name, icon and `--agent gemini`. Replace the stock
`gemini` command with `agy`. Keep the owner's default agent. Upgrade
the old entry once when its command is exactly `gemini`, resume is
absent or null and the only optional field is `model: --model {model}`.
Preserve edited profiles and removed entries. Leave old history and
trust files alone. Antigravity asks for workspace trust itself.

Offer Connect, Repair, status and removal for Gemini in Settings
and through the CLI with `--agent gemini`. Keep `both` for Claude
and Codex. Detect the executable separately from Google sign-in.
If needed, direct the owner to `agy login`. Leave API keys, credit
spending and permissions alone.

List Gemini choices from `agy models` outside the repository. Keep
the saved choice and custom entry if discovery fails. A requested
model overrides the provider default. With neither, let Antigravity
choose. Use `--model` for an explicit choice.

Use the local shared server. Reuse a compatible running server or
start one if absent. Never enable remote control or stop a server
that other sessions can use, unless the owner agrees to a restart
because its version differs from the installed `agy`. Ask again
before a restart that interrupts active conversations.

Run `agy --server` in the selected worktree. Add
`--prompt-interactive` for an initial prompt. Let the owner finish
onboarding in the terminal. If the server cannot start or attach,
show the error and offer Retry.

## Send messages without touching the owner's draft

Use the existing Sessionhub queue for comments, review feedback,
CI results, project updates and messages between sessions. Keep
the owner's delivery settings and the rules for private discussions.
Recheck the live conversation and any pull request head before sending.

Start a separate, hidden terminal in the same folder for each delivery.
Pass the message as one argument to the same executable.

```sh
agy --server --conversation "$id" --prompt-interactive "$message"
```

The sender can wake an idle conversation. During work, Antigravity
controls when the agent reads a submitted message. Keep messages
separate by sending one at a time per conversation. Never type
automatic messages or approval keys into the visible terminal.

Keep the sender alive until a new user input in that conversation's
transcript contains the unique delivery ID in the Sessionhub sender
label. A queued row alone does not confirm delivery. Then close only
the sender. If the sender exits early, the server disconnects or
confirmation times out, reconcile against the transcript. Show unconfirmed
messages and offer a retry after checking again. Never silently resend
or mark an uncertain message as delivered.

## Identify the conversation

Use a status line command for the visible launch only. It reports the
launch identity and current conversation ID to the daemon. Preserve the
owner's status line. Forward only the fields needed for routing and
attention. The hidden terminal cannot claim a session.

Match hooks by the root conversation ID. Match tool calls by the
Antigravity metadata `antigravity.google/root_conversation_id` and
`antigravity.google/conversation_id`. The shared server can run a
single MCP process for multiple sessions. Its environment, process ID
and working folder cannot identify the caller.

Allow a short wait for the first status update. If a startup hook
arrives first, supply instructions on the first confirmed invocation.
Reject ambiguous tool calls. Keep subagent events from changing the
parent's turn. A fork or conversation switch must never receive
pending messages for the original conversation. Pause delivery until
the intended conversation is active again.

Reopen with the saved ID, folder and model choice. Reattach to a
running turn without replaying the prompt. After an interruption,
use the existing recovery message only if the original conversation
is confirmed idle and still needs it. Never guess from the latest
conversation.

Detaching closes the terminal and leaves the conversation available
on the server. Stop targets only that conversation. Before marking it
ended or letting Archive remove its worktree, confirm that the agent
and its background jobs stopped. If Sessionhub cannot confirm this,
keep the worktree and offer to reconnect. Never stop the shared server
to cancel one conversation.

## Sessionhub features

Connect installs the Sessionhub skills, native hooks and a standard
input and output MCP server. Merge the owned entries into
`~/.gemini/config/hooks.json` and `~/.gemini/config/mcp_config.json`.
Preserve unrelated entries and flag conflicts. Remove only unchanged
entries and skills that Sessionhub owns. Ignore unmanaged conversations.

Use top-level invocation and tool hooks for activity. Apply the
agent's `end_turn` report at the final idle stop. Keep reminders
bounded and respect cancellation. Show pending approvals as Needs you
and let the owner answer inside Antigravity. Use the existing tools for
Overview, change explanations, test links, coverage, artifacts, projects
and child sessions. Keep the current restriction on untrusted review
worktrees. Feedback on the owner's own pull requests stays supported.

## Evidence and limits

On Antigravity 1.6.3 with Google AI Ultra, a second terminal sent
messages while the first kept its draft. Two queued prompts in one
client became one turn. Closing a sender before acceptance lost its
message. Closing it after the transcript recorded input let the reply
finish. Two conversations in one folder shared an MCP process. Both
reported distinct IDs that matched their status lines and hooks.

Verify the full integration with repeated messages, a permission dialog,
a fork, interrupted delivery, restart and two simultaneous sessions.
Check that stopping one leaves the other running and that an uncertain
stop preserves the worktree.
Confirm that custom status lines survive. Check that Claude and Codex
keep their existing behavior.

## Alternatives

A custom command alone opens the terminal but leaves reporting and
message delivery unresolved. An ACP client requires Sessionhub to
build a conversation interface. The shared server keeps the CLI intact
and lets Sessionhub deliver messages through a separate terminal.

Google documents [shared servers](https://antigravity.google/docs/cli/agent-view/),
[CLI commands](https://antigravity.google/docs/cli/reference/),
[hooks](https://antigravity.google/docs/hooks/?tab=cli),
[status lines](https://antigravity.google/docs/cli/statusline/) and
[configuration locations](https://antigravity.google/docs/customization-discovery/?tab=cli).
