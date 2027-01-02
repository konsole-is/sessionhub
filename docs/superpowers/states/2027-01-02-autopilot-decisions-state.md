---
feature: autopilot-decisions
spec: docs/superpowers/specs/2027-01-02-autopilot-decisions-design.md
plan: docs/superpowers/plans/2027-01-02-autopilot-decisions-plan.md
feature_branch: feat/autopilot-decisions
status: awaiting-ci
---

# Project decision approvals

Sessionhub Projects decision 008, step 98878f8a-93af-4cd6-9f2d-ff5535e11e9d. One branch in ../sessionhub-d2368017.

## Resume checklist

Wait for the checks on feat/autopilot-decisions. After they pass, remove this file and the working plan. Merge the PR after the checks pass on the final commit.

## Local review

Local review covered 16 rounds from daca7d8d through cb2fd684. Type checks, lint, formatting, the desktop build, 899 focused tests, seven Gemini tests and eight scripted scenarios passed. Two focused tests were skipped.

The full suite ran during edits. All 12 failures passed on rerun.

## Pull request 740

Review base: 31c37285b7f41cdc5417b2d6d3f2f04e02c690d5

One-shot Claude sessions now check the verdict with read_decision. They cannot request an automatic resume after exit. The updated branch passed 906 focused tests and eight end-to-end scenarios. Two focused tests were skipped. Type checks, lint, formatting and the desktop build passed.

The inbox now checks project changes again after reconnect recovery. This clears an unread alert if the owner decided during the first read. The focused run passed 605 tests and skipped two. All eight project end-to-end scenarios passed.

Sessionhub retries the original Gemini conversation if the reviewer disconnects during restart or fails to stop. It keeps the slot reserved until shutdown. The updated branch passed 911 focused tests, eight Gemini tests and eight end-to-end scenarios. Two focused tests were skipped. Type checks, lint, formatting and the desktop build passed.

If reconnect recovery fails, the inbox tries again on the next project change or reconnect. The merged branch includes main through d1ee71b8. A proposal can ask for owner approval after the agent returns it to the owner. The merged branch passed 1,204 focused tests and eight end-to-end scenarios. Two focused tests were skipped. Type checks, lint and the build passed.
