# Load session history on demand

> Use superpowers:subagent-driven-development. Track each task below.

**Goal** Open a busy session at its current screen, then load earlier rows and Activity entries only on demand.

**Architecture** The daemon follows terminal writes and resizes, saves a compact history and returns the current screen on attach. The desktop prepends history without replaying commands in the live pane. Activity pages feed the same message jump as the live terminal.

**Tech stack** TypeScript, SQLite, xterm.js 6, Electron, React and Vitest.

**Spec** docs/superpowers/specs/2026-12-23-lazy-session-history-design.md

## Constraints and conventions

Use the existing typed RPC map in packages/protocol/src/methods.ts, the renderer allowlist and the React query cache. Use optional request and reply fields for mixed versions. Keep one PR for #420 so jumping to older Activity entries works across both page boundaries. Keep all work on disk in this session worktree.

## Tasks

- [ ] Page Activity. Test the store query and the Activity component with equal times, filters, new arrivals, failure and retry. Change store.ts, daemon.ts and overview.get to limit Activity before transfer. Use (at, id) for page boundaries. Add Show older, preserve pinned prompts and pass the combined list to newerAlike. Run the focused tests.
- [ ] Track the latest terminal screen. Exercise large writes, resizing, partial escapes and alternate screens against uninterrupted headless terminals. In packages/daemon/src/pty follow output in order with bounded memory. Keep compact older rows, expire old positions and preserve the legacy replay API. Test the initial response size, page order, clear and process replacement.
- [ ] Restore the desktop terminal. Test the bounded attach and scroll requests in TerminalPane. Prepend historical rows without sending their commands to the live terminal. Preserve viewport, input, selection, links, wrapping, full-screen handling and the configured limit. Cancel stale reads and let message jumps request older rows. Test retry and concurrent live output.
- [ ] Verify the integrated flow against the real daemon. Exercise two clients and reconnects. Compare bytes, time and memory with short and long histories. Run make check, coverage and end-to-end checks. Update the architecture documentation.
- [ ] Review the combined change locally until clean. Open a PR, request Copilot review and resolve findings until clean. Wait for successful checks on the latest commit before merging.

## Review focus

Inspect output offsets at attach, wrap boundaries after resize, view position under live output, message occurrence counts across pages and isolation between windows.
