# Repository groups implementation plan

**Goal** Group siblings in Each repository without nesting folder controls.

**Architecture** The launcher supplies an optional display label. The React section groups visible rows by path and reuses the repository editor.

**Tech stack** TypeScript, React, CSS modules, Vitest and Storybook.

**Spec** [Approved layout](../specs/2026-12-21-group-repository-settings-design.md)

## Constraints and review focus

Keep the full checkout path for saves. Cover interleaved siblings, nested folders, repeated names, older daemons and removal of the last missing sibling.

## Task 1. Show the real groups in Settings and Storybook

- [ ] In `apps/desktop/src/renderer/features/settings/RepositoriesSection.test.tsx` assert separate folder groups, singleton paths, expansion and saves. In `packages/daemon/src/launcher/launcher.test.ts` check a home-relative label with an absolute checkout path.
- [ ] Run `pnpm exec vitest run RepositoriesSection.test.tsx launcher/launcher.test.ts` and confirm missing headings and labels.
- [ ] Add optional `RepositoryRow.parentLabel` in `packages/protocol/src/model.ts` and populate it in `packages/daemon/src/launcher/launcher.ts`. Use the protocol path helpers in `RepositoriesSection.tsx`, settings cards in `Settings.module.css` and the shared icon set. Replace the sketch with an ordinary `SettingsView.stories.tsx` fixture.
- [ ] Run the targeted tests and check the preview in Chromium. Commit the change. Verify the full suite, lint, type checks and build before independent local review.
