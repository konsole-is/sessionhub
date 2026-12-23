---
feature: lazy-session-history
spec: docs/superpowers/specs/2026-12-23-lazy-session-history-design.md
plan: docs/superpowers/plans/2026-12-23-lazy-session-history-plan.md
tracking_issue: 420
status: local-review
---

# Load session history on demand

## Phases

One change covers the current screen, older rows and Activity jumps for #420.

## PRs / worktrees

| Issue | Branch                    | Worktree path          | PR      | Status      |
| ----- | ------------------------- | ---------------------- | ------- | ----------- |
| #420  | feat/lazy-session-history | ../sessionhub-fa43e0ad | pending | in-progress |

## Resume checklist

Read the design and plan, inspect the worktree and compare the latest commit with the PR. The owner delegated routine decisions and requires local review, clean Copilot review and green checks before merge.

## Local review

Review base 9832621ffa5fbd0fdf7c2a8d9b17bca31654fc95. Twelve reviews found issues with resizing, terminal state, history expiry, page boundaries and keyboard focus. All findings have regression tests and fixes. No findings were declined. The branch includes the terminal query changes in #424. Continue until a fresh review is clean.
