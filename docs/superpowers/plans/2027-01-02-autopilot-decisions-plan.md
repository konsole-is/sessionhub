# Autopilot decisions implementation plan

**Goal** — Implement the three modes in project decision 008.

**Architecture** — Keep the mode in the project event log. Apply the review rules in the daemon. Use one fresh session per delegated revision.

**Tech stack** — TypeScript, SQLite, React and Vitest.

**Spec** — [Project decisions on autopilot](../specs/2027-01-02-autopilot-decisions-design.md)

## Global constraints

Only the owner changes the mode. Use the existing session service for every provider. Tests use simulated agents.

## Review focus

Check legacy settings, wrong sessions, stale revisions, owner intervention and reviewer failure.

## Conventions

Use decisionMode in the protocol, snake case in agent tools and the existing design events for decisions.

## Steps

- [x] In project-alerts.test.ts assert that old settings leave a proposal pending and autonomous mode returns an accepted decision with its author and no bell alert. Run the tests before adding the mode to the protocol, project rules and ProjectService. Run them again after the change.
- [x] Exercise the delegated path in the same tests and through MCP. Verify that only the assigned reviewer can decide once. Simulate a revision, owner action, cancellation, timeout and restart. Add the reviewer lifecycle and scoped verdict tool to the daemon.
- [x] Test the setting and outcome in the project page. Wire the mode to Autopilot.tsx and display who decided in Decisions.tsx.
- [x] Run the project tests with coverage, type checks and lint. Review the diff and verify a scripted agent can submit a verdict. Commit the change.
- [ ] Open the PR. After CI passes, remove the working plan and state. Merge after checks pass on the final commit.
