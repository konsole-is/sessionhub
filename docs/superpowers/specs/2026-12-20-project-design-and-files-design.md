# Project design, decisions and shared files

This specifies phase 1b of [Shared Projects](2026-12-17-shared-projects-design.md). It takes precedence over that roadmap for this phase.

## Walk through decision 017 in Storybook

Imagine you have two sessions running. One is building a Kubernetes operator. The other is writing its API guide in a separate repository. Both expect a cache to restart automatically when its image changes. After an unexpected restart during peak traffic, you want teams to opt in. **You should be able to review that change once and have both sessions pick it up without explaining it twice.**

1. **[Start on the project overview](http://127.0.0.1:6009/?path=/story/projects-decision-impact--project-panels).** Under **Build the operator**, follow **CacheCluster API** from **Generate the configuration reference**. The guide writer needs the field name, allowed values and default. The project summary says what the operator does. The linked design tells the writer exactly what to document.
2. **[Open the initial operator design](http://127.0.0.1:6009/?path=/story/projects-decision-impact--read-shared-file).** This is the file you shared after brainstorming. Close it to return to the project. Months later you can still see the original idea, even if its examples disagree with the current API. The daemon keeps this copy when the source file disappears.
3. **[Review “Make rolling updates opt-in”](http://127.0.0.1:6009/?path=/story/projects-decision-impact--discuss-before-approval).** Decision 017 changes the default from `Rolling` to `Manual`. Both values remain valid, so 017 amends 003. Read the API and controller changes, then the plan diff. It adds a test for omitted and explicit policies and changes the documentation task. You can see the consequences before approving anything.
4. **Jump to the comments.** The agent spots a gap. Some old caches have no stored policy. Under the proposed controller rule they would start behaving as Manual too. Select **@agent** to insert the follow-up question, then **Comment** to send it. The simulated reply suggests setting Manual when creating a cache and keeping the old Rolling fallback for legacy objects. **A comment cannot change what you approve.** To take that suggestion, ask the proposer to revise 017 and review the new diff.
5. **See what accepting the displayed proposal does.** Compare the [updated Design](http://127.0.0.1:6009/?path=/story/projects-decision-impact--updated-design) with the [updated plan](http://127.0.0.1:6009/?path=/story/projects-decision-impact--updated-plan). The controller now waits when a policy is missing. The plan now has seven steps in **Build the operator**, including the new admission test. These stories show the original proposal accepted as written. They do not include the agent's suggested revision.
6. **Check what each session learns.** Back in the review, open **Affected sessions → Preview agent notification → Preview focused MCP response** for **Build the controller** and **Write the API guide**. The controller gets the rule for missing policies. The guide gets the API default. Each receives a short pointer and fetches its own changes. Rejecting 017 would leave both sessions working from the original rules.

These are interactive examples under **Projects → Decision impact** in Storybook ([story source](../../../apps/desktop/src/renderer/features/projects/DecisionImpact.stories.tsx)). Run `make storybook` in this worktree if the local links are offline. Each link opens an independent snapshot. In phase 1b you own all the sessions on one daemon. Sam illustrates future collaboration. The prototype's `read_project({change_id})` preview becomes `read_change` in the daemon.

For the exact links and agent messages behind the preview, see [How decision 017 reaches the right sessions](#how-decision-017-reaches-the-right-sessions).

## What goes where

| Where        | What the next session should find                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Summary      | Teams can declare a cache in their Kubernetes namespace.                                                                   |
| Plan         | Add the admission test and update the guide. Each step names the session doing the work.                                   |
| Design       | New caches default to Manual. Explicit Rolling still works. The controller waits when an older cache has no stored policy. |
| Decisions    | 017 explains why an unexpected restart justified changing the default chosen in 003.                                       |
| Shared files | The initial sketch shows where the idea started. It can stay unchanged as requirements evolve.                             |

## From a brainstorm to working sessions

1. In a normal project session, the owner and agent agree on the first plan and design. At the owner's request the agent shares the original mockup as a dated project file. Nothing else in the conversation or workspace becomes shared automatically.
2. Once the owner agrees to publish, the agent calls `publish_project` once. The daemon publishes the summary, ordered phases and steps, design sections and links together. It assigns stable IDs and resolves references within the submission. A retry of the same request returns the same result. A second publication cannot overwrite the first. There is no invented decision for the initial design.
3. If an existing project already has a plan, publication keeps its summary, step IDs, order, owners, progress and links. The caller can group those steps and attach the first design. Other plan edits still go through the existing plan rules. An ungrouped plan works as one phase. A project's phases group deliverables. Each session still reports its own checklist through `report_status`.
4. An implementation session reads the overview, picks its step and reads the current requirements for that step. It can search the project or open a shared file for background. It need not download a transcript or read every decision.

## Keep Design useful

Organize sections by subject. A section can contain a principle such as “upgrades preserve user choices”, precise requirements, API fields, defaults, errors and examples. Render Markdown, code, YAML, tables and lists. Show a short description with **Show more** for the full text. Mark project-wide principles explicitly. Keep examples that specify required behavior with the protected rules. Keep a section's identity across renames.

Separate the authoritative text from supporting notes and examples. Every revision records its author, originating session, time, reason, base revision and changes. Restoring an older version produces a new revision under the same rules.

| What the author wants                                              | How it gets published                                                                                                                                                                                         | Example                                              |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Explain existing behavior                                          | `clarify_design` immediately updates only supporting text. Keep a visible history and send no implementation alert.                                                                                           | Add a YAML example of an explicit Manual policy.     |
| Correct a discrepancy with a settled choice                        | `propose_correction` cites the accepted decision, applicable rule and exact diff. The owner confirms or declines it once. Keep the correction in section history. A stale correction requires a fresh review. | The table still says Rolling after 017 was accepted. |
| Change intent, resolve an open question or introduce a requirement | `propose_decision` opens a review with the affected edits.                                                                                                                                                    | Change the default for new caches.                   |
| Reorder or assign work                                             | `propose_plan_change` keeps the existing ownership checks.                                                                                                                                                    | Move guide work to another session.                  |

The daemon validates the fields each operation can touch. It cannot infer meaning from prose. A supporting example never overrides the contract. If a correction lacks an applicable accepted choice, the agent must propose a decision. If the evidence conflicts, flag the disputed rule before implementing it. Teach these distinctions with the same examples in the project skill, tool descriptions and short instructions.

## What the agent skills teach

Update the two existing skills that Sessionhub installs for Codex and Claude.

- **`sessionhub`** directs agents to `sessionhub-project` when `read_status` shows project membership. Keep ordinary session reporting and artifacts local. Share a file with the project only on an explicit request.
- **`sessionhub-project`** walks through decision 017 from both sides. The proposer follows existing links, checks for missing dependencies and submits the rationale, edits and link changes together. An implementer reads the assigned step and its current requirements before coding. When change 42 arrives, fetch only `read_change` and check work already done against the returned edits. A discussion agent answers the question without changing the proposal.
- **Agents without skills** get the same routing rules in the short project instructions and MCP tool descriptions. Distinguish a general plan notice from a change ID. Explain when to clarify, request a correction or propose a decision, and how to treat shared files as background.

## One review, one outcome

Store proposals in the existing project event log. A proposal names the member who proposed it, its rationale and its specific, versioned edits to sections, phases, steps and links. It can amend part of a prior choice or replace it entirely. Preserve prior records and show which rules still apply. Only the proposer can revise a pending proposal. The proposer checks references in both directions and searches for missing links. Search hits alone create no links.

Show **Overview**, **Design** and **Decisions** in the project. Pending decisions and corrections are visible from Overview. The review shows the proposed edits above a single discussion. Use the same reviewed data for the UI, the commit and the agent response.

- Show a unified diff with unchanged context. Compare table rows by an unambiguous key and list items in order. Fall back to a Markdown line diff for ambiguous structure. Preserve code indentation. Show the full changed phase, its position, local step numbers starting at 01 and labeled step counts. Expand neighboring phases on demand.
- Keep link additions and their reasons with the affected step. The side panel lists affected sessions and related choices. Show three at first, then **Show more**. A comment count jumps to the discussion. Returning to the diff preserves a draft.
- `read_decision` includes the revision, changes and discussion. `comment_on_decision` adds an attributed comment. Keep comments attached to the decision with optional references to an edit and revision. `revise_decision` creates a new proposal revision while pending. Retain the old diff and identify comments on earlier revisions.
- Only an explicit user request to **Ask my agent** or a direct `@agent` mention starts a turn. Resume a private, ordinary session per owner and decision, or recreate it if deleted. Refresh the proposal and discussion before answering. Share only the posted answer. Deduplicate by originating comment. Quoted mentions, agent replies and replay cannot start a turn. A failed request can be retried without losing the question.
- Only the owner can accept or reject in the app. A nonblank draft changes the buttons to **Accept with comment** and **Reject with comment**. Either action records one outcome with an optional comment. Comments alone never change the proposal. Rejection changes no published content.

On acceptance, check the exact proposal revision, target revisions, references and ownership in one transaction. If a target has changed, show which one and require a fresh diff. Never silently skip an edit or apply a subset. A progress report alone cannot invalidate unrelated text. Apply the decision, plan, design, relationships, outcome and pending alerts together. The accepted decision authorizes its plan edits without a second approval. Repeated submissions cannot duplicate an outcome. Preserve the reviewed diff after later changes. Rebuilding from events must reproduce the published state without sending messages or starting sessions.

## How decision 017 reaches the right sessions

**The decision changes the design. The links tell the daemon who relies on it.** A session writing the guide can be affected even when nobody edits its step.

| Follow this link in the story                                                 | What it means after acceptance                                                                                                                                       |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 017 → 003                                                                     | 017 amends the default. The two allowed policy values from 003 still apply.                                                                                          |
| 017 → CacheCluster API, v4 → v5                                               | The default for an omitted `spec.updatePolicy` changes from Rolling to Manual. The decision keeps this exact diff even when Design reaches v6.                       |
| 017 → Reconciliation, v3 → v4                                                 | The controller waits instead of starting a rollout when the policy is missing.                                                                                       |
| 017 → Build the operator                                                      | The proposal adds an admission test linked to CacheCluster API and edits the rollout documentation step linked to Reconciliation. Both steps link back to 017.       |
| Write the API guide → Generate the configuration reference → CacheCluster API | The guide session owns a step that already depends on the changed API. The daemon finds it by following that dependency back from the API to the step and its owner. |
| Verify upgrades of existing caches → Upgrade compatibility, v2                | This rule was checked and left alone. Its session receives no alert for 017 because it has no other link to the change.                                              |

### Who creates the links

The publishing agent links phases and steps to design sections when creating the plan. Steps also inherit their phase's links. Later, the proposing agent follows those links in both directions and searches for omissions. It sends the section IDs, base revisions, edits, prior decisions being amended or replaced, and any step or link changes together in `propose_decision`. Include a reason for each new dependency. A result from a text search is only a lead.

The daemon validates IDs within the project and previews the affected sessions before approval. It derives the decision's links to changed revisions from the edits themselves. On acceptance it saves each relationship once in SQLite, in the same transaction as the edits. Rejection leaves every published link intact. A section rename preserves its ID. Reassigning a step changes which session receives future alerts. Moving a step changes inherited links. A session's `report_status` cannot erase project links.

In the plan, show **Design** and **Decisions** on separate rows under the step. The first opens the current section. The second opens the reasoning and the reviewed diff. From Design, follow a revision back to its decision or find the steps that depend on the section. In a pending decision, a design link opens the proposed change in place. Shared files have their own row and never become requirements by being linked.

### What the agent actually receives

A **new session** calls `read_step` with its stable step ID. It gets the full current sections, shared principles and the accepted choices that apply, including 017's amendment to 003. Each reference includes its relationship, target ID and relevant revision so the agent can follow it with `read_design` or `read_decision`.

A **running session** gets only a pointer. In the example, the guide step's stable ID is `12`. Its position in the updated phase is 06. Reordering steps must never redirect a message.

> Decision 017 affects your work. Call `read_change({change_id: "42"})` before continuing.

The daemon uses the calling session to select the relevant part of change 42. The guide session gets the stable step ID and the linked section before and after the edit. The following excerpt omits attribution, unchanged fields and empty lists.

```json
{
  "change_id": "42",
  "decision_id": "017",
  "amends": "003",
  "reason": "Avoid unexpected restarts during peak traffic.",
  "step_ids": ["12"],
  "links": [
    {
      "step_id": "12",
      "reason": "Document the policy default.",
      "links": { "section_ids": ["api"] }
    }
  ],
  "sections": [
    {
      "before": { "id": "api", "revision": 4, "body": "Default to Rolling when omitted." },
      "after": {
        "id": "api",
        "revision": 5,
        "body": "Default to Manual when omitted. Preserve explicit values."
      }
    }
  ]
}
```

The controller session uses the same change ID and gets the Reconciliation edit instead. If several of a session's steps are affected, return all relevant edits once and identify every matching step. Leave out unrelated sections, discussion and the original sketch. The agent checks its work against the edits before continuing. It can follow the decision ID for more context without reloading the project.

## Agent reads and delivery

| Read                           | Result                                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_project`                 | Compact summary, plan, owners, repositories, pending work, design index and managed directory location. Preserve existing plan fields.       |
| `read_step`                    | Shared principles, directly linked and inherited current sections, applicable accepted decisions, relevant sessions and file references.     |
| `read_design`, `read_decision` | One section or decision by stable ID, with revision and related links.                                                                       |
| `search_project`               | Bounded matches with kinds, short excerpts and IDs. Keep historical material distinguishable from current requirements.                      |
| `read_change`                  | The named change for the calling session, including reason, relevant edits, before and after revisions and any later superseding change IDs. |

An accepted decision or confirmed correction reaches sessions responsible for directly edited steps and those relying on affected sections or rules. Use the links and assignments before and after the edit so that removing a link cannot hide the change. A project-wide rule reaches every project session. Exclude unrelated sessions. A new assignee reads the current step. Comments, rejected proposals and file uploads do not wake implementers.

Persist unread change IDs per session. Once the edits can be read, use the existing hook, next tool response or idle delivery path to send a short pointer once. Respect open questions, permissions and stopped sessions. A successful focused read acknowledges only that change for that session. An overview read clears none of these. Keep ordinary scheduling notices separate.

## Share files through the daemon

The owner shares a file from the app or asks a project agent to call `share_project_file` for a regular file. A normal `add_artifact` stays in the session. Validate membership and an allowed source before reading. Reject unsafe paths, symlinks, special files and oversized inputs. A failure publishes nothing. Record a stable file ID, version, original display name, size, content digest, member, session and time. Never expose the source machine's absolute path to other readers.

Save a verified snapshot owned by the daemon before publishing its metadata. Editing or deleting the source, or deleting the sharing session, cannot break the shared copy. Re-sharing a changed file creates an explicit new version. A reference to a historical version keeps opening those bytes. Duplicate names cannot overwrite one another. Keep canonical bytes outside the visible directory. Remove abandoned blobs after failed writes and clean up project-owned data on project deletion without touching originals or other projects.

Maintain one read-only directory per project on the machine, outside repositories. All local member sessions can search the same files without repeated MCP calls. Include readable exports of the current design, plan and accepted decisions with stable IDs and revision information. Keep supporting files in a separate area, clearly marked as reference material. Use daemon-generated paths and an index mapping IDs to display names. The project record remains authoritative. Writes always go through daemon operations.

Publish complete files atomically. Reconcile on startup, after publication and periodically. Verify contents before exposing a file as ready. Repair missing or altered copies from trusted storage. Never follow a substituted link or write outside the managed root. Coalesce changes, bound each pass and back off repeated failures. Surface a persistent error once, keep serving trusted reads and recover when possible. A missing canonical blob must be reported as unavailable. Never import an alteration from the mirror.

Check membership on every daemon read and write. On leaving a project a session loses project tools, pending deliveries and directory discovery. Read-only permissions guard against accidental changes. Processes running as the same OS user can still read known paths and change permissions. There is no promise of revoking copies already read. Cross-machine distribution requires the separate membership and transport work.

Show shared files with their author in Artifacts and under linked steps. Open a file on a dedicated page with the name, version, sharer and **Close file**. Close and Back return to the launching view and scroll position. Treat member content as data. Never execute embedded scripts or instructions. Use the regular session file reader and grouped link rows as they land. Repositories owns pull requests and issues.

## Defaults for this first version

These are proposed implementation choices for the local release.

- An agent can share a regular file from its session folder or a declared workspace. For a sketch elsewhere, such as Downloads, the owner can select that one file in the app. That choice grants no access to neighboring files. Start with a 16 MiB limit per snapshot. Use the regular reader's preview limits for UTF-8 text. Larger or binary files stay available as files, with a clear explanation when no preview is available.
- A new share produces a new file ID. To publish another version the caller must supply that ID and its expected version. A link pins a specific version. List the latest one by default and let the reader open earlier versions. Keep files until project deletion.
- A section is the smallest unit of impact. An amendment names the affected section IDs and explains the changed rule. A step linked only to an unaffected section stays quiet. A broad link to 003 without a narrower section receives 017 as a precaution. Explain that match in the review. Do not infer dependencies from prose.
- Publishing the first design into an existing plan queues one focused publication change for each session with newly linked work. Include project-wide principles for all working sessions. The response carries the new context without a decision number. A session joining later starts with `read_step`.
- Discussion sessions can read the project and post answers. They have no assignments and receive no implementation alerts, even for project-wide changes. Only the owner can request another turn. If the proposal changes mid-answer, keep the reply tied to the revision the agent read.

The builder can choose how to store blobs and search indexes, the repair interval and retry limits, and how to factor the shared reader and diff components. Keep the existing event ordering, access checks and recovery behavior observable in tests.

## Scope and trade-offs

Defer Story, announcements, project-wide Git and Sessions pages, remote invites, review requests and merge gates. The two regular-session efforts own reusable navigation, file reading, link rows and repository grouping. Projects supply data and project-specific links.

A single mutable design document would make it hard to identify affected sessions. Requiring a decision for every example would bury the consequential choices. Separate supporting text keeps routine edits cheap while protecting the rules. A daemon-managed copy costs disk space and can lag briefly. It lets agents search locally while a focused MCP read gives them the exact reviewed revision.

## How to verify it

- Check both installers and run the same scenarios with skill guidance and with MCP instructions alone. Verify that an agent links the affected steps, chooses the right design operation, fetches only change 42 and keeps an ordinary session file private.

- Start with an empty project and with an existing plan. Publish, retry, restart and verify IDs, progress, links and historical files. Reject cross-project references and attempts to republish over live work.
- Follow 017 to the reviewed API revision and back. Publish v6 and confirm that the step now opens v6 while the decision still shows v4 → v5. Reorder the guide step and confirm that change 42 still targets the same ID. Check that the guide receives the API edit, the controller gets Reconciliation and the upgrade session gets neither.
- Run the 003 → 017 example with a controller, a guide and an unrelated session. Exercise clarification, confirmed correction, revision, stale acceptance, rejection and acceptance with and without comments. Check replay, focused reads, reassignment, supersession and independent unread changes.
- Confirm that only an explicit question starts a discussion agent. Retry a failed turn, resume after a follow-up and delete the private session. The shared thread must survive.
- Share a file, join another session, remove the original, edit the mirror repeatedly, substitute a link, interrupt a write and restart. Check bounded recovery, version pinning, membership, safe deletion and the file reader's return path.
