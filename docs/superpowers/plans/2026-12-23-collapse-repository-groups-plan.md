# Collapsible repository folders

Keep the folder grouping in [the Settings design](../specs/2026-12-21-group-repository-settings-design.md). Use React state in the desktop renderer. Keep each repository mounted when its folder closes.

## Conventions and review

Follow the repository row pattern for keyboard focus, chevrons and expanded state. Check independent groups, hidden controls, row state, single repositories and Windows paths.

## Implement the folder toggle

- [x] In `apps/desktop/src/renderer/features/settings/RepositoriesSection.test.tsx`, exercise two groups and reopen a folder with an expanded row. Run the tests and confirm that the folder button is missing.
- [x] In `RepositoriesSection.tsx`, give each folder a button and hide its rows when collapsed. Keep single repositories visible.
- [x] In `Settings.module.css`, share the repository disclosure styles and keep the folder heading distinct.
- [x] Run the settings tests with coverage, then run project checks and review the diff before opening one PR.
