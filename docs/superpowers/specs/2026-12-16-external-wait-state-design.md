# Waiting: the agent watches something outside the session

> Changed on 2026-12-28: a wait has no time limit anymore. It lasts until the next turn starts, and the attention kind `overdue` is gone. An approval of the pull request now wakes a waiting agent. A slow review is normal, and the limit asked for the owner when there was nothing to do.

## Intent

An agent often ends its turn while it watches something that runs outside the session, such as a CI run, a background build or a scheduled wakeup. It wakes up by itself when that work finishes. Today the session then shows "Idle", which tells the owner that the work is done. The owner wants a separate state that says the agent waits on something outside, and what.

A watcher can die without notice, for example after a crash or a `/clear`. Then "Waiting" would show forever. So a wait lasts one hour, and the agent must set it again to keep it.

## Goals

- `end_turn` takes a third value, `waiting_for: "external"`, with `waiting_on`: a short line about the work, such as "CI on #120".
- When the turn ends, the session goes to a new state, `waiting`. The sidebar and the panel show "Waiting: CI on #120". The overview shows the line and how long the session has waited.
- A wait lasts one hour from the end of the turn that set it. The agent keeps it by ending a later turn with `"external"` again, within the hour.
- When the hour runs out, the session goes to `needs_you` with the text "Waited an hour on CI on #120 without news" and the attention kind `overdue`.
- Any new turn of the agent sets the session to working, as today.

## Non-goals

- Checking that the watcher still runs, such as a look at its processes.
- A timeout that the agent or the owner can change.
- A desktop notification when a wait runs out.

## Constraints

- The restart check counts a `waiting` session as busy, because a restart kills the watcher. It counts an `overdue` session as between turns.
- After a daemon restart, a waiting session goes idle like every other live session.
- Review auto-fix sends feedback only to idle or working sessions, and to `needs_you` sessions with kind `review`. So it leaves `waiting` and `overdue` sessions alone without a change.
- The `waiting_on` line is at most 160 characters, as for `question`. It is required with `"external"` and refused with the other values. `question` stays required with `"answer"` only.

## Approaches

1. A new session state, `waiting`, with the line in `attention`. This is the chosen approach: it is a different signal from "Idle" and from "Needs you".
2. Keep the session idle and only show the line. Rejected: "Idle" is the wrong signal, and the owner asked for a state.

## Design

`TurnEnd` gets `waitingFor: 'answer' | 'nothing' | 'external'` and a `waitingOn` line. At `Stop`, the Claude adapter sets `state: 'waiting'`, `attention` to the line, and a new session field `waitingSince` to the time of the event. A new column, `waiting_since`, stores it. The store clears `waitingSince` whenever a patch sets another state, as it clears `attentionKind` with `attention`.

The daemon checks the waiting sessions once a minute. A session whose `waitingSince` is more than one hour ago goes to `needs_you` as described above, and the activity log gets the same text.

## Left to the builder

- The color of the `waiting` dot.
- Where the overview shows the wait.
