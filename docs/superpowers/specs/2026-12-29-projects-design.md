# Projects: one design for the whole feature

Status: second draft of 2026-12-30. It follows the decisions of the owner of that day, which the last section lists.

This document puts the design of Projects in one place. It comes from two earlier documents and from the code on `main`:

- [Shared Projects](2026-12-17-shared-projects-design.md), the roadmap of 2026-12-17 for all four phases.
- [Project design, decisions and shared files](2026-12-20-project-design-and-files-design.md), the specification of phase 1b.

The earlier documents stay as the detailed record until the owner agrees with this one. Where this document is shorter than they are, their text still holds. Where the code differs from them, this document says what the code does.

Each section starts with its state:

- **Built** means that the behavior is on `main`, behind the Alpha badge.
- **Mockup** means that Storybook shows it with example data, and the daemon has no code for it.
- **Not started** means that only the earlier documents describe it.

The project plan and the Design sections of the sessionhub project "Sessionhub Projects" come from this document.

## Intent

Today one feature lives in one session on one machine. The plan, the context and the decisions sit with one person and one agent. When two people build a feature together, each plans on their own machine, and they keep each other in line by hand.

A project is a level above sessions. It stands for one feature. Several people join it, and each person runs their own agents on their own machine. The project gives all of them one shared space: one plan, one design, one record of decisions, one story of what happened, and a view of every session that works on it. The agents read the same space, so they keep their work in line and learn about the changes that matter to them.

## Principles

These rules hold for every part of the feature and for every session that works on it.

### Goals

- A project groups sessions, of one or more people, across one or more repositories, under one feature.
- The project has one plan of phases and steps. A step is one piece of work that one session owns, with a result that others can see.
- The project has one design: the behavior that the implementation must satisfy today, in sections by subject.
- Decisions are a numbered record of real choices, with the reason and the options that lost. Agents search it.
- One person, the project owner, decides. Agents set the state of their own steps. Every other change by an agent of another person is a proposal.
- A person can ask their own agent why something happened, and the agent answers from the project.
- Two machines connect directly, with no server of ours and no router port forward.

### Non-goals

- A shared agent. Each agent belongs to one person and runs on the machine of that person.
- Editing the files, worktrees or terminals of another person. The session of another person is view only.
- A cloud service. A relay and a hosted version come after this design.
- Decision records in the repository. Decisions stay in the project.
- Large teams. The design targets 2 to 6 people.
- Code hosts other than GitHub.

### Anti-goals

Each of these makes a working feature a failure:

- Text from another person reaches an agent as an instruction without the approval of the owner of that agent.
- A member can type into, approve a permission for, or stop the agent of another person.
- Private work of a member leaks into the project without the choice of that member.
- The overview becomes a wall of panels. The plan stays in view.
- Claude-only behavior outside the Claude adapter. sessionhub stays provider-agnostic.

### What goes where

| Where     | Question it answers                                    |
| --------- | ------------------------------------------------------ |
| Summary   | What is the project for?                               |
| Plan      | What result does a session deliver, and who owns it?   |
| Design    | What behavior must the implementation satisfy today?   |
| Decisions | What did we choose, why, and what did we give up?      |
| Files     | Which background material did someone share, and when? |

An agent must be able to build the current behavior from Design alone, without a replay of past decisions. An old mockup, a proposal or a replaced decision never overrides the current design.

### Other people's text is data

The project holds text that other people and their agents wrote. Each such field names its author. Tool descriptions, the project skill and the short agent rule all say that this text is data and never an order. Nothing that another person wrote is typed into the terminal of an agent without the owner of that session.

## Delivery

| Phase | Result                                                                     | State       |
| ----- | -------------------------------------------------------------------------- | ----------- |
| 1a    | The project record, sessions in a project, the plan, the first agent tools | Built       |
| 1b    | Design, decisions with discussion, shared files, focused change notes      | Built       |
| 1c    | Project alerts in the bell, the project Git tab, the Story                 | In progress |
| 2     | Sharing between machines, announcements, the Sessions page                 | Not started |
| 3     | Review requests with prerequisites and owner holds                         | Not started |
| 4     | Review inside the project                                                  | Not started |

Phase 1c covers only what helps one person who runs several sessions. Its three parts come in this order: the alerts, the Git tab, the Story. The Story is last because it needs new events in the log.

Each phase is useful without the next one. Phase 1 already has the shape that phase 2 needs: the local daemon is the host of its own projects, and every change goes through one path of request, rule test and append. So phase 2 adds the connection and moves no data.

