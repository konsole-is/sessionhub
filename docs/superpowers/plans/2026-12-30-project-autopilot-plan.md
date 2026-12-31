# Project autopilot implementation plan

> Follow the feature development workflow for each change. Use test-driven development for each step. The checkboxes record progress.

**Goal** Start ready project steps automatically and resume sessions whose prerequisites have cleared.

**Architecture** The daemon owns scheduling and reservations. The project event log records declarations and project controls. The desktop uses typed requests and shows the daemon’s state.

**Stack** TypeScript, Node.js, SQLite, React, Vitest.

**Design** [Project autopilot](../specs/2026-12-30-project-autopilot-design.md), Sessionhub Projects decision 002 and the owner’s repository rule in amendment 003.

## Global constraints

- Only the owner enables autopilot and sets the prompt. Agents can record dependencies.
- Keep manual launches compatible with older plans. A project with no saved settings starts with autopilot off.
- Use provider-neutral session methods, separate worktrees, and existing project request validation. Treat project metadata as data.
- Use the scripted agent through the real MCP path. Never start a real agent in tests.

## Review focus

- A step added before its final wait cannot launch.
- A missing or stale repository in a multi-repository project cannot select the most recent folder.
- An automatic start cannot duplicate a manual start or survive a pause during placement.
- A completed prerequisite cannot clear an owner question or a CI wait.
- A blank override suppresses extra instructions even after the global default changes.

## Contracts

These changes are sequential. Each consumer uses the preceding merged protocol. No placeholder exports or shared branches are required.

| Producer | Consumer   | Contract                                                                                                                                                                                                                         |
| -------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #663     | #666, #667 | `ProjectStep.dependenciesDeclared?: true`, `ProjectStep.repository?: string`, `autopilotRepository(step: ProjectStep, repositories: ProjectRepository[]): ProjectRepository \| undefined`. Match the main checkout path exactly. |
| #666     | #667       | `projects.setAutopilot({ projectId, enabled, limit, prompt })` returns the updated `ProjectView`. A null prompt inherits Settings. A string replaces it. The daemon advertises `project-autopilot`.                              |

## Conventions

Keep plan types in `packages/protocol/src/model.ts` and selectors in `project-plan.ts`. Use camelCase in the protocol, snake_case in agent tools, and the existing plan change vocabulary. A wait names another step. A session can wait for an owner or external event independently. The renderer never computes who starts. Name files after their behavior.

### Record prerequisites and destinations (#663)

- [x] In `packages/daemon/src/projects/plan-advice.test.ts`, exercise the public project service with old steps, explicit empty and populated declarations, stale and duplicate IDs, changed and removed waits, repository selection and log replay. In `packages/daemon/src/agents/mcp-tools.test.ts`, round-trip the tool through both project reads.

```ts
expect(stepOf('Docs').dependenciesDeclared).toBeUndefined();
plan({ kind: 'declare', stepId: ids.Docs, waitsFor: [], repository: null });
expect(stepOf('Docs').dependenciesDeclared).toBe(true);
plan(wait('Docs', 'Parser'));
expect(stepOf('Docs').dependenciesDeclared).toBeUndefined();
```

- [x] Run `pnpm exec vitest run plan-advice.test.ts mcp-tools.test.ts`. Confirm that the declaration is missing.
- [x] Add `declare` to the protocol and agent schemas with the complete ID list and a nullable project repository path. Reject stale sets and unknown paths in `project-rules.ts`. A declaration cannot remove waits. Apply it in `project-events.ts`, persist it through `store/db.ts` and `store/store.ts`, and invalidate it on dependency changes. Preserve existing manual readiness. Support pending changes, the project mirror, agent guidance and the desktop change description.
- [x] Repeat the tests with coverage. Confirm that replay preserves explicit independence, missing paths stay blocked, and no existing manual start changes. Commit the step changes and review the diff before opening the PR.

### Start and resume sessions (#666)

