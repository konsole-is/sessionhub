---
feature: chat-dictation
spec: docs/superpowers/specs/2026-12-19-chat-dictation-design.md
plan: docs/superpowers/plans/2026-12-19-chat-dictation-plan.md
tracking_issue: 321
feature_branch: feat/chat-dictation
status: review
---

## Phases

One PR for #321 in ../sessionhub-2ae8aec1. Implemented, in local review.

## Resume checklist

Check git status, the plan and #321. Review locally before opening a PR. Request Copilot until clean and wait for green checks on the latest commit.

## Local review

Review base 2d8f35a014bc03c9a086aa3648a02dfd03b4dac9. Round 1 found a newer quote replacing the fix target and overlapping reports preventing completion. Both have regression tests. Round 2 found duplicate completion reports reopening the host and a stale recorder cancelling a new run. Both have regression tests. Round 3 found a new auto-fix could be closed by an earlier report. Added a regression test and invalidated the earlier report on dispatch. Round 4 found conflicting instructions for agents without the installed skill. The MCP server and skill now share one private reply rule. Round 5 found that manually publishing a private answer could quote the wrong edit. Private requests and replies now remember their host revision. Round 6 found that a short follow-up could lose its context. Prompts now repeat the host comment and any pending decision. Round 7 found that later comments on a review thread could be missed. Prompts now use the latest host feedback. Round 8 found that an edit retaining the comment id left stale text in the local copy. Sync now updates the host text in place. No declined findings.
