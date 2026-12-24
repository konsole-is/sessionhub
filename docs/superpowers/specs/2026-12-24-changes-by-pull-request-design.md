# Changes tab: groups under their pull request

## Intent

A session can work on several pull requests, each in a folder of its own. The file list of the Changes tab shows the groups of all folders in one column. Each group repeats its folder, branch and pull request in one line of small text. The owner cannot see which groups belong together, or where one pull request ends.

## Goals

- The owner sees at any scroll position which pull request the files belong to.
- The title, state, branch and review progress of a pull request appear once.
- The keyboard works on the new headings as it does on the group names.

## Non-goals

- A change to the groups themselves, to the file rows or to the file view.
- A change to review sessions. They show one pull request, and the page already names it.
- A change to sessions without a pull request. Their list stays as it is.

## Approaches

The owner compared three layouts in Storybook on 2026-12-24.

1. A heading for each pull request that stays at the top while its groups scroll. Chosen: it answers "where am I" at any scroll position, and it fits the default narrow width.
2. A framed card for each pull request. The borders are clear, but the heading scrolls away in a long pull request.
3. A list of pull requests at the top, with the files of one at a time. It is calm, but the owner cannot scroll through everything.

## Design

The headings show when at least one folder of the session has a pull request. Each folder is then one section, because a folder has one branch and a branch has one pull request.

The heading of a pull request holds its title, its number as a link, its state, `branch → base branch`, and how many of its files are reviewed. The heading of a folder without a pull request says "No pull request yet" and adds the folder name, because several folders can be in this state.

Open and draft pull requests come first, by number. Folders without a pull request follow. Finished folders are last: a merged or closed pull request, or a folder whose files are all on the base branch. The Changes tab opens at the first file of this order.

A section starts folded when nothing in it waits for a review: every file is reviewed or already on the base branch. It opens when the selection moves into it. A merged section shows its files directly, without a group between.

The headings use the same component as the group names, so a click, Enter, Space, the arrows and Shift with an arrow act the same on both.

The daemon sends the title of the pull request with each folder. An older daemon does not send it, and the heading then says "Pull request" with the number.
