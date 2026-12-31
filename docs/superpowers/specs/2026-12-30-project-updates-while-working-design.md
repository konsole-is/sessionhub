# Keep a project current while its sessions work

Status: draft of 2026-12-30. It waits for the approval of the owner.

## Intent

The sessions of a project read one design, one record of decisions and one plan. When a session settles a change and records it late, the other sessions build on old text. The owner wants each settled change to reach them at once, and not at the end of the session.

Three facts from the project "Sessionhub Projects" on 2026-12-30 show the gap:

- Step states and links were correct, because the daemon copies them from `report_status`.
- #637 added waits between steps. The Design section "After one person" still describes them as later work, and no section holds the new rules.
- #628, #630 and #637 changed the projects design document on `main`. The project still shares the version from before them.

A proposal also has to reach the owner, and the owner has to be able to accept it. On the same day the app refused the owner's Accept on decision 002, and the Decisions tab did not show that two decisions waited.

The project skill tells an agent what to do at the start of a step. It has no text for a change during the work or for the end. The Done check does not look at the project.

## Goals

- A session proposes a settled change in the same turn, before it builds the change.
- A session with work under way learns about a proposal that affects it before the owner decides.
- A session cannot say Done until it accounts for the design that its steps implement.
- Claude, Codex and Gemini get the same behavior.
- The owner sees which decisions wait, and can accept each one until its own content is out of date.

## Non-goals

- A model in the daemon that looks for decisions in the text of a turn.
- A design change that lands without the owner. Acceptance stays in the app.
- A block on a merge or on the end of a turn.
- A check for a session that the owner closes before it is Done.

## Approaches

1. Only a check at Done. It is the smallest change, but Done comes after the merge. Other sessions read old text until then.
2. A reminder at the end of every turn. It is early, but most turns settle nothing. Agents learn to dismiss a reminder that is usually wrong.
3. Four parts that cover each other. Chosen. A rule covers the moment itself, and a reminder covers the turns with a likely change. Affected sessions get an early note, and a check at Done catches the rest.

## The rule

The project skill gets the section "When something changes". The short project rule gets one sentence, for agents without skills:

> When you and the owner settle a change to a rule, a dependency or a step, record it in the same turn. Do this before you build it.

The section names the tool for each kind of change:

| What changed                                       | Tool                  |
| -------------------------------------------------- | --------------------- |
| A rule that another session can rely on            | `propose_decision`    |
| Text that contradicts an accepted decision         | `propose_correction`  |
| An example or a note that changes no rule          | `clarify_design`      |
| A step, its order or what it waits for             | `propose_plan_change` |
| A planning document that the project already holds | `share_project_file`  |

A detail that no other step can see stays in the session.

The rule for shared documents changes too. Today it covers only the session that shared the document. From now on, each session that changes a shared planning document shares the new version.

## The reminder at the end of a turn

If a report is missing at the end of a turn, the daemon already reminds the agent once. This reminder gets a project part. It applies to a session of a project with a published design, and not to a review session or a discussion session.

| Trigger                                                                    | What the reminder asks                                        |
| -------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The owner answered a question of the agent, and a turn then changed files  | Did the answer settle a change that the project does not hold |
| The turn opened a pull request                                             | Does the pull request change a rule, a dependency or a step   |
| The turn changed a file that differs from the shared document of that name | Share the new version, with its file id and version           |

- The first trigger needs changed files because many questions only ask for permission, such as a merge. The answer counts until a turn changes files.
- If the agent used a tool from the table above since the answer, the first trigger stays silent. If it used one in the turn that opened the pull request, the second trigger stays silent.
- The reminder says that "nothing changed" is a valid answer and needs no tool call.
- The setting that turns off reminders also turns off this part.

## The early note

Today a proposal sends no note, and only the owner gets an alert. For each saved proposal, the daemon already finds the affected sessions. It now tells those that hold an affected step that is not done. The session that made the proposal gets no note. A proposal for the whole project tells each session that holds an open step.

