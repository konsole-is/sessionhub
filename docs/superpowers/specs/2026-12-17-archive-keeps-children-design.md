# Archive: keep the sessions that still run

## Intent

A session can start other sessions. Today an archive of a session stops and archives every session below it, also one that still does useful work. The owner wants to archive a parent and keep its running sessions. So the archive dialog asks, and a kept session moves to the top level of the sidebar.

## Goals

- When a session below the archived one still runs, the archive dialog asks what to do with the running sessions: keep them, or stop and archive them too.
- "Keep them" is the default, because sessionhub cannot undo an archive, and the owner can still archive a kept session later.
- A kept session stays as it is, with the sessions below it. In the sidebar it is a top-level row, with its own running sessions under it.
- The activity log of each kept session that lost its parent gets the line `The parent session "<title>" was archived`.

## Non-goals

- A way to bring an archived session back.
- A change to "Clear ended", which archives only ended sessions and leaves the sessions that they started alone.
- A choice for ended sessions. An ended session below the archived one is archived with it, as today, with either answer.

## Constraints

- "Below" counts every level. An ended child can have a child of its own that still runs, and the dialog asks for that one too.
- If the state of a session is not `ended` and not `archived`, the session runs. The app calls this "live" (`isLive`).
- If the parent of a starting session is archived or being archived, the daemon refuses the start. A kept session is neither, so it can still start sessions.
- A kept session can work in the worktree that sessionhub created for an archived session. The worktree then stays. The existing check does this, because it looks at every session that is not archived.

## Approaches

1. Archive the session and the ended sessions below it, and leave the running ones with their `parent_id`. This is the chosen approach. The sidebar and `read_status` already treat a session with an archived parent as a session without a parent, because "Clear ended" produces the same state.
2. Clear the `parent_id` of each kept session. Rejected: it loses the record of who started the session and changes nothing that the owner sees.
3. Always keep the running sessions, without a question. Rejected: the owner asked for the choice, and an orchestrator with many workers is often archived as a whole.

## Design

`sessions.archive` takes a required parameter `running: 'keep' | 'archive'`. With `'archive'` it does what it does today. With `'keep'` the daemon archives the session and each ended session below it, and it does not stop or change a session that runs. It writes the activity line for each session that runs and whose parent is in the archived set.

If at least one session below the selected one runs, the dialog shows the choice. It then says how many run, and offers two radio buttons:

```
Archive "Retry failed restores"?

2 sessions that this session started still run.
(•) Keep them running. They move to the top level of the sidebar.
( ) Stop and archive them too.

An archived session leaves the sidebar, and sessionhub cannot undo this.

                                        [Cancel]  [Archive]
```

Without a running session below, the dialog is the one of today, and the app sends `running: 'archive'`.

## Left to the builder

- The names of the new props and of the helper that counts the running sessions below a session.
- The wording of the dialog for a selected session that itself still runs.
