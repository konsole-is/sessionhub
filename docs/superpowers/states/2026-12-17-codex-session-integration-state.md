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

Design approved. One PR to main. Implemented the CLI and desktop installation, native hooks and MCP support. PR #252 is open. The first Ubuntu check exposed a test that read the terminal before the prompt appeared. Wait for the prompt in the output.

## Local review

Five rounds covered profile detection, launch context, foreground process checks and safe removal. The last review found no remaining high or medium issues. Malformed TOML can hide the desktop Remove button. The CLI remains available. The live Codex smoke check covered discovery. A scripted terminal exercises the installed hooks against a real daemon and MCP server.

## Resume checklist

Check the branch, issue 247, working tree and plan before continuing.
