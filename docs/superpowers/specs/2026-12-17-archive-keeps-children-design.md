# Archive: keep the sessions that still run

## Intent

A session can start other sessions. Today an archive of a session stops and archives every session below it, also one that still does useful work. The owner wants to archive a parent and keep its running sessions. So the archive dialog asks, and a kept session stays in the sidebar without the archived session.

## Goals

- When a session below the archived one still runs, the archive dialog asks what to do with the running sessions: keep them, or stop and archive them too.
- "Keep them" is the default, because sessionhub cannot undo an archive, and the owner can still archive a kept session later.
- A kept session stays as it is, with the sessions below it. If a session above the archived one still runs, the kept session stays under that session in the sidebar. If none does, the kept session is a top-level row, with its own running sessions under it.
- The activity log of each kept session that lost its parent gets the line `The parent session "<title>" was archived`.

## Non-goals

- A way to bring an archived session back.
- A change to "Clear ended", which archives only ended sessions and leaves the sessions that they started alone.
- A choice for ended sessions. An ended session below the archived one is archived with it, as today, with either answer.

## Constraints

- "Below" counts every level. An ended child can have a child of its own that still runs, and the dialog asks for that one too.
- A daemon from before this change ignores `running`, and stops and archives every session below. The daemon keeps running when the app is updated, so the app can talk to such a daemon. The app must not offer a choice that the daemon does not keep.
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
(•) Keep them running. They stay in the sidebar without this session.
( ) Stop and archive them too.

An archived session leaves the sidebar, and sessionhub cannot undo this.

                                        [Cancel]  [Archive]
```

Without a running session below, the dialog is the one of today, and the app sends `running: 'archive'`.

The answer of the daemon to `hello` has a list `features`, and this daemon names `archive-keeps-running` in it. A daemon from before this change sends no list. If the connected daemon does not name the feature, the dialog shows no choice. It then says that the archive stops and archives the running sessions too, and the app sends `running: 'archive'`.

If `sessions.archive` comes without `running`, the daemon does what it does for `'archive'`, because a client from before this change expects that.

A stop or a reopen of a session below can be in the queue of that session before the archive. With `'keep'`, the daemon decides in the turn of each session below whether the session is ended, and marks it as being archived only then. So a session that an earlier stop ended is archived. An earlier reopen starts its agent, and the archive then leaves that session.

The dialog asks the main process for the features again after each new connection, because the new connection can be to another daemon.

## Left to the builder

- The names of the new props and of the helper that counts the running sessions below a session.
- The wording of the dialog for a selected session that itself still runs.