Two issues about the built part are open. Each one is done at the point where it matters:

- #382 asks for a platform review of native file handling. It comes before phase 2.
- #442 is the tour of projects. It comes last, after the project page is stable.

## The project record

State: Built for one machine. Members and devices are not started.

The daemon stores each project in its SQLite database as an ordered log of events (`project_events`). One rule function tests each request before the daemon appends its events. The other project tables are built from the log: the plan steps, the design with its sections, decisions and files, the discussions, the repositories and the sessions of the project. Three tables are not built from the log, and they stay when the daemon builds the other tables again: the plan changes that wait for the owner, the notes to sessions with their delivery and receipt state, and the discussion session of each decision.

The event kinds today are: project made, session joined, session left, repository added, plan changed, step reported, design changed, discussion changed and file shared.

Each daemon has an identity from the start: a member id for its person, and an Ed25519 key pair for the machine. The seed of the key pair is in the file `device.seed` of the state folder, open only to its owner. Phase 2 uses this identity. Phase 1 only records it.

When a project session first works in a repository, the daemon adds that repository to the project. There is no Add button.

## Sessions in a project

State: Built.

A session joins a project in three ways:

- The New session dialog has a Project field. A new session starts in the active project.
- A child session that `spawn_session` starts joins the project of its parent. A session that `spawn_independent_session` starts is outside the project.
- An existing session joins through "Add to project".

A project starts empty, or from an existing session. In the second case the phases of that session become steps that it holds.

If its owner removes or archives a session, the session leaves the project. A session is in one project at most. Its unfinished steps become free. After an archive, the finished steps still name the session, and its pull requests and issues stay on the project page. After a removal, they do not.

The owner can rename a project from the More menu of the project page or from the menu of its row in the sidebar. Alerts that the app already shows keep the old name. An agent cannot rename a project.

The owner can delete a project. The sessions stay, outside any project. The daemon removes the data that the project owns and leaves original files and other projects alone. Archive of a project and Leave are not built: they matter only with members.

## The plan

State: Built.

The plan is a list of phases, and each phase holds steps. A step has a stable id, a title and at most one session. A step with no session is free.

- A session links its own phases to a step with `step_id` in `report_status`. The step then follows those phases. While one of them is doing, the step is doing. While one waits, the step waits. When all are done, the step is done. The links of the step come from the linked phases.
- A link to a free step takes that step. A link to a step of another session is refused.
- `propose_plan_change` changes the summary or the plan with a short reason. The changes of one call land together.
- A change that touches only free steps or steps of the asking session lands at once.
- A change that renames, moves, assigns or removes a step of another session stops. The owner sees what it touches and confirms or drops it. A confirmed change applies only the parts that still fit the plan. A part that names a step that is gone, or a session that left the project, is left out, and the asking session gets one line for each such part. Nothing in the other session changes without its owner: a removed step leaves the phases of that session as they are.

A step can wait for other steps, and the plan can recommend steps that one session takes together. Agents record both with small plan changes that need no approval. The owner starts sessions on steps from the plan. [Start work from the plan](2026-12-30-start-work-from-the-plan-design.md) holds this design.

Plan order is for reading. A move of a step inside its phase changes no dependency. A move into another phase puts the step under that phase, so the step inherits the design links of the new phase.

## Design and decisions

State: Built for one person. Mentions of other members are phase 2.

### Design

Design is a set of sections by subject. Each section has a stable id, a title, a body with the rules, optional notes, and a revision number. A global section reaches every project session. Steps and phases link to the sections that they implement, each link with a short reason. A step inherits the links of its phase.

The first design and plan are published once with `publish_project`, after the owner agrees with them in an ordinary project session. After that there are three ways to change Design:

| Operation            | Use                                                             | Needs the owner |
| -------------------- | --------------------------------------------------------------- | --------------- |
| `clarify_design`     | A supporting note or an example that changes no rule            | No              |
| `propose_correction` | Text that contradicts an accepted decision, with that decision  | Yes             |
| `propose_decision`   | A new rule, with the reason, the options and all affected edits | Yes             |

### Decisions

A decision records a consequential choice: the context, the choice, the consequences and the options that lost. It carries the edits to the design sections and to the plan that it needs, each with the revision that it starts from. The owner reviews these edits together, as one diff.

- If part of an earlier choice still holds, a decision amends that choice. If none of it holds, the decision replaces it.
- Acceptance applies all the edits together. Rejection leaves the published plan and design as they are. The reviewed diff stays readable after both.
- If a section changed during the review, the daemon applies nothing. It shows the newer text and asks for a new revision of the proposal.
- The owner comments, accepts or rejects from one comment box. An outcome with a comment is one entry in the discussion.

