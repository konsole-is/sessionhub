# CI results: tell the session when the checks of its pull request finish

## Intent

After an agent pushes to a pull request, it usually watches CI until the checks pass. Today each agent does this by itself, with `gh pr checks --watch`, sleep loops or a scheduled wakeup. This costs tokens and time, and each agent does it in a different way.

sessionhub already polls the checks of every pull request of a session, and it polls every 2 minutes while a check runs. It already finds checks that start to fail, writes them to the activity log and shows the session as wanting the owner. But it never tells the agent.

The owner wants agents to stop watching CI themselves. So, when the checks finish, sessionhub tells the agent. The agent pushes, ends its turn with `end_turn` `waiting_for: "external"`, and sessionhub wakes it with the result.

## Goals

- When every check on the head commit of a pull request is done, sessionhub tells the session that owns the pull request.
- A failure is always sent. The agent fixes it, or asks the owner with `end_turn` `waiting_for: "answer"`.
- A pass is sent only to a session that waits on outside work: its state is `waiting`, or it is `needs_you` with the attention kind `overdue`.
- Only results on the current head commit count. A result on an older commit is never sent.
- One message per head commit and outcome. A new push resets it.
- The result reaches the agent without a new prompt while the agent works (second PR, Claude only).
- The agent instructions tell agents not to watch CI themselves while this is on.
- A setting turns it on and off. It is on by default.

## Non-goals

- The text of a log in the message. A log can be large, so the message gives the path of a file, and the agent searches the file.
- Logs of checks that pass.
- Rerunning checks, or telling flaky checks apart from real failures.
- Hosts other than GitHub. The design uses the neutral code host layer. If a new host reports checks and the head commit, it gets this feature.
- A message at the start of a check run.

## Anti-goals

- A message for each check. The agent gets one message at the end of the whole run on a commit.
- Noise for sessions that do not wait: a pass never wakes a session that is idle and waits for nothing.
- A message about a commit that is no longer the head of the branch.

## Constraints

- sessionhub supports several agents (Claude, Codex, Gemini). Today only the Claude adapter tracks turns and session states, because only Claude sends hook events (`handleHook` in `daemon.ts` refuses other agents). A Codex or Gemini session never becomes idle or `waiting`, so sessionhub cannot tell when to wake it. The feature therefore works for each agent whose adapter tracks turns: Claude today. The delivery code does not name Claude, so an adapter that adds turn tracking later gets the feature without a change here. Claude-only behavior lives in the Claude adapter.
- This feature posts nothing to GitHub. It only types into the session or adds a hook note.
- If a session shows a permission prompt, typed text answers the prompt. So, as with auto-fix, nothing is typed while the session waits for a permission or for the owner's answer to a question.
- A result is sent once, also after a daemon restart. The store records what it sent.
- The log files stay out of git. They must not show as changes in the worktree or in the Changes tab.

## Approaches

1. Fold CI into auto-fix. A failure becomes a waiting entry, like a merge conflict, and everything is sent only while auto-fix is on. This is the least code. But auto-fix is off by default, because it posts replies to GitHub under the owner's login. Most sessions then get nothing. Rejected.
2. A separate setting, "Tell the session about CI results", on by default. It reuses the sender and the batching of auto-fix, but it does not depend on auto-fix. It gets its own rule in the agent instructions. **Chosen by the owner.**
3. Approach 2, but only prompts, and never a hook note. Simpler, but a result that arrives while the agent works then interrupts the agent with a prompt, or waits until the turn ends. Kept as the first PR of approach 2, not as the whole design.

## Design

### When a result is due

