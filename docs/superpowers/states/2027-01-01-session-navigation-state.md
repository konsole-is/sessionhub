---
feature: session-navigation
spec: docs/superpowers/specs/2027-01-01-session-navigation-design.md
plan: docs/superpowers/plans/2027-01-01-session-navigation-plan.md
tracking_issue: 720
feature_branch: feat/session-navigation
status: review
pr: 724
---

# Session navigation

Single PR from the Session Hub worktree. The owner approved the Storybook design. Keep all six examples and the component stories current. Review locally, then request Copilot until clean. Merge only with green checks on the latest head.

## Local review

Round one reviewed 44dad099 against dfd2cf56. The fixes keep keyboard focus in the correct column, include project steps and requested file tracking in Phases, and keep the code gutter clear during tours. No findings were declined. The project Git view keeps its existing list.

Round two reviewed e3c823f3. The fixes keep the active filter or review page focused, allow large keyboard steps on the divider, and clear the highlighted concern on Back. The architecture notes describe the current layout. No findings were declined.

Round three reviewed 3c425c9a. Back restores the session panel and expanded phases. Tracked issues open in the browser in review sessions. The Submit review menu fits the main column at a window width of 960 pixels. No findings were declined.

Round four reviewed 0d050906. Back restores the scroll position in Phases. Files waits to scroll to a new selection until the list is visible. No findings were declined.

Round five reviewed 25bae457. Shift+Up from a navigation tab reaches the session tabs, and Shift+Down from Phases uses the same focus order as Terminal. The Git list waits until it is visible to show a linked item. No findings were declined.

Round six reviewed bcaca139. A pending file selection waits until both Changes and the list are visible. A phase link to a file outside the review opens the file reader. Changed files and their tests open in the review. No findings were declined.

Round seven reviewed 2fa141c3. Phase links wait for the review to load. The file list reveals a linked file on the first visit if the list overflows. Settings names the shortcut for cycling the session panel. No findings were declined.

Round eight reviewed 1970fb13. File links wait during a review refresh. The Activity filter stays in sync across panels. Every visit to a session story starts with fresh demo data. No findings were declined.

Round nine reviewed 93e138aa. Opening a requested URL from Phases marks it as opened. Back returns focus to the whole PR concern even when a line concern was active. Discarding a draft updates the story immediately and revisiting it restores the example. No findings were declined.

Round ten reviewed 000fcd22. Opening a comment or concern reveals its file when Files is visible again. Resolving a question in Changes or a concern in a sent review updates the demo list. No findings were declined.

Round eleven reviewed 8e22ea9d. Back restores the expanded row of links in Phases and the selected line concern. The review tests now set their own initial session. No findings were declined.

Round twelve reviewed 2902d316. Back restores a row even if it stayed mounted. Opening the same PR twice reveals it both times. The demo sidebar uses the same counts as Reviews. No findings were declined.

Round thirteen reviewed bff5541c. Back reveals a step link even if its phase finished. Shift+Up from a filter reaches Navigation. A linked test no longer shows a highlight on a concern in the code file. No findings were declined.

Round fourteen reviewed d65f737d. Returning from the reader keeps the step link for a plain file. Back distinguishes the overall review comment from its underlying file. No findings were declined.

Round fifteen reviewed 008802b2. Back restores the selected draft comment so Next to decide continues with the following suggestion. No findings were declined.

Round sixteen found no issues on da2ade3c.

## Copilot review

Review base: da2ade3c3b9950f6914d02c1eea962b8611086cc

Round one found that switching tabs discarded older Activity pages and reset the Phases scroll position. Both tabs now stay mounted after the first visit. Activity pauses refreshes while hidden.

Round two confirmed the first fix and found that Back skipped a concern after a Phases link reopened the same file. History now compares the open thread IDs and treats an empty selection the same as no selection.

Round three confirmed the Phases fix and asked about Files. Reselecting the current file also cleared the concern. The review now saves the selection before opening a file, and Back skips unchanged destinations.

Round four found that moving between session tabs also discarded older Activity pages and the Phases scroll position. Changes, Git and Reviews now share the same Activity and Phases panels. Each view still opens its own navigation first. Terminal and Overview keep their separate panel.