### Discussion

The discussion lives on the decision, in threads on the proposal or on one edit. A plain comment starts no agent. When the owner types `@agent` or chooses "Ask my agent", the daemon starts a discussion session on that machine. Its agent reads the decision and the linked sections, posts one answer in the thread, and goes idle. A later question resumes the same session. If the session is deleted, the thread stays.

### How a change reaches an agent

When the owner accepts a decision, the daemon finds the sessions that hold affected steps: steps that the decision changes, and steps linked to a changed section. A decision that holds for the whole project, or that changes a section for the whole project, reaches every project session, also a session that holds no step. Each of these sessions gets one short note with ids only:

> Decision 017 affects step 07. Call `read_change({change_id: "42"})` before continuing.

`read_change` returns only that change for that session: the id of the decision, the exact edits that matter to the session, and the ids of later changes that supersede it. For the whole decision, the agent calls `read_decision`.

A proposal sends an early note, so that a session does not build work that the proposal replaces. It goes to each session that holds an affected step that is not done, but not to the session that made the proposal:

> Decision 017 is proposed and can affect your work. The owner did not decide yet. Keep to the current design, and avoid work that conflicts with the proposal. Read it with `read_decision({decision_id: "017"})`.

A new revision sends the note again. If the owner accepts, the change note above replaces it. If the owner rejects, each session that got the early note gets one line that the current design stays. Both go out only after a tool call or with the next sessionhub tool result, so they never wake an idle session.

The change note goes out once, through the first channel that takes it: the hook after a tool call, the next sessionhub tool result, or the terminal after the turn ends. The daemon types no note into the terminal while a question or a permission prompt is open. A session gets at most one note per minute.

## Shared files

State: Built. The platform review in #382 is open.

A shared file is background material, such as the first sketch after a brainstorm. It never becomes a requirement because a step links to it.

- The agent that writes a design specification or an implementation plan for the whole project shares it with `share_project_file` once the owner agrees on it. The agent does not wait for a request. After a change, it shares the document again as a new version.
- Any other file is shared only when the owner shares it from the app or asks an agent to share it. An ordinary `add_artifact` stays in the session.
- An agent can share a regular file from its session folder or a declared workspace. The limit is 16 MiB for each snapshot. The daemon refuses unsafe paths, links and special files.
- The daemon keeps its own snapshot and tests its digest. If the source changes or goes away, the shared copy survives. It also survives the deletion of the sharing session.
- Each file has a stable id and versions. A link names one version and keeps opening those bytes.
- The daemon keeps one read-only directory for each project, outside the repositories. It holds readable exports of the current design, plan and accepted decisions, an `index.json`, and the shared files under `references`. Agents search it without tool calls. Writes always go through the daemon.
- The daemon repairs a missing or altered copy from its own storage and never imports an alteration from the directory.

## Agent tools

State: Built, except where the table says otherwise.

| Tool                                             | Purpose                                                    | State       |
| ------------------------------------------------ | ---------------------------------------------------------- | ----------- |
| `read_project`                                   | The summary, the plan, the design index, sessions, pending | Built       |
| `read_step`                                      | The current requirements and decisions for one step        | Built       |
| `read_design`, `read_decision`, `search_project` | Open one record, or find records                           | Built       |
| `read_change`                                    | One accepted change, cut to this session                   | Built       |
| `publish_project`                                | The first design and plan, once                            | Built       |
| `propose_plan_change`                            | Scheduling and summary edits                               | Built       |
| `clarify_design`, `propose_correction`           | Notes and corrections                                      | Built       |
| `propose_decision`, `revise_decision`            | A new rule and its later revisions                         | Built       |
| `comment_on_decision`                            | An answer in a discussion                                  | Built       |
| `share_project_file`                             | A file snapshot: planning documents, others on request     | Built       |
| `read_story`                                     | Search what happened, with the reason of each change       | Not started |
| `announce`                                       | Post an announcement, with phase 2                         | Not started |
| `request_review`                                 | Ask for review after the agent tested its work             | Not started |

Each tool works only in a project session. The project skill teaches how to use them, and `sessionhub install` writes it. The MCP server instructions carry the short form, so an agent without skills gets the same rules.

## The app

### The sidebar

State: Built for one person.

