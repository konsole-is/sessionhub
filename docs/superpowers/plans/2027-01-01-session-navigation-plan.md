# Session navigation implementation plan

**Goal:** Deliver #720 in a single desktop PR with the same right panel in the app and Storybook.

**Architecture:** Each view supplies the primary content and visible lists to NavigationLayout. SessionView supplies its session controls. Standalone stories and tests render the same layout without needing a terminal.

**Tech stack:** React, TypeScript, CSS modules, Vitest and Storybook.

**Spec:** docs/superpowers/specs/2027-01-01-session-navigation-design.md

## Conventions

Use the renderer's existing SidePanel, pane controls, review counts and labels. Keep project pages independent. Test user interactions and rendered controls. Keep the trial layouts out of shipped code.

## Tasks

- [ ] In features/session, implement NavigationLayout with navigation, optional review and reviewCount, and main children. Verify normal and review tab order, state and reset. Share panel width and focus controls with TerminalView.
- [ ] In features/reviews, move review changes and review history to this layout. Exercise pending decisions, comments, concerns and their stories and tours.
- [ ] In features/changes and features/git, place the file list and Git filters in Navigation. Cover selection, arrows, empty views, embedded views and standalone stories.
- [ ] Connect session commands, active panel and tab bar. Replace the mock layout in SessionNavigation stories with the real SessionView. Run renderer and story tests, type checks, lint and browser walkthroughs.
- [ ] Review the combined result locally until clean, request Copilot review and check the latest commit before merging.

## Review focus

Check hidden focus, lost drafts, reset at a narrow width, the active tab after a direct link, and project views that reuse GitBrowser.
