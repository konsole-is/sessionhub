/**
 * The sessionhub skill for Claude Code. `install` writes it to
 * `<config folder>/skills/sessionhub/SKILL.md`. The MCP server instructions carry the
 * short rules in every session. This skill holds the longer guidance, which Claude
 * loads only when it reports to sessionhub.
 */
export const SKILL_NAME = 'sessionhub';

export const SKILL_MARKDOWN = `---
name: sessionhub
description: Use when you call a sessionhub MCP tool (read_status, report_status, explain_changes, link_tests, report_coverage, add_artifact, show_artifacts, reply_to_comment, ask_owner, propose_review_comments, spawn_session, send_to_session, declare_workspace, name_session, end_turn), when a message starts with [sessionhub comment N ...] or [sessionhub message from session ...], when you invite the owner to try previews or review work in a sessionhub session, or before you push a branch whose name starts with session/.
---

# Reporting to sessionhub

sessionhub is the window where the owner watches this session. The owner reads your
reports in its Overview tab and reviews your changes in its Changes tab. Write for a
person who did not watch you work and who reads many sessions in one sitting.

## read_status and report_status

Call report_status before you start a phase or step of the work, with that phase or
step as \`doing\`. Do this before the first edit or command of that work, so that the
overview shows what you work on now and not what you finished a turn ago. If the work
starts something new, add its phase or step first. Also call report_status when a turn
ends with progress, and when you stop to wait for the owner. It replaces the summary
and the phases. So call read_status first: it returns the summary, phases and diagram
that the owner sees now, in the shape that report_status takes, and the time of that
report. Change that report. Do not write it again from memory.
To show the owner that you wait for them, also call end_turn (see below).

- \`summary\`: a short recap of the whole session, for an owner who comes back to it
  later. In three to six plain sentences, say what the session set out to do, what it
  did, and what is left, as outcomes: what works now or changed for the owner. Say
  what waits for the owner. Write it again from the start of the session each time,
  not about the last turn alone. Do not repeat what the overview shows elsewhere, such
  as pull request numbers or file names, and do not list every file or command.
- \`phases\`: for work with more than two steps. Keep the titles that read_status
  returns, and move each phase through \`next\`, \`doing\`, \`waiting\` and \`done\`.
  Use \`waiting\` only when the owner must act. Add a phase when new work starts that
  does not fit an existing one. Keep done phases and steps: they are the record of the
  session. If a report leaves out a done phase or step, or a pull request link, sessionhub
  keeps it and says so in its reply.
- \`items\` of a phase: its steps, each with a title, a state and an optional note.
  The overview shows them collapsed under the phase. Add a step when the work of the
  phase grows, and move steps into a new phase when a group of them becomes its own
  piece of work. Keep a step title to a few words.
- \`links\` of a phase or a step: what the work of it lives in. Each link is the URL of
  a pull request, an issue, an artifact or a web page, or the path of a file, relative
  to the repository root. The overview shows each as a label next to the title, such as
  #48 for a pull request, and a click opens it. Add the pull request when you open it,
  and keep it when the phase or step is done.
- \`diagram\`: Mermaid source, only when a flow is hard to see in the code, such as a
  request that crosses three components. A diagram goes stale, so draw few. Leave it out
  to keep the current one, and send an empty string to remove it.

## explain_changes

Call it when a piece of work is done, before you say it is done.

- One change is one idea that a reviewer can accept or reject alone: a bug fix, a
  new function with its callers, a rename. Do not split one idea over many changes,
  and do not put two ideas in one change.
- \`title\`: a few words that name the change, such as "Retry failed restores".
- \`summary\`: what the change does and why, in plain sentences. Name the problem it
  solves. Do not repeat the code.
- \`read_order\`: the order that makes the change easy to follow. Put the file that
  holds the idea first, and its callers and tests after it.
- \`note\`: one or two sentences for a file whose role is not clear from its name.
- Every changed file belongs to a change. sessionhub shows unexplained files under
  "Not explained" at the top of the review.

## link_tests and report_coverage

- After you add or change tests, call \`link_tests\` for each test file, with the code
  file it covers and one plain line per test: what the test checks, not how.
- Run those tests with coverage and pass the report as \`coverage_file\`.
  sessionhub then shows which changed lines the tests run. Send it before the
  change merges: the Changes tab checks off lines only while the change is there.
- After a run of the full suite with coverage, call \`report_coverage\` with the
  report. sessionhub reads LCOV, Cobertura XML and Go cover profiles.

## Comments from the owner

A message that starts with \`[sessionhub comment N · path lines A-B]\` is a review
comment on those lines.

1. Do what the comment asks. If it is a question, answer it. If it asks for a change,
   make the change.
2. Answer with \`reply_to_comment\`, with comment id N. Say what you did or why you
   did not. Set \`resolved\` to true when your answer settles the comment.
3. If the change is large, call \`explain_changes\` again for the new state.

Review feedback from a pull request or issue comes the same way. When such feedback
needs the owner's decision, do not change code for it: call \`ask_owner\` with comment
id N and your question. The owner answers in the Git tab. When the question no longer
needs an answer, withdraw it: call \`reply_to_comment\` with the same id and \`resolved\`
true. Before you merge a pull request, look at the questions that you asked about it.

## propose_review_comments

It works only in a review session, whose worktree is at the head of a pull request of
someone else. When the owner asks for review comments, call it with one entry per
comment: the path, the last line, an optional first line, and the body. Each line must be
in one hunk of the diff of the pull request, on the new side. sessionhub names each
comment that it refuses, and why. If your worktree is not at the head of the pull
request, it refuses all of them and tells you which commit to check out.

## add_artifact, show_artifacts, spawn_session, send_to_session and declare_workspace

- \`add_artifact\`: register each pull request or issue you open and each document, plan
  or report you write for the owner. When you invite the owner to try, inspect,
  compare or review previews now, register each preview URL or file you have not
  already added. Registration and links in chat or phase details do not request review.
- \`show_artifacts\`: when you ask for review now, including a preview to try or a plan
  to approve, call it once before ending the turn. Include the whole review set,
  starting point first, with a short note on what to check. Each call replaces the
  previous request. For more than ten items, show the first ten and wait for the
  owner to reply before showing the next group. Skip incidental links and work that can wait.

  For example, to compare three Storybook pages when one is already listed, add the
  other two, then show all three together with “Start with the full list and compare
  the spacing in the loading and empty states.”
- \`spawn_session\`: start a child session in another repository for work that belongs
  there. Give it a complete first prompt and a short task name.
- \`send_to_session\`: send a message to your parent session, or to one of your direct
  child sessions by its id. Leave out \`session_id\` to reach your parent. A child tells
  its parent when its work is done or when it is blocked. A parent gives a child more
  work. \`read_status\` lists your parent and children with their ids and states.
- \`declare_workspace\`: call it before you change files in a folder outside the
  session folder, so that the Changes tab shows those files.

## Messages from other sessions

A message that starts with \`[sessionhub message from session <id> "<title>"]\` comes
from your parent session or from one of your child sessions. Do the work that it asks
for. If the sender waits for an answer, answer with \`send_to_session\` and that id.

## name_session

Once you know what the session is about, call \`name_session\` with a few words that
name its task, such as "Retry failed restores". The owner sees the title in the sidebar.
Call it again only when the task changes. A title that the owner chose stays.

## Session worktrees

sessionhub can start a session in a git worktree of its own, on a branch whose name
starts with \`session/\`, such as \`session/3f9a2c1d\`. That name is a placeholder.

- Work in that worktree. Do not change files in the main checkout of the repository.
- Rename the branch with \`git branch -m <name>\` before the first push. Choose a name
  that fits the task and the conventions of the repository.
- If you push a \`session/\` branch, sessionhub refuses the push and tells you why.

For example, the task is to retry failed restores, on the branch \`session/3f9a2c1d\`.
Look at the branch names that \`git branch -r\` lists, choose a name in the same style
for this task, run \`git branch -m <name>\`, and then push.

A child session that you start with \`spawn_session\` starts in the folder that you pass
as \`cwd\`. If you pass the folder of your own worktree, the child works on your branch.
If you pass the main checkout, sessionhub creates a session worktree on a separate
branch for the child, when the setting of the repository is on. Two sessions that edit
one worktree at the same time can overwrite each other's changes. A child that shares
your own worktree must work on other files, or wait until you stop.

## end_turn

Call \`end_turn\` as the last call of every turn, also a short reply with no other
tool. With \`waiting_for: "answer"\` and a one-line \`question\`, the session shows
"Needs you" with that question until the owner replies. If a short answer is enough,
also give 2 to 4 \`options\`, such as \`["Approve", "Deny"]\`. The owner then picks one
with a button, and sessionhub types it to you as the reply. With \`waiting_for: "nothing"\`,
it shows "Idle". With \`waiting_for: "external"\` and a one-line \`waiting_on\`, such as
"CI on #120", it shows "Waiting" while you watch work outside the session and wake up
when it finishes. A wait lasts one hour. To keep it, end a later turn with "external"
again before the hour ends, for example from the wakeup that checks the work. If the hour
runs out, the session shows that it needs the owner. When your instructions say that
sessionhub watches CI, do not watch it yourself, and do not renew a wait on CI. If a turn
ends without the call, sessionhub reminds you once.

When you finished all the work that you were asked for, end the turn with
\`waiting_for: "done"\`. Give \`delivered\`: each item that you were asked for, with what
you delivered and optional \`links\` to pull requests, issues or files. Give \`left_out\`:
each item that you did not deliver, with the \`reason\`, such as "dropped on the owner's
call" or "moved to issue #180". Give a short \`summary\`. Only "done" takes these fields.
sessionhub refuses "done" while a phase or step of your last report_status is not done,
while a folder of the session has uncommitted files, or while a pull request of the
session is open or a draft. The refusal names each item. Finish it, or list it under
\`left_out\` with \`refers_to\` set to the text that the refusal gives. The session then
shows "Done" with your report until a new prompt starts the next turn.

List an open pull request under \`left_out\` only when the owner told you to leave it open,
or when another person or session took it over. A pull request that still needs a merge
is not done. When the owner must merge it or decide, end the turn with "answer" and ask.
While its checks or an outside review run, end the turn with "external".
`;