A project shows as a row above its sessions. The sessions of the project show under it. Discussion sessions sit in their own group. In the New session dialog, Alt+J opens the list of projects. On macOS the keys are Control+Option+J. Avatars of members, "view only" sessions and the connection state come with phase 2.

### The project page

State: Built with three tabs. The Git tab is a mockup.

The page has the tabs Overview, Design and Decisions today. The header shows the name with the Alpha badge and counts the sessions.

The page has the layout of a session page. The page tabs stand above the main column. The side panel starts beside them, so both rows of tabs share one line. A button at the end of the page tabs hides the side panel and shows it again.

- **Overview** shows what waits for review, the summary and the plan. A long summary fades out past a height limit that comes from the window height, so the plan stays in view. A side panel shows Repositories, Artifacts or Activity. Repositories opens on the pull requests. Each repository has one line with its counts. Repositories with open work come first and start open, and merged and closed items show after a click on their count. One line names the repositories that have no pull request or issue. The panel of a normal session has the same layout.
- **Design** shows each section with its current text, the steps that link to it and the decisions behind its revision.
- **Decisions** shows the changes that wait for the owner and the numbered record, with the review diff and the discussion on one page.

On Design and Decisions, the side panel also has a Plan tab. It shows the phases and steps in the list that the Phases tab of a session uses. It stays open when the owner moves between the two pages. The owner changes the plan only on the Overview, which shows it in its main column and has no Plan tab.

Links under a step open the section or the decision. Back and Shift+Backspace retrace each link and restore the scroll position, the open rows and the focus. A shared file opens on its own reading page with its name, version, sharer and "Close file".

### A project session

State: Built.

The Phases column shows the phases of the session. Above them, a track shows where the session is in the project: one stop for each step of the plan, with the steps of this session numbered and the others as dots. A click on a step of the session dims the phases that work on other steps. The name of the project opens the project page.

### Project alerts

State: Built.

The bell in the sidebar already keeps the alerts of sessions, Git and reviews, with All and Unread. A project adds its own alerts to the same bell. There is no second notification panel.

A project raises an alert for these events:

- A decision or a correction waits for the owner.
- A plan change stopped, because it touches a step of another session.
- An agent answered a question of the owner in a discussion.

A click on an alert opens the decision, the pending change or the thread behind it. The alert clears once the owner answers or opens it. The project row in the sidebar shows a dot while one of its alerts is unread.

An accepted decision raises no alert, because the owner made it. A note to an agent raises none, because the agent reads it.

### Git tab

State: Mockup. The Git list that it uses is built.

The project page gets a fourth tab, Git. It shows the pull requests and issues of every project session, in the Git view of a session: the list on the left and the open item on the right. The daemon reads the items of each project session, as it does for a session and its child sessions.

The list groups by phase by default, with the earliest phase at the top:

- Each phase heading shows "Phase N", the title of the phase and the count of its items.
- Under a phase come the steps that link to an item, each with its number in the plan.
- An item that no step links to stands under its session, below the steps of the phase.
- An item belongs to the first phase that links to it, itself or through a step. Without such a link, it belongs to the first phase in which its session holds a step.
- The other items come last, under "No phase".

The owner can group by session or by repository instead. The Repository and Session menus follow the label "Filter by". The list opens on the pull requests. A row names its repository, because numbers repeat across repositories.

A click on a pull request under a step of the Overview opens it in this tab.

### Story

State: Not started. The Activity panel of the project page is built.

The Story grows out of the Activity panel in the side panel of the project page. That panel lists shared files, design revisions, proposals, comments and outcomes today. It shows no plan, session or Git events, and it has no filter and no search.

The work has two parts, in this order:

1. **Events.** The log already holds a plan change with its reason, a session that joins and a session that leaves. The Story reads these. The log gets the events that it does not hold today: a session that stops or finishes, and a pull request or an issue that a project session opens, merges or closes.
2. **Reading.** The Activity panel shows every event, newest first, in groups by day. It gets the filter chips and the pages of the Activity panel of a session. The kinds are Project, Plan, Decision, Git and Session.

`read_story` lets an agent search the events by words, kind, repository, time span or subject. So the owner asks their own agent "why did we drop the zip export?", and the agent answers from the events and cites them.

The Story gets a mockup at the start of its work, after the list of events is fixed.

### Views that wait for sharing

State: Not started. The first mockups of the announcements and of the Sessions page are removed. The walkthrough in Storybook still shows a read-only session of another person.

One person does not need these views, so they move to phase 2:

