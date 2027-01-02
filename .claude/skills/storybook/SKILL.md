---
name: storybook
description: Use after you change how a component of the desktop app looks, or when the owner asks to see a component, a story or Storybook. Starts Storybook for this worktree and shares the stories the owner needs to review.
---

# Storybook links for the owner

The owner reviews UI changes in Storybook from Artifacts. Start Storybook in your own worktree. Share only the stories you ask the owner to review.

## Write the story

A story file sits next to its component, such as `SpeechSection.stories.tsx` beside `SpeechSection.tsx`. Each story gives the component fixed data:

- Give the answers of the daemon as the `bridge` parameter of the story, in the shape of `StoryBridgeOptions` in `apps/desktop/src/renderer/stories/storyBridge.ts`. A method without an answer rejects.
- Take sessions, artifacts and pull requests from `apps/desktop/src/renderer/stories/fixtures.ts`.
- If you change a component that has no story, add one. Add a story for each state that your change touches, such as empty, loading or an error.

`stories.test.tsx` renders every story. Run it after a change to a story.

## Give the owner the link

1. Find the id of the story. Storybook builds it from the title and the export name, in lowercase with dashes. For example, the title `Overview/Phases` and the export `InProgress` give `overview-phases--in-progress`.
2. Run `make storybook STORY=<id>` in the worktree. The command starts Storybook, or reuses the server that runs for this worktree. It prints the link on a line of its own that starts with `http://127.0.0.1:`. If the id is wrong, the command fails and lists the ids that it knows.
3. Register each link you need for review with `add_artifact`. Use kind `other`, the link as `url`, and a title such as "Storybook: Settings, Speech".
4. Call `show_artifacts` once with the review set and a short note on what to try. This puts the links in Artifacts.

Storybook reloads when a file changes, so a link stays valid while you work. You do not need to run the command again for the same story.

## Stop it

The server runs until someone stops it, and the links in the overview work only while it runs. Keep it running while the owner can still review the stories.

Run `make storybook-stop` in the worktree when one of these is true:

- The owner finished the review of the stories.
- The pull request merged or closed.
- You are about to remove the worktree.

If the owner asks for a story after that, run `make storybook STORY=<id>` again. The port can change. Register the new link if it changed and call `show_artifacts` with the current URL.
