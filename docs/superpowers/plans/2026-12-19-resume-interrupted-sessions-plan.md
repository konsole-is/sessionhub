# Resume interrupted sessions implementation plan

**Goal** — Resume interrupted work without asking the owner to send a prompt.

**Architecture** — Capture working conversations before recovery. Bind each to its automatic reopen and send through the daemon queue on a matching live start hook.

**Tech stack** — TypeScript, Vitest and the daemon test agent.

## Task 1. Recover a working turn

- [x] In `packages/daemon/test/daemon.test.ts`, restart with a saved conversation and check the agent receives one prompt. Check exclusions and changes of conversation. Run the tests and confirm that the prompt is missing.
- [x] In `packages/daemon/src/sessions/session-service.ts`, record interrupted conversations, bind the message to the reopened terminal and cancel stale deliveries. Pass accepted live hooks from `packages/daemon/src/daemon.ts`.
- [x] Run the daemon tests with coverage, then lint, type checks, tests and build. Review the diff before opening one PR.

## Conventions

Use the existing sessionhub message prefix and queue. Keep restart state in memory.
