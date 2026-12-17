# Git tab: show the session of each item

## Intent

The Git tab of a session lists the pull requests and issues of that session and of every
session below it. The rows of a child session look the same as the rows of the session
itself. So the owner cannot tell which session opened which pull request. The tab must show
the session of each item, and let the owner narrow the list to one session.

## Goals

- The list is grouped by session. Each group has a heading with the state dot and the title
  of its session, as a session shows in the sidebar, and the number of its items.
  The group of the session that owns the tab comes first, with the heading "This session".
  The other groups follow in the order of their newest item.
- A Session menu under the quick filters narrows the list to one session. It has the design
  of the Author and Repository menus of the ProjectGit board in the "sessionhub UI sketch"
  canvas. The button has a small arrow. The menu has a title line and a check mark on the
  chosen entry. Each entry shows its number of items on the right.
- If the open item comes from another session, its header names that session. A click on
  the name opens that session.

## Non-goals

- No change to the daemon or the protocol. `HostItem.ownerSessionId` and
  `HostItem.sessionIds` already carry the data.
- No Author or Repository menu. Those belong to shared Projects.

## Anti-goal

A session without child sessions must look as it does today: no heading, no menu, no
session in the header.

## Approaches

1. Group the list by session, with a heading for each session. Chosen by the owner, with the
   Session menu added on top.
2. Keep one list and put the session title on each row, as a dim second line. Rejected: if
   a session has many child sessions, the title is less visible.

## Design

- If the owner session of an item is in the tree of the tab, the item goes under it.
  The owner can be a session outside the tree. If the session of the tab lists the item,
  the item then goes under that session. If not, it goes under the first session of the
  tree that lists it.
- The headings, the menu and the name in the header show only while one item or more
  belongs to another session.
- The Session menu is a new shared component, `FilterMenu`, so that later menus of the same
  design can use it. A click on the button opens the menu with the focus on the chosen
  entry. Up, Down, Home and End move. Enter picks. Escape, a click outside and a focus that
  leaves close it. The button shows "Session" in the muted color, or "Session: <title>" in
  the accent color while a session is chosen.
- The counts in the menu count all items of the tab. They do not follow the quick filter.
- The quick filter and the Session menu apply together. An item that opens from a link or a
  notification resets both.
- The arrow keys move through the rows across the groups, in the order on the screen.
- A session with no title in the session list shows as "Another session".
