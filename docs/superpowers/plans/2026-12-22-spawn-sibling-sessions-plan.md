# Spawn sibling sessions implementation plan

> For agentic workers, use the direct single-task path in developing-a-feature. Steps use checkbox syntax for tracking.

**Goal** — Let agents choose the session that should track new work (#381).

**Architecture** — Add a distinct MCP tool so older daemons reject unsupported requests. Reuse session creation and let parent links drive the existing sidebar and project views.

**Tech stack** — TypeScript, Zod, SQLite, Vitest.

**Spec** — [Spawn sibling sessions](../specs/2026-12-22-spawn-sibling-sessions-design.md)

## Global constraints and conventions

Keep child launches compatible. Use `placement: "parent" | "root"` and the existing prompt, title, model and folder fields. Teach the choice by task ownership.

## Review focus

- Missing or stopped parents cannot receive new work.
- Parent and caller can belong to different projects.
- Relative folders refer to the caller.
- A busy linked worktree must stay untouched.
- Simultaneous and chained launches must respect the limit.

## One task — expose both placements through MCP

- [ ] In daemon project, worktree and agent tests and the CLI tool list, assert the placements, guidance and five cases above. Run the new tests and expect an unknown tool.
- [ ] Share launch fields in `agents/tool-schemas.ts` and route `spawn_sibling_session` through `agents/mcp-tools.ts` and `sessions/session-service.ts`. Preserve the parent's project for siblings. Store the original tree ID privately for independent starts in the daemon store. Count pending and live independent sessions against ten per original tree.
- [ ] Update `agents/skill.ts` and `docs/architecture.md`. Exercise both placements through the real MCP client in `test/e2e`, including archiving the original tree.
- [ ] Verify with coverage, lint, type checks, end-to-end tests and a local review. Commit the feature and open one PR against main.
