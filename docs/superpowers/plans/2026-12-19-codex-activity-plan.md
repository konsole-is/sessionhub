# Codex activity implementation plan

**Goal** Make the terminal sidebar jump to the selected Codex prompt for #310 in one PR.

**Approach** Use the daemon's command parser and the desktop's existing history search. The CLI probe showed a shared set of navigation keys and a distinct prompt marker.

- [ ] Exercise the launch command and captured Codex screen shapes in daemon and desktop tests. Confirm missing support.
- [ ] Configure the history keys and markers, then match the task and exclude drafts.
- [ ] Check the search against a local Codex terminal, run tests and static checks, then review the whole branch.
