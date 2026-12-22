# Agent default models implementation plan

> For agentic workers, use superpowers:executing-plans for the steps below.

**Goal** Choose a default for Claude and Codex from the models each installed CLI offers.

**Architecture** The daemon validates model names and lists them through the existing request channel. Settings saves a choice with the agent. Session creation stores the final choice for resume.

**Tech stack** TypeScript, Zod, Node, React Query and Vitest.

**Spec** [Default models](../specs/2026-12-22-agent-default-models-design.md)

## Global constraints

Only run built-in lookups outside project folders. Never send a chat prompt. Keep existing configuration and launch templates valid.

## Review focus

- An explicit child model wins over a saved model.
- A change to settings cannot affect reopen.
- A lookup can hang or return invalid names.
- Codex can send more than one page.
- A saved ID can disappear from the list.

## One change for #399

- [x] In `packages/protocol/src/config.test.ts` and `packages/daemon/test/daemon.test.ts`, test independent defaults, invalid values, child overrides and resume. Run the new tests and expect missing defaults.
- [x] In `packages/protocol/src/config.ts`, share the model name schema with `packages/daemon/src/agents/model-args.ts`. Use the optional `defaultModel` in `sessions/session-service.ts` only at creation. Run the tests again.
- [x] In `packages/daemon/src/agents/agent-models.test.ts`, drive fake CLIs through both protocols. Test paging, invalid responses and timeouts. Expect a missing implementation.
- [x] Use the shared schema to filter choices in `agent-models.ts`. Wire `agents.models` from `packages/protocol/src/methods.ts` to `packages/daemon/src/daemon.ts`. Accept only claude or codex and return an array of { value, label } strings. Run the tests again.
- [x] In `apps/desktop/src/renderer/features/settings`, test both dropdowns, clearing, missing choices, retry and custom entry. Expect no Default model control.
- [x] Allow the request in `apps/desktop/src/main/renderer-methods.ts`. Add `DefaultModel.tsx` to `Providers.tsx` and index the field in `tabs.ts`. Run the settings tests.
- [x] Exercise the saved default through a real daemon in `test/e2e/codex.e2e.test.ts`. Run coverage, checks, build and end-to-end tests. Review the diff before opening one PR.

## Conventions

Use the existing agent settings save path, SelectSetting, TextSetting, commandFor and spawnTree. Store the CLI value separately from its display name.
