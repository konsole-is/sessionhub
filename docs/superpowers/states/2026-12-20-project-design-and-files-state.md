---
feature: project-design-and-files
spec: docs/superpowers/specs/2026-12-20-project-design-and-files-design.md
plan: docs/superpowers/plans/2026-12-20-project-design-and-files-plan.md
feature_branch: feat/project-design-and-files
feature_worktree: ../sessionhub-868c55e2
status: review
---

# Project design and shared files

The owner approved phase 1b for one owner with multiple sessions on one daemon. The owner requested local review, a PR, Copilot review until clean and merge after green checks. No installation in the owner's profile was requested.

## Implementation

- `d1f46347` holds the approved design, plan and interactive examples. The Storybook scenarios also illustrate future collaboration.
- `d2404ca3` adds the project protocol, daemon, migrations, session tools and skill templates for Codex and Claude.
- `93a59dbe` adds the desktop views and connects them to the daemon.
- `755a1df2` orders the project migration after turn results. `d2b363a0` closes archived discussion access, uses open sections and exercises two repositories in Electron. `233344e2` integrates compact phase rows and restores focus when a link reveals a step.

## Reproduce the local walkthrough

Run the Electron test named “accept a decision once” in `apps/desktop/e2e/project.spec.ts` after building. One session shares a sketch, overwrites the original and proposes changing the CacheCluster default. A second session reads the shared snapshot from the directory and asks a question. The owner accepts with a comment. The guide reads one change and sees the new default and decision on its step.

## Integration notes

The walkthrough uses scripted agents and an isolated profile. On-demand discussion tests use a controlled session service. The daemon keeps snapshots outside repositories and repairs the read-only export. Processes with the same OS identity can still change file permissions.

Local merge `659d5b08` includes the session repository work from #335 through `b8da3af9`. Check for subsequent changes before integrating with main. Projects use the session sidebar and repository list. Phase links and repository entries use Git state colors. The Project Navigation stories exercise the real Overview, Design and Decisions views with sample data. Try searching the lists, switching items with the arrow keys and returning with Shift+Backspace in Electron.

The integration of #333 and #338 in `0b50e868` shares FileReader, StepLinkRow and PhaseLinkRows with ordinary sessions. The repository and artifacts panels share opened.ts. The project keeps its version selector and author information.

## Local review

Review base `128807b7ed90b7f9c0bb8bf425ab620f6abd8acb`. Round one addressed eight findings about replacement scope, changed recipients, historical approval, directory removal, reference availability, discussion interruption, queued questions and the desktop review protocol. No declines.

Round two addressed stale dependencies, discussion restart, returning from a file, superseding assignments, durable cleanup retries, publication receipts and same-name repositories. No declines.

Round three reviewed `80c42d0a`. The owner approved continuing until clean. The daemon and desktop now resolve the current decision together regardless of proposal order. Focused changes include summary edits and point to later updates. Retried questions wait for the agent to start and quoted mentions stay quiet even with contractions. No declines.

Round four reviewed `b182c497`. Five fixes cover stale links to replaced decisions, plan-only replacements, summary delivery without an explicit global flag, mentions inside multiline quotes or code, and missing references during a directory rebuild. No declines.

Round five reviewed `483cacab`. Six fixes cover decision scope across unrelated sections, removing a project-wide rule, plan-only supersession, Markdown block quotes, historical dependency previews and locating large or binary file snapshots. No declines.

Round six reviewed `096be1c3`. Four fixes cover correction IDs used as dependencies, links from changed phases to their decisions, missing discussion workspaces and retry delays when a repair batch skips a missing reference. No declines.

Round seven reviewed `1b3662ad`. Four fixes cover correction scope, removed link history, historical comment targets and directory swaps during repair. No declines.

Round eight reviewed `d390e4f7`. Four fixes cover replaced decisions during link removal, follow-up questions without turn hooks, cancellation and retry of delayed notices, and withholding unsafe local search paths. No declines.

Round nine reviewed `0e74f29b`. Three fixes cover direct links in step reads, current requirements from project-wide decisions, and matching a discussion reply to the active question. No declines.

Round ten reviewed `186ec265`. Three fixes cover parent segments in shared file paths, substituted reference links and returning to a phase that finished while reading a file. No declines.

Round eleven reviewed `519b046d`. Four fixes cover HTML examples in mentions, unchanged links in historical reviews, files outside the published index and direct mentions in outcome comments. No declines.

Round twelve reviewed `ffd15ad6`. Four fixes cover Markdown indentation in outcome comments, publication notices for new assignments, search result sources and invalidation of altered references between repair batches. No declines.

Round thirteen reviewed `d468d656`. Three fixes cover changes to exported documents between repairs, agent startup failure on the first discussion question and listing the latest shared file while keeping older links pinned. No declines.

Round fourteen reviewed `4bfa725d`. Two fixes cover a discussion process that dies after launch with its shell still open and a file changed while the daemon verifies its contents. No declines. Both comment flags relative to the original review base were introduced on main in #339 and #341. Both files are identical to the target branch.

Round fifteen reviewed `e37badd2`. Four fixes cover revealing the verified reference alone, separating current links from earlier design text, giving untracked agent questions a ten-minute reply limit and distinguishing identical session titles in the review. No declines.

