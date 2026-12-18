---
feature: codex-session-integration
spec: docs/superpowers/specs/2026-12-17-codex-session-integration-design.md
plan: docs/superpowers/plans/2026-12-17-codex-session-integration-plan.md
tracking_issue: 247
feature_branch: feat/codex-session-integration
status: review
---

# Codex session integration

## Phases

Design approved. One PR to main. Implemented the CLI and desktop installation, native hooks and MCP support. Local review continues.

## Local review

Two rounds found issues with profile detection, launch context and foreground process checks. Fixed all findings. No declined findings. The live Codex smoke check covered discovery. A scripted terminal exercises the installed hooks against a real daemon and MCP server.

## Resume checklist

Check the branch, issue 247, working tree and plan before continuing.
