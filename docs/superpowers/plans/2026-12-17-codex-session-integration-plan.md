# Codex session integration implementation plan

**Goal** Give Codex sessions the install and reporting behavior described in the approved design for #247.
**Architecture** Keep a single daemon, session store and tool set. Isolate Codex file formats at the installation and hook boundaries.

## Conventions

Use TypeScript, named exports, .ts imports, Vitest fixtures in temporary homes and existing RPC errors. Preserve default Claude call shapes.
The install module exports synchronous codexStatus(dir, cli), installCodex(dir, cli) and uninstallCodex(dir, cli) returning InstallStatus extended with optional agent, skills and problem. CLI and desktop use the same install RPCs. Hooks use agent codex with native event names.

## Tasks

- [x] In packages/daemon/src/install test conflicting settings and repeat installs. Implement codex-install.ts for both skills, hooks and MCP. Check actual Codex discovery.
- [x] In daemon agents test native Codex events and transcript recovery. Share turn handling, isolate native IDs, ignore stale and nested hooks and handle interruption.
- [x] Extend protocol install methods and connect CLI and desktop. Test explicit selection, repair and removal while preserving Claude defaults.
- [x] Integrate daemon dispatch, launch instructions, worktree safety and fallback. Check two-session routing and run targeted tests before full typecheck, lint and tests.
- [ ] Review the combined diff for configuration loss, session crossover and Claude regressions. Resolve findings before opening the PR. Verify Copilot and latest CI before merge.
