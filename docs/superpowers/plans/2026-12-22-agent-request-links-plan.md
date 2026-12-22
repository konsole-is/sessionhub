# Linked agent requests and panel navigation implementation plan

**Goal** Make the current request reachable from Terminal by mouse or keyboard. See [the design](../specs/2026-12-22-agent-request-links-design.md) and [#402](https://github.com/konsole-is/sessionhub/issues/402).

**Architecture** Use the desktop renderer's existing session, Git and artifact state. Reuse Git targets and session actions. Keep the panel choice per session. Use React, TypeScript, CSS modules, Vitest and Storybook.

**Review focus** Confirm session ownership, stale targets, focus safety and shortcut conflicts. Ship together because the keyboard destination is the new request in the same column.

## 1. Select the current panel and cycle

- [x] Exercise the first press, repeat presses, cancellation, release, minimize and focus through desktop tests. Run pnpm exec vitest run App.test.tsx and check that the new cases fail.
- [x] Register Ctrl+P in the shortcut map and settings. Wire the switch through App and TerminalView into SideColumn. Reuse the session switcher behavior. Focus the request or current item. Cover arrow navigation and shell input.
- [x] Rerun the affected tests. Verify Ctrl+Tab and the existing next-section shortcut still work.

## 2. Link requests to their subjects

- [x] Test that Overview shows the session's waiting question, quick answers and requested artifacts. Cover the missing conversation in Conversation.test.tsx and check that the regression fails.
- [x] Share the request UI with Activity. Pass the waiting entry through App into GitView. Group the fallback question with its label in SessionChat.
- [x] Run pnpm exec vitest run Overview.test.tsx Conversation.test.tsx and check the Git target and layout.

## 3. Open Activity once and verify the flow

- [x] Test manual choices, hidden requests, filters and active shells in the terminal view. Confirm the new cases fail.
- [x] Record which request the column has handled. Render the card under Activity filters and mark hidden requests. Use the real components in the Agent Requests stories.
- [x] Check the stories in Chrome. Run the desktop tests, type check and lint. Review the full change locally before publishing.