Round sixteen reviewed `ab037509`. Draft text and the selected change now survive returning from a session. A missing file version leaves verified files searchable. Discussion events only log changed comments and project overview reads fetch writer IDs without parsing the event history. No declines.

Round seventeen reviewed `97717669`. Preserve the remaining local copy of an unavailable snapshot outside search, pin effective decision targets in plan reviews and restore expanded phases on Back. No declines.

Round eighteen reviewed `d8f3106d`. Swapping the first two steps of a later phase preserves the phase. The review limits amendments to the sections that the link covers. No declines.

Round nineteen reviewed `5a1f9939`. Include inherited decisions in dependency checks when the scope changes. Preserve group membership after a preceding phase empties. Report incomplete repair batches as partial. No declines.

Round twenty reviewed `120f2f82`. Replace read-only files on Windows through a checked handle, validate direct links even when inherited and keep upward moves in the adjacent phase. Linux tests simulate Windows rename restrictions. No declines.

Round twenty-one reviewed `ffd5434d`. Show the source diff when Markdown can hide table edits. Keep empty phases and their links in the overview and local plan. Ignore quoted mentions in guillemets. Refresh healthy files during recovery when the project changes. No declines.

Round twenty-two reviewed `462b429c`. Keep the launching phase open when using Back from a file, even if it finished during the read. Require a reason on linked phases and keep step and phase reasons distinct in focused changes. No declines. Integrated main through #346 and preserved both Git item imports.

Round twenty-three reviewed `5ebb3745`. A confirmed correction now invalidates an older proposal to link to the whole decision. A fresh review and the implementing session both see the applicable correction. No declines.

Round twenty-four reviewed `febd83ca`. Reading an old correction identifies the change that withdrew the shared rule. Encoded quotation marks protect quoted mentions and escaped mentions stay inert. No declines.

Round twenty-five reviewed `976a42e2`. The review shows when a replacement narrows project-wide scope to linked work. Search and step reads agree about superseded corrections. No declines.

Round twenty-six reviewed `48c5f3b0`. Use the Markdown parser to detect hidden cells in nested tables. Return current steps and sessions when reading an accepted decision, separately from its original review. No declines.

Round twenty-seven reviewed `0ea156ff`. Outcome comments can reference a specific edit. The review shows removed phase reasons even without links, and the daemon refuses proposals whose review would be empty. No declines.

Round twenty-eight reviewed `2209e3af`. Reading a withdrawn requirement identifies the later decision that restored it. No declines.

Round twenty-nine reviewed `62daf02a`. Ignore the automatic decision link when checking for empty edits. Count decoded characters for multibyte file previews. No declines.

Round thirty reviewed `12a94f17`. Validate individual step edits within a larger change. A proposer can send the proposal from read_decision back through revise_decision with its phase and step links intact. No declines.

Round thirty-one reviewed `205211d8`. Compare the resulting order with and without a step's moves so other insertions and removals cannot hide an edit or create a false one. No declines.

Round thirty-two reviewed `f91879b4`. Preserve the previous source and reason when changing a dependency. Inline formatting no longer turns an email address into an agent mention. No declines.

Round thirty-three reviewed `56926fd6` and found no issues. Main then changed. Integrated main through #350, keeping both imports in the desktop app.

Round thirty-four reviewed `d5e16649`. Return an unsubmitted notice before the database closes and wait for resumed agents to become ready before typing a follow-up. No declines.

Round thirty-five reviewed `f5aed639`. Allow a change of decision scope without rewording unchanged sections. Step and change reads include the effective scope of each rule. No declines.

Round thirty-six reviewed `60df646a`. Accept follow-up questions after an MCP reply even when the session never reported turn hooks. Return phases in the same format as a proposed edit. No declines.

Round thirty-seven reviewed `0ca68b5b`. Keep indentation in Markdown that agents post in decisions and comments. Blank text still fails validation. No declines.

Round thirty-eight reviewed `6da6bad6`. Distinguish the scope of a replacement decision from a section that remains project-wide. Include the phase name and reason before and after an edit. Allow comments on a changed project summary. No declines.

Round thirty-nine reviewed `0cc49aa9`. Removed links show the original design title and still jump to the diff. The desktop and daemon use the same list of comment targets, including phases that change position. No declines.

Round forty reviewed `0c0da7e7`. Save each section's effective scope in the reviewed revision and reuse it in the diff and the agent's update. Exercise continuing a discussion after archiving its private session. No declines.

## Pending snapshot

[PR #353](https://github.com/konsole-is/sessionhub/pull/353) is open from `feat/project-design-and-files` to main. At `c0fc3f77`, Windows checks failed on renaming children of pinned directories and comparing short and long temporary paths. Windows directory handles now allow child renames and the package test resolves native paths. The daemon opens shared files relative to the pinned directory and checks the file identity before and after reading. Both substitution tests reproduced the problem on the prior code and passed locally with the fix.

Use Sessionhub for CI and review delivery. Check the Windows and macOS results for file sharing, repair and deletion. GitHub requests Copilot automatically on push. Finish the review loop on the final head and wait for green checks and the owner's human review decision before merging.
