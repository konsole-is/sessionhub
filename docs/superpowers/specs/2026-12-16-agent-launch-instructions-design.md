# Agent launch instructions

## Intent

The owner's global Claude instructions (`~/.claude/CLAUDE.md`) and plugins apply to every Claude session, also to the sessions that sessionhub starts. Some of them conflict with sessionhub. For example, a plugin skill tells the agent to run its own review loop on a pull request. But sessionhub's auto-fix already watches the pull request and sends the review feedback to the session.

The owner does not want to change the global instructions, because they still apply outside sessionhub. Instead, sessionhub gives each session that it starts its own instructions, in the agent's system prompt. They tell the agent that it runs in the sessionhub app and uses the sessionhub MCP tools and skill. They also say which of its other workflows sessionhub replaces. The owner edits the text in Settings.

## Goals

- Every agent session that sessionhub starts or reopens gets the instructions of the current settings, through the agent's own launch flag. For Claude Code that flag is `--append-system-prompt-file`.
- The owner edits one general text in Settings. It starts with a default that sessionhub ships.
- A second text, the auto-fix rule, is added only while auto-fix is on. The owner edits it in Settings too. Its default tells the agent not to run its own review loop, request reviews, or read the pull request for new comments. The agent answers feedback with `reply_to_comment` or `ask_owner`.
- The instructions outrank the owner's CLAUDE.md where they disagree, because they are part of the system prompt.

## Non-goals

- Live changes. A change in Settings reaches a running session at its next start or reopen. A restart of the daemon reopens every session.
- A Claude session that the owner types in a shell tab, or a session that sessionhub only shows. Neither gets the instructions.
- Other agents than Claude Code. The interface lets another agent get an implementation later. Only Claude Code gets one now.
- Turning plugins or skills off. The text guides the agent. It does not remove tools.

## Anti-goals

- The text must not be typed into the terminal. A long text in the command line is visible to the owner and in the shell history.
- No change to files outside sessionhub's own folders: not `~/.claude`, not the repository.
- The MCP server instructions do not carry this text, because every session with the sessionhub MCP server reads them, also outside the app.

## Constraints

- Claude Code 2.1.348 has `--append-system-prompt-file <path>`. When Claude starts or resumes, it reads the file.
- The daemon types the agent command into a shell. `agents.<name>.command`, `.resume` and `.prompt` are owner-editable templates in `config.json`. When a file has an `agents` block, the schema default for `agents` does not apply.
- The sessionhub code outside the Claude adapter stays provider-agnostic: the text and the template mechanism name no Claude paths.

## Approaches

1. The launch flag: the daemon writes the text to a file and adds the agent's flag to the start and resume commands. Picked by the owner: the text is part of the system prompt, so it wins against CLAUDE.md, and it survives `/clear` and compaction.
2. The SessionStart hook prints the text. It follows the settings at each start, resume, clear and compaction. But Claude reads hook output as context with the weight of CLAUDE.md, so the text is not sure to override it.
3. The MCP server instructions. Rejected: they reach sessions outside the app.

## Design

- Settings file. A new top-level `agentInstructions` string, with a shipped default. A new `reviews.autoFixRule` string, with a shipped default. Both are edited in Settings.
- The interface. A provider-agnostic module `packages/daemon/src/agents/launch-instructions.ts` declares `AgentInstructions`, with one method: `args(file: string): string[]`. It gives the command-line words that hand the instructions file to the agent. A lookup picks the implementation from the agent command's first word, as `isClaudeCode` does today. An agent without one gets no instructions.
- The Claude side. `ClaudeInstructions` in the Claude adapter's folder returns `['--append-system-prompt-file', file]`. No other module names the flag.
- The text. The daemon joins `agentInstructions` and, while `reviews.autoFix` is on, `reviews.autoFixRule`. When the result is empty, nothing is added to the command.
- The file. Before the daemon starts or reopens an agent, it writes the text to `<stateDir>/agent-instructions/<session id>.md`. Only the owner can read the file. The daemon adds the shell-quoted words of `args` to the start or resume command. Archiving a session deletes its file.
- Settings. A new section "Agent instructions" holds the general text, with a hint that a change reaches a session at its next start or reopen. The review section gets the auto-fix rule beside the auto-fix switch.
- The default text tells the agent four things. It runs inside the sessionhub desktop app. The owner follows its work there. It keeps that view current with the sessionhub MCP tools, as the sessionhub skill describes. These instructions come before its global instructions where they disagree.

## Calls made by Claude

- Two editable texts: the general one, and the auto-fix rule. The rule is a text of its own, because it goes into the prompt only while auto-fix is on. It is editable, because the workflows that conflict with auto-fix are the owner's own, such as a plugin skill that sessionhub cannot know by name. The shipped default stays generic.
- The flag lives in code behind the interface, not in an `agents` template. So an `agents` block that the owner wrote before this change needs no edit. A setting that turns it off for one agent is left out until someone needs it.
- One file per session, so that one session's start never reads a file that another start is writing.
- The auto-fix messages do not repeat the rule. They already end with the owner's review instructions, which say how to answer.

## Left to the builder

- The exact wording of the two defaults.
- Where the command is put together, as long as start and reopen share it.
