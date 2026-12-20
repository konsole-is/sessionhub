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

The desktop still uses project-specific file and link components. When integrating #333, check the file reader, grouped links and repository panel together. Keep the shared opened-artifact state in one place.

## Local review

Review base `128807b7ed90b7f9c0bb8bf425ab620f6abd8acb`. Round one addressed eight findings about replacement scope, changed recipients, historical approval, directory removal, reference availability, discussion interruption, queued questions and the desktop review protocol. No declines.

Round two addressed stale dependencies, discussion restart, returning from a file, superseding assignments, durable cleanup retries, publication receipts and same-name repositories. No declines.

Round three reviewed `80c42d0a`. Five findings remain. Resolve broad dependencies independently of proposal order in `design-reader.ts` and hide replaced choices in `ProjectLinks.tsx`. Include the reviewed summary change in `design-impact.ts`. Check that a reopened agent is ready before delivering a retry and distinguish contractions from quoted mentions in `discussion-agent.ts`.

## Pending snapshot

The branch includes main through `a8c5e938` (#335), whose tree matches the integrated `b8da3af9`. The project views now render Markdown changes, reuse session phase controls and link filtered Git results to their sessions. #333 was open at the start of review.

The local review loop requested continuation after round three. Upon confirmation, add regression tests for the five findings, fix them and run the full checks. Continue independent local review against `a8c5e938d1755980ec4fd7b5da31378d56d034e9`. Open a single PR to main after a clean round. GitHub requests Copilot automatically on push. Use Sessionhub for CI and review delivery. Finish the Copilot loop on the final head and merge once review and checks are clean.
