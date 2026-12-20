---
feature: project-design-and-files
spec: docs/superpowers/specs/2026-12-20-project-design-and-files-design.md
plan: docs/superpowers/plans/2026-12-20-project-design-and-files-plan.md
feature_branch: feat/project-design-and-files
feature_worktree: ../sessionhub-868c55e2
status: review
---

# Project design and shared files

The owner approved local phase 1b. This branch includes main through `91f478ab`. The project runs on one daemon for one owner with multiple sessions. No publication or installation in the owner's profile was requested.

## Implementation

- `d1f46347` holds the approved design, plan and interactive examples. The Storybook scenarios also illustrate future collaboration.
- `d2404ca3` adds the project protocol, daemon, migrations, session tools and skill templates for Codex and Claude.
- `93a59dbe` adds the desktop views and connects them to the daemon.
- `755a1df2` orders the project migration after turn results. `d2b363a0` closes archived discussion access, uses open sections and exercises two repositories in Electron. `233344e2` integrates compact phase rows and restores focus when a link reveals a step.

## Reproduce the local walkthrough

Run the Electron test named “accept a decision once” in `apps/desktop/e2e/project.spec.ts` after building. One session shares a sketch, overwrites the original and proposes changing the CacheCluster default. A second session reads the shared snapshot from the directory and asks a question. The owner accepts with a comment. The guide reads one change and sees the new default and decision on its step.

## Integration notes

The walkthrough uses scripted agents and an isolated profile. On-demand discussion tests use a controlled session service. The daemon keeps snapshots outside repositories and repairs the read-only export. Processes with the same OS identity can still change file permissions. The desktop currently uses project-specific file and link components. When integrating the regular-session changes from #333 and #335, check the file reader, grouped links and repository panel together. Keep the shared opened-artifact state in one place.

review base: 1e613b6599c81a6986c44839d2c8f9a34c232b40
