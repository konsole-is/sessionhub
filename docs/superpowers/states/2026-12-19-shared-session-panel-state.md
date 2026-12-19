---
feature: shared-session-panel
spec: docs/superpowers/specs/2026-12-19-shared-session-panel-design.md
plan: docs/superpowers/plans/2026-12-19-shared-session-panel-plan.md
tracking_issue: 319
status: review
---

## Phases

One change for #319 on feat/shared-session-panel. File navigation verified. Shared layout implemented. Local checks and review passed.

## Resume checklist

Request Copilot until clean and wait for green checks on the latest commit.

## Local review

Review base bd3490d0d4da572ce583c62fcdcf214cdfb2b149. Round one found child worktree routing, missing unchanged file previews and repeated scrolling on restore. All three have regression coverage. No declined findings.

Round two found a symlink outside the worktree and a vertical keyboard move in shell rows. The session now uses the same file lookup as terminal links, and the shell handles vertical navigation in both views.

Round three found no blocking defects. The image viewer rule applies to external images. Worktree images follow the same Changes route as other worktree files.
