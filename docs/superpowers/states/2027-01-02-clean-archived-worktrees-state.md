---
feature: clean-archived-worktrees
spec: docs/superpowers/specs/2027-01-02-clean-archived-worktrees-design.md
plan: docs/superpowers/plans/2027-01-02-clean-archived-worktrees-plan.md
tracking_issue: '#730'
status: review
---

# Clean up archived worktrees

## Phases

1. Share eligibility checks between archive and explicit cleanup.
2. Connect the Settings view and verify the flow.

## PRs / worktrees

| Issue | Branch                        | Worktree path          | Base | Status      |
| ----- | ----------------------------- | ---------------------- | ---- | ----------- |
| #730  | feat/clean-archived-worktrees | ../sessionhub-6ef2d98c | main | in-progress |

## Pending snapshot

1. Verify the archive and Settings changes locally. Run the local review loop on the full diff against main.
2. Open one PR for #730 when the local review is clean. Keep the private inventory out of Git.
3. Request Copilot reviews until clean and wait for green CI on the latest commit. Check the planning files before merging.