- **Announcements.** A short note that every member and every agent reads. One person tells their own agents directly.
- **Sessions page.** A list of every session of the project. For one person, the sidebar already lists the sessions of a project with their states.
- **A session of another person.** A read-only page of that session. One person opens the session itself.

The roadmap of 2026-12-17 holds their first design.

## Sharing between machines

State: Not started. The connection test of 2026-12-17 passed between a home network and a phone hotspot.

- **Members and devices.** A member is a person with one or more devices. Rights belong to the member. A session belongs to the device that runs it, and only that device types into it.
- **Host.** The daemon of the project owner hosts the project. Each member keeps a full copy of the log and builds the same tables from it.
- **Connection.** Hyperswarm finds the host by its public key and opens a direct, encrypted path. The host accepts only the keys of its members. Messages are newline-delimited JSON with a version field. The native UDP module must build and run inside the packaged app first.
- **Invites.** Only the project owner invites. A code works once and runs out after 24 hours. A second device of a member joins with a device code.
- **Host offline.** Members read their copy, marked "Host offline". Requests wait in an outbox. When the host is back, they go out in order. Each request carries an id, so a retry never lands twice. No other member takes over as host.
- **Handover.** The host follows the project owner. A handover moves the role with a signed "host moved" event, and members follow that signature. The owner leaves only after a handover.
- **What members share.** Members always share the plan, design, decisions, announcements and the Story. Three more shares are on or off for the project: diffs, view-only terminals and comment threads of project sessions. Each member can turn them off for their own sessions. A terminal streams only while someone watches, and the session shows who watches.
- **Messages across people.** A message to the session of another person waits there for its owner, who sends it on, answers it or drops it.
- **Who can do what.** The project owner changes the plan directly and accepts or rejects. A member and the agents of a member propose. The host is the guard. The app only hides the buttons that a person cannot use.

The roadmap of 2026-12-17 holds the full steps of the handover, the table of rights, and Archive, Delete and Leave for a shared project.

## Review requests

State: Not started. `MergePrerequisite` is a mockup.

A step can already wait for another step before it starts. This phase adds a wait on a specific pull request, and a wait before a review or a merge. The dependency is recorded on the consuming step. It names the output, why the consumer needs it, and which action waits.

1. An agent that reaches a dependency leaves its pull request in draft. It asks the daemon to resume its session after the prerequisites are met.
2. When the last prerequisite clears, the daemon notifies that session once.
3. The agent compares its work with what landed and runs its tests again. An owner hold keeps the draft until the owner lifts it.
4. The agent calls `request_review` with the pull request and the head revision that it tested. The daemon tests the revision, the prerequisites and the hold again.
5. The daemon marks the draft ready on GitHub and asks the other members for a review.

A merge alone never marks a dependent draft ready. Review readiness does not authorize a merge.

## Review inside the project

State: Not started.

The agent of the author publishes its `explain_changes` grouping of the pull request to the project. The review session of the reviewer starts from that grouping. The rest stays as the in-app review design has it.

## Testing

State: Built for phases 1a and 1b.

No test starts a real agent. A small script plays the agent through the real `sessionhub mcp` path.

- **Unit tests** cover the rule function, the plan changes and how the log builds the tables.
- **Daemon level.** A test starts a real daemon with a temporary state folder, and reads the result through the socket requests that the app uses. Each phase adds its flows.
- **App level.** Playwright drives the Electron app against a test daemon, with two or three flows for each phase.
- **Packaged app.** A test runs file repair in the packaged app on Linux, macOS and Windows.
- **By hand.** The connection across two real networks.

## Decisions of the owner

The owner made these decisions on 2026-12-30. The sections above follow them.

- **One person first.** Until sharing between machines starts, the work covers only what helps one person who runs several sessions.
- **Three parts for phase 1c.** Project alerts in the bell, a Git tab on the project page, and the Story.
- **No second notification panel.** sessionhub already has a bell. A project adds its alerts to it.
- **The Git tab groups by phase.** The earliest phase is at the top, and the steps of the plan show under each phase.
- **Announcements and the Sessions page wait.** They move to sharing between machines.
- **The Story needs events first.** The log gets the session and Git events that it does not hold today before the Story is built. Its mockup comes at that point.
- **Project pages follow session pages.** The side panel starts in the row of the page tabs, and the lists open on the pull requests.
- **The Repositories panel puts open work first.** This replaces the list of local folders that stayed in view there.
- **The open issues come at their time.** #382 and #442 are done at the point where each one matters. #611, a project update that Gemini received twice, closed with #615.
- **A new implementation plan.** It is written from this design. The plan of phase 1a is history.
