# Changes tab: line totals inside the pull request sections

## Intent

A long session with child sessions can have more than ten pull requests. The Changes tab then shows a strip with one tile for each of them, which takes three rows above the files. The strip repeats the list of pull requests under it. The owner does not find the line totals important enough for that space, and the list itself is long.

## Goals

- The top of the Changes tab holds no list of pull requests.
- The line totals of a pull request are there when the owner opens it.
- The list starts short: the owner folds nothing by hand to get an overview.

## Non-goals

- A change to how lines are counted or sorted into kinds.
- A change to the page of a review session. It has one pull request, so its strip has one entry and stays.
- A fold state that survives a restart of the app.

## Approaches

1. Show the totals inside each section, only while it is open. Chosen: a closed section stays quiet, and the numbers are one click away.
2. Show the totals on each heading, also when it is folded. The owner can compare sizes, but each heading gets more text that the owner does not need.
3. Keep the strip and limit it to one row that scrolls. It takes less space, but it still repeats the list.

## Design

An open section starts with one line: the added and deleted lines, and a bar for the mix of production code, tests and other files. Pointing at the line, or focusing it with the keyboard, opens the table with the split. A click goes to the next file to review in that section. Without any pull request in the session, the line stands above the groups of each folder.

Only the section that holds the file on screen starts open. It starts folded when each of its files is reviewed, as before. A section opens when the owner opens a file in it, and it stays open when the owner goes on to another section.

Two or more merged and closed pull requests share one heading at the end of the list, such as "5 merged, 1 closed", with the review progress of all their files. It starts folded. It opens when a file in it is opened from elsewhere, and it stays open when the pull request of the file on screen merges. A single merged pull request, and a list with only merged and closed ones, have no shared heading, because it would only add a click.