A pull request has a CI result if four things are true. Its checks were read for its current head commit (`headRefOid`). It has at least one check. No check runs. The read before it found the same head commit and the same set of checks, also with none that runs. (Builder's call: some checks register late, for example a commit status, a GitHub App, or a workflow that another workflow starts. Without the second read, an early "2 of 2 passed" can come before 5 more checks. The cost is one more poll, at the 2-minute interval of a session with running checks. The builder can use a shorter recheck for this second read.) If at least one check failed, the outcome is `failed`. Else the outcome is `passed`. Skipped and neutral checks count as passed, as in the merge status today.

The checks query already reads the last commit of the pull request. The snapshot gets the SHA of that commit, so a result always names its commit. When the head commit changes while checks run, the old run is not reported.

A result is due for the session that owns the pull request (the owning-session rule of the Git tab design). It stays due until it is sent, or until it is no longer worth sending:

- A newer head commit drops it.
- The pull request merges or closes: it is dropped.
- The setting is turned off: it is dropped.
- A pass is dropped if the session is idle and waits for nothing, at the moment the pass is found or at the end of the turn that was running then. A pass found while the agent works stays due until that turn ends. If the turn ends with a wait on outside work, the pass is sent. (Builder's call: after a push, an agent often calls `report_status` and `explain_changes` before `end_turn`. A fast CI run can finish in that time, and the agent must still get the pass.)

The store records, per pull request, the head commit and the outcome that it last sent. A result with the same commit and the same outcome is not sent again. When a check is rerun on the same commit and the outcome changes, the new outcome is sent.

When the owner turns the setting on, and at the first start of a daemon with this feature, sessionhub records the current result of each tracked pull request as sent. So old results do not flood the sessions. (Builder's call.) A pull request that sessionhub reads for the first time later is not skipped: its first result is sent, because a fast CI run often finishes before the agent opens the pull request or before sessionhub first reads it. The record is in the store, so a result that finished while the daemon was down is sent once, when the owning session's agent runs again.

### Who gets it, and when

If the session takes input, a failure is sent. A session takes input in these states: idle, `waiting`, `needs_you` with the kinds `review` or `overdue`, or working while the auto-fix setting "when to send" is "now". In the second PR, a working Claude session gets a failure at once as a hook note, and a pass at the end of its turn, as the next section says.

A pass is sent only when the session is `waiting` or `needs_you` with the kind `overdue`.

A session whose agent does not run keeps the result due until the agent runs again, as auto-fix does.

While a pull request of the session has checks that run on its head commit, the one-hour limit of a `waiting` session does not run out. (Builder's call: the agent no longer renews the wait itself, so a CI run longer than one hour must not show as overdue. The hour counts again from the moment the checks end.)

### The message

One message per session and batch, as auto-fix sends. Each result is one block:

```
[sessionhub checks · owner/repo #120 · 3f2a9c1] 2 of 7 checks failed:
  lint  https://...  log: .sessionhub/ci-logs/acme-widgets/120-3f2a9c1/lint.log (84 KB)
  test  https://...  log: .sessionhub/ci-logs/acme-widgets/120-3f2a9c1/test.log (2.1 MB)
[sessionhub checks · owner/repo #120 · 3f2a9c1] All 7 checks passed.
```

After the blocks come the owner's CI instructions from Settings, under the line "The owner's instructions:", as auto-fix does. The default tells the agent to search the log file of a failed check with grep or a similar tool, not to read the whole file, then fix the cause and push, or end the turn with `end_turn` `waiting_for: "answer"` and a question when the failure needs the owner, for example a broken runner or a check that the change does not touch.

The agent does not answer a result with a tool. It acts on it.

### Delivery while the agent works (second PR)

The Claude adapter delivers a due result to a working Claude session without typing:

- At `PostToolUse`, the hook answers with `hookSpecificOutput.additionalContext` that holds the message. Claude Code shows it next to the tool result.
- At `Stop`, when a failure is due, the hook blocks the stop with the message as the reason, as the report reminder does today. A pass blocks the stop only when the turn ends with `end_turn` `waiting_for: "external"`. The texts are joined when more than one applies.
- A pass is never a `PostToolUse` note, because the agent can still push again in the same turn.

The result counts as sent when the hook answer is given. Other adapters keep the prompt path of the first PR. The code that picks the delivery path asks the adapter whether it can deliver a hook note, so that a new adapter can opt in.

### The agent instructions

The configuration gets two values in the `reviews` block: `ciResults` (on by default) and `ciRule`. While `ciResults` is on, `agentInstructionsText` adds `ciRule` to the instructions of each new agent session, as it adds the auto-fix rule. It adds the rule only for an agent whose adapter tracks turns, because another agent would wait for a message that never comes. The default rule:

> sessionhub watches the checks of this session's pull requests, and tells this session when all checks on the latest commit finish, in messages that start with [sessionhub checks ...]. Do not watch CI yourself: after a push, end the turn with end_turn, waiting_for "external", and wait for that message.

The sessionhub skill text and the `end_turn` description stay fixed texts, because the skill is written to disk at install and the tool schema does not change with the configuration. They name the rule as conditional: "When your instructions say that sessionhub watches CI, do not watch it yourself, and do not renew a wait on CI." (Builder's call.)

### The owner's view

While `ciResults` is on, a failed check no longer sets the owning session to "Needs you", if its agent runs and can get the message. The activity log line stays. In all other cases a failed check behaves as today: when the setting is off, for a session that tracks the pull request but does not own it, and for an owning session whose agent does not run. (Builder's call: the owner must hear about a failure that no agent can act on.) This follows the auto-fix rule: with auto-fix on, the owner is alerted only when the agent hands work back.

Each sent result is written to the activity log: "Told the agent: 2 checks failed on #120" or "Told the agent: checks passed on #120".

### Settings

The review alerts section in Settings gets "Tell the session about CI results" (on or off), and the CI instructions text with "Reset to the default", next to the auto-fix controls.

### Logs of failed checks

Before sessionhub sends a failure, it downloads the log of each failed check and saves it as a file. The message gives the path and the size of each file, and never the text of the log. The agent searches the file, for example with grep, and reads only the lines that it needs.

- The code host layer gets a method that returns the log of one check, or null when the host has none. For GitHub, a check run of GitHub Actions has the log of its job (`GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs`). A check from another CI service, or a commit status, has no log there: the message then gives only the link.
- The file goes in the session's worktree at `.sessionhub/ci-logs/<owner>-<repo>/<pull request number>-<short SHA>/<check name>.log`, so that the agent can read it without a permission prompt for a path outside its folder. The daemon adds `.sessionhub/` to `.git/info/exclude` of the repository, so that git and the Changes tab do not show the files. A session without a worktree uses its working folder in the same way.
- A download that fails does not stop the message. That check gets the link and the line "log not available".
- A log over a size limit keeps its last part, because the error is usually near the end, and the file says that sessionhub cut it. (Builder's call: the limit.)
- When a newer head commit gets a result, or the pull request merges or closes, the daemon deletes the log folders of the older commits.
- When the owner archives the session, the daemon deletes the session's whole `ci-logs` folder, and `.sessionhub/` when it is then empty. This also applies to a session without a worktree, whose folder stays after the archive. A session that sessionhub reopens later downloads the logs again with its next failure.

## Implementation breakdown

Two PRs, one after the other. First: CI results as prompts, with the setting, the instructions, the store record, the log files and the wait rule. Second: the Claude hook note while the agent works.

## Left to the builder

- The names of the store table and the columns.
- The limit for the length of one message, and the split, as auto-fix does.
- The wording of the default CI instructions, from the text above.
- The layout of the new controls in Settings.
