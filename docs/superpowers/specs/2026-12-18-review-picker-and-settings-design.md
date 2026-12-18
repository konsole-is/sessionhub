# A searchable review picker, and instructions for the start of a review

## Intent

The owner wants to start a review the way they start a session: type to find the repository, then type to find one of its open pull requests. They also want to paste the link of a pull request and go to the review at once. And they want to give each review their own instructions.

This changes the sections "The picker" and "Start a review" of `2026-12-17-in-app-pr-review-design.md`. The owner approved the flow from Storybook sketches (2026-12-18).

## Goals

- The picker looks and works like the launcher: one field, one list, the keyboard for everything.
- It opens at once. It reads GitHub only for the choice that the owner makes.
- A pull request link finds the local clone of its repository, and the review starts from it.
- Settings holds instructions that each new review session gets.

## Non-goals

- A choice of the agent in the picker. A review uses the default agent.
- Counts of pull requests beside the repositories. They need a read of GitHub for every repository.
- Clones made by sessionhub, and reviews of a branch without a pull request.
- Instructions per repository.

## Approaches

1. A search field in the two-column dialog. It is the smallest change, but it does not work like the launcher. Rejected.
2. A launcher-style picker that parses the link in the app. It needs no new request, but it misses a repository that was renamed on GitHub, and it cannot show the pull request before the start. It also puts knowledge of GitHub links into the app. Rejected.
3. A launcher-style picker with one daemon request per step. Chosen. The daemon reads links through the code host, so the app knows nothing about GitHub links.

## The picker

The first list holds "Requested from you" and the local repositories whose `origin` is on a code host. The same fuzzy match as in the launcher filters it, on the name and on the slug. Enter moves to the pull requests of the choice. A chip in front of the field names the choice. Backspace in an empty field, or a click on the chip, goes back.

The second list holds the open pull requests, newest change first. Each word of the filter must be in the number, the title, the author, the branch or the repository. Enter or a click starts the review. The picker stays open while the worktree is made, and shows a failure in place.

A text that starts with `http://` or `https://` counts as a link, at either step. The picker then shows the one pull request that it names. A closed or merged pull request shows its state, and it can still start.

While a list loads, the picker says so with dots that go from none to three. The dots stand still when the system asks for reduced motion.

## The requests

`reviews.candidates` goes away. No release has it. Four requests take its place:

- `reviews.repositories`: the local repositories on a code host. It reads git only. A repository with two clones shows once, at its first path.
- `reviews.openPullRequests { repo }`: the open pull requests of one main checkout.
- `reviews.requested`: the open pull requests, in any repository, that ask the owner for a review. GitHub can withhold some, such as those of an organization that needs a SAML sign-in. The answer then holds the others and the message of GitHub, and the picker shows both.
- `reviews.resolveLink { url }`: the pull request that a link names, or null when the host does not have it.

Each pull request carries `repoPath`, the local clone, or null without one. `origin` can hold the old name of a renamed repository. When no clone has the name that the host gives, the daemon asks the host for the current names of the local repositories, in one request, and compares again.

## The instructions

`reviews.startInstructions` in the configuration holds the text. It is empty by default. The daemon adds it to the end of the first prompt, under the line "The owner's instructions:". The built-in prompt cannot be changed, because the review view depends on the steps that it asks for, and it tells the agent not to change files or push.

Settings shows the text in a new Reviews tab, with a live preview of the whole prompt. A change reaches the next review that starts.

## Split

Two pull requests to `main`, because each works without the other: the picker, then the instructions.