> Decision 002 is proposed and can affect your work. The owner did not decide yet. Keep to the current design, and avoid work that conflicts with the proposal. Read it with `read_decision({decision_id: "002"})`.

- The note holds ids only. Titles and reasons are text of other agents.
- It goes out after a tool call or with the next sessionhub tool result. It never wakes an idle session, because that session has no work to protect.
- A new revision replaces a note that is not delivered yet. If the note was delivered, the session gets one for the new revision.
- If the owner accepts, the session gets the change note that exists today, and an early note that still waits is dropped.
- If the owner rejects, each session that received the early note gets one line: the proposal is rejected and the current design stays.

## Accepting a proposal

When the owner accepts a decision, the daemon compares the affected sessions and their steps with those at the time of the proposal. Any difference refuses the Accept. For a decision that changes a section for the whole project, every session is affected. So one of these events is enough to block it:

- a session joins the project
- a finished session is archived
- a session takes a free step

A replay of the project log showed each of the three. The owner cannot repair it, because only the session that made the proposal can revise it.

The list of affected sessions says who gets a note. It is not part of what the owner approves. From now on, the daemon works the list out again at the moment of the Accept, and sends the notes to the sessions that are affected then.

An Accept is still refused when the content is out of date: a section, a step or a phase that the proposal edits, or a decision that it builds on. The refusal then helps the owner:

- It names what changed by title, and never shows the id of a session.
- The button "Ask for a new revision" sends the request to the session that made the proposal. If that session ended, the button opens it.

## Showing what waits for the owner

- The Decisions tab shows the number of decisions and corrections that wait for the owner. Without any, it shows no number.
- In the list of the Decisions tab, each waiting decision has a tag. The tag is "New" until the owner opens that revision, and "To review" after that. It goes away when the owner decides.
- A new revision is "New" again.
- "Waiting for review" on the Overview shows the same tags.

The bell and the dot on the project row are built in #628 and #630. This part adds to them and does not change them.

## The check at Done

When a session that holds steps calls `end_turn` with "done", the daemon returns a list of what to account for:

- each design section and accepted decision that is linked to its steps, without those that hold for the whole project
- each step of another session that waits for one of its steps
- each shared document that a pull request of the session changed and that the project holds in an older version
- behavior that no section describes, always

The refusal names an item by its id and the tool that reads it. It holds no title and no reason, because those are text of other agents. The Done card shows the titles.

The last item is there because a list of linked sections cannot show a missing one. The waits of #637 are such a case.

`end_turn` gets the field `project_review`. The agent answers each item with "unchanged" or "updated" and one line. A pending proposal counts as updated, so Done never waits for a decision of the owner. An item that the agent leaves out keeps the session from Done. The list comes in the same answer as the other open work, so the agent gets one refusal and not two.

The Done card shows these answers under "Project". A line whose proposal still waits links to the decision.

## Risks

- **Honest answers.** The daemon cannot test that "unchanged" is true. The answer is on the Done card, where the owner can see it.
- **Autopilot.** Decision 002 proposes to start the next step after its prerequisites are done. The phases of a session mark its step as done before the check at Done runs. So the rule and the pull request reminder must catch the change first.
- **More proposals.** Agents can propose details that need no decision. The skill names the limit: a rule that another session can rely on.

## Tests

- Each trigger of the reminder, and each case in which it stays silent.
- The early note: who gets it, that it wakes nobody, a new revision, acceptance and rejection.
- The check: a session without steps, a missing item, a pending proposal, and one refusal that also names other open work.
- Accept after a session joined, was archived or took a step. Each one works, and the notes go to the sessions that are affected now.
- Accept after an edited section changed. It is refused, and names the section by its title.
- The number on the tab and the tag of a decision: new, opened, revised and decided.
- One end-to-end test with a scripted agent: a proposal reaches a second session, and Done passes only after `project_review`.

## Compatibility and documents

The fix of Accept needs no new data, so it also unblocks proposals that wait already. An older app ignores the new part of the Done report. The projects design document says that a proposal or a rejection sends no note. The pull request for the early note changes that text, and the project gets the new version.
