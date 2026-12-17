# end_turn "done": design

## Intent

An agent can say that it finished all the work that it was asked for. The owner then sees
what was delivered and what was left out, with the reason. The owner can also tell
finished sessions from sessions that stopped before the work was done. Unfinished sessions stay easy to pick up
again.

## Agreed with the owner (2026-12-17)

- `end_turn` gets a fourth `waiting_for` value, `done`. With `done` the call carries
  `delivered` (the items that were asked for, each with what was delivered and optional
  links), `left_out` (each item with why) and a short `summary`. Only `done` takes these
  fields, and the tool description says so.
- The daemon refuses `done` and gives the reason in three cases, unless `left_out` lists
  the item. The last `report_status` holds phases or steps that are not done. A worktree
  of the session holds uncommitted files. A pull request of the session is open or a draft.
- `done` counts at once, with no confirmation by the owner. Like the other values, it
  lasts until the next turn starts.
- The app shows a live session as done, with a Done card that lists what was delivered,
  what was left out, and the summary.
- An ended session whose last turn ended with `done` goes to a new folded Done group in
  the sidebar. The Clear button of the Done group moves its sessions to the Ended group,
  which keeps its own Clear (archive). An ended session without `done` stays in Ended.
  Ended rows get a Reopen button.

## My calls

- The daemon stores the done report on the session record in the database when `end_turn`
  accepts it, so it lasts after the agent exits and after a daemon restart. A later
  `end_turn` with another value, or a new turn, clears it.
- The Done group's Clear sets a mark on the report. The report and the Done card stay.
  Only the group changes.
- A live session that ended its turn with `done` stays in the `idle` state and holds the
  report. The app shows an idle session with a report as Done, with its own dot, in the
  Active group. The daemon already treats `idle` right for CI messages, review feedback,
  the restart check and recovery after a restart, so a new state adds risk for no gain.
- Each `left_out` item has an optional `refers_to`. A refusal names each blocker with the
  text to copy into `refers_to`: the title of the open phase or step, the URL of the open
  pull request, or the folder with uncommitted files.
- The daemon looks at the session folder, the worktrees of the session from the worktree
  list, and the pull requests that the session tracks. It does not cover child sessions.
- The Done card sits at the top of the Overview tab.
- The schema, the check and the storage live in shared daemon code. The Claude adapter
  only maps the `Stop` to the `done` state, as it does for the other values.

## Approaches

1. Store the report on the session record (picked). It survives restarts, and the sidebar
   reads it from the session that it already has.
2. Keep it in memory like the other `end_turn` values. A daemon restart loses it, so an
   ended session does not count as done after a restart. Rejected.
3. Store it as a status report entry. The overview already reads those, but the sidebar
   does not, and a later `report_status` replaces it. Rejected.

## Non-goals

No owner confirmation of `done`. No check of child sessions. Nothing for shared Projects.
