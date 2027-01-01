---
feature: session-navigation
spec: docs/superpowers/specs/2027-01-01-session-navigation-design.md
plan: docs/superpowers/plans/2027-01-01-session-navigation-plan.md
tracking_issue: 720
feature_branch: feat/session-navigation
status: local-review
---

# Session navigation

Single PR from the Session Hub worktree. The owner approved the Storybook design. Keep all six examples and the component stories current. Review locally, then request Copilot until clean. Merge only with green checks on the latest head.

## Local review

Round one reviewed 44dad099 against dfd2cf56. The fixes keep keyboard focus in the correct column, include project steps and requested file tracking in Phases, and keep the code gutter clear during tours. No findings were declined. The project Git view keeps its existing list.

Round two reviewed e3c823f3. The fixes keep the active filter or review page focused, allow large keyboard steps on the divider, and clear the highlighted concern on Back. The architecture notes describe the current layout. No findings were declined.
