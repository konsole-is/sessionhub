# Answer Codex questions while it works

## Why

Codex can ask for a decision and keep working. Today a question can sit in the
terminal while the owner watches another session. Sessionhub treats the call as
ordinary work. The owner wants an alert and a way to answer from Sessionhub.

## What the owner sees

For a Codex session that Sessionhub runs, show the question where other requests
appear in Overview and Terminal. For example, the sidebar and card could read

    Plan the upgrade     Working · 1 question

    Which servers should the first upgrade support?
    [Dedicated servers]  [Shared servers too]  [Answer in terminal]

Show the full wording and choices in the card, including long labels. Preserve
their order. The owner can still use the terminal for any answer, including
free text. Opening the session or reading the notification leaves the question
open. Do not steal focus or select a default answer.

Send one notification for each new set of questions from a single Codex call.
Use the existing notification settings, inbox and sound. A click opens the
session at its questions. Keep the sidebar indicator, tray count and shortcut
to sessions that need the owner useful even with notifications off. Count a
session once in the attention count, even if it has several questions or also
needs permission. Keep counting it as working while Codex works.

## Approaches

- **Track questions separately from work.** This is the approach the owner
  chose. It keeps the question visible across tool calls and preserves the
  real state of the turn.
- **Reuse the blocking question handler.** It already raises an alert. But
  Codex returns from the async call as soon as it accepts the question.
  The handler would clear the alert before the answer arrived.
- **Ask Codex to stop for every question.** This reuses the existing answer
  buttons but would stop work that can continue without the decision.

## Recognize the question and its answer

Use the structured records in the main Codex thread that the session already
identifies. In Codex CLI 0.180.0 an `item_completed` event contains an
`AgentMessage` with `delivery: "async"`, an item ID and a `questions` array.
Each question has a title and optional choices. Ignore ordinary messages and
tool output, including text that looks like a menu.

Follow new records while the session is live, even when no further tool runs.
Read incrementally, limit memory use and wait for complete records. Scope each
question to the session, thread, item ID and question index. Keep the turn and
terminal identity for delivery. Repeated titles and repeated records must
neither merge separate questions nor create duplicate alerts.

Codex records an answer in a user message with a
`send_user_message_question_reply` block. Its `questionItemId` identifies the
tool, item ID and index. Use that identity to clear just the answered question,
whether the owner answered in Sessionhub or the terminal. Close the matching
inbox prompt when the last question in its group clears. Other messages,
permissions, reviews and end-of-turn questions remain independent.

Keep pending questions in order. A normal stop can leave a question open if
Codex still offers it. Retire prompts when Codex cancels them, the owner
interrupts that turn or the session ends, restarts with a different terminal,
changes threads or is archived. On reconnect, restore live questions without
replaying old alerts. Never revive old choices solely from transcript history.

## Send a choice

Use the live Codex menu. The existing Codex message queue can wait until a
later turn and cannot target a menu choice. Keep the current launch method.

Show buttons for a question only when the daemon can match it to the active
Codex menu. The click identifies the question and option by ID and index.
Immediately before sending, check the live terminal generation, foreground
agent, current question, complete ordered options and selection. Check the
current screen after it has processed the latest output. Old scrollback and
the echoed question in the conversation are insufficient.

Use only a selection action verified for the installed Codex interface. Never
paste the option label as a new prompt. Do not send input through a permission
dialog, over an owner's edit or after a switch to another question. Block
competing automated typing while the menu takes input. Reject stale clicks
and duplicate submissions. Wait for the matching reply before claiming success.
If delivery is uncertain, show the status and offer the terminal. Do not retry
automatically.

For a batch, show every pending question and enable only the one Codex can
accept now. When Codex collects several answers before submitting them, keep
the earlier choices pending until Codex confirms them. For free text, a clipped
menu or any ambiguous match, offer **Answer in terminal**. It focuses the
session's terminal without sending input.

## Scope and risks

Keep existing blocking questions, permissions, Git requests, other agents and
outside terminals unchanged. No new notification preference or Codex server is
needed. Treat the record and menu formats as version specific. If the record
is valid but the menu is unfamiliar, keep the alert and terminal action.

The main risk is sending input after a menu changes. Before enabling direct
choices, verify selection and confirmation with a real Codex session, including
a reply from the terminal while the card is open. If the installed client
cannot support safe selection, bring that limit back to the owner before
reducing the scope to alerts alone.