- [x] Add `packages/daemon/src/projects/autopilot.test.ts` and integration coverage beside `start-on-steps.test.ts`. Cover opt-in, partial groups, order, capacity, prompt snapshots, concurrent requests, stale state at launch, repeated notifications, failed placement and explicit retry.

```ts
expect(eligible.map((group) => group.stepIds)).toEqual([[parser], [docs, examples]]);
expect(holders().Parser).toBe(originalSession);
expect(holders().Blocked).toBeNull();
```

- [x] Run `pnpm exec vitest run autopilot.test.ts start-on-steps.test.ts` and see the missing request or scheduler.
- [x] Define `ProjectAutopilot` with `enabled: boolean`, `limit: number`, `prompt: string | null` and a visible failure reason. Add owner-only settings through `methods.ts`, the daemon request handler, project rules, events and store. Use a default of two, require a positive integer and read the default prompt from `config.ts` only at launch.
- [x] In `projects/autopilot.ts` implement `Autopilot.start(): void` and `stop(): Promise<void>`. Coalesce project and session changes, reconcile on startup and allow only one pass at a time. Recheck state before submit. Take eligible resumes first, then independent ready groups by plan order. Count active sessions and in-flight reservations once. Never mix repositories. Block absent, stale and undeclared destinations. Reuse `SessionService.create` and `ProjectService.reserveSteps` with no wait override. Require a separate worktree. Release failed starts and latch the error until retry.
- [x] In `agents/tool-schemas.ts`, `mcp-tools.ts` and `turn-reports.ts`, allow `end_turn` with an external wait to identify the held step via `dependency_step_id`. Validate ownership and record a reason tied to that turn. Use the existing message path to resume the same session once. Recheck the wait, session, question, step and project before delivery. Test cancellation on a new turn, pause, a question or a changed assignment.
- [x] Repeat the tests with coverage. Exercise the real daemon and fake agent. Commit after both passes and review before opening the PR.

### Project and Settings controls (#667)

The daemon exposes `ProjectView.autopilot` with `enabled`, `limit`, `prompt` and `failures`. Each failure names the affected `stepIds` and a `message`. Save the enabled settings again to retry. The global default is `Config.autopilotPrompt`. Allow the new project method in `apps/desktop/src/main/renderer-methods.ts` when connecting the controls.

- [x] Add renderer tests in `apps/desktop/src/renderer/features/projects/Autopilot.test.tsx` and the settings tests. Assert the visible state and saved requests for pause, resume, limits, dependency confirmation, missing repositories, launch errors, blank overrides, inheritance and older daemons.

```ts
expect(screen.getByRole('button', { name: 'Pause autopilot' })).toBeEnabled();
expect(screen.getByRole('textbox', { name: 'Project prompt' })).toHaveValue('');
```

- [x] Run `pnpm exec vitest run Autopilot.test.tsx SettingsView.test.tsx`. Confirm the controls are absent.
- [x] Add `Autopilot.tsx` beside `ProjectView.tsx`. Use the project query and the existing settings controls. Surface the default in Settings and show the source and effective prompt in the project. Let the owner declare the displayed waits and select from project checkouts. Preserve manual start controls from #652 and hide unsupported actions on older daemons.
- [ ] Repeat the tests with coverage and inspect the rendered controls. Commit and review locally.

### Integrated verification

- [x] Drive one project through `test/e2e/project-plan.e2e.test.ts` with `test/e2e/project-agent.mjs`. Show independent sessions working, one paused on a dependency and the original session resuming once while an owner question remains open.
- [x] In `apps/desktop/e2e/project.spec.ts`, choose a repository, start and pause autopilot, then reopen the project and check its saved limit and prompt.
- [x] Run the project tests, lint, promise lint, type check and end-to-end checks. Inspect the complete diff and update the guide.
- [ ] Resolve any local findings before opening each PR. Request Copilot until clean and require green CI for the latest commit before each merge.
