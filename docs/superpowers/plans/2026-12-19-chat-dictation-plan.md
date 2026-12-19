# Private chat and dictation implementation plan

**Goal** Keep owner discussions private and visible until explicitly closed and let the owner dictate a draft.

**Architecture** Persist discussion state in the daemon. Separate the private reply target from an active fix. Use the existing speech provider with a per-field destination.

**Stack** TypeScript, SQLite, React and Vitest.

## Conventions

Use the Git tab's existing waiting entries, bridge requests and shared Composer. Reuse MicButton styles. One PR closes #321.

## Tasks

- [ ] Exercise the daemon with a question, private reply, concurrent fix and owner resolution. Persist discussion state and isolate reply destinations in the thread and review services.
- [ ] Exercise the Git chat with Enter and explicit buttons. Keep open discussions expanded in Needs you and add Resolve discussion.
- [ ] Exercise dictation with two drafts, unmount and delayed transcription. Connect the speech provider to Composer and direct Git replies.
- [ ] Run focused Vitest coverage, type checks, lint and the suite. Review locally until clean before opening the PR.
