# Child sessions report less to their parent

## Intent

The owner works inside a child session and answers its questions there. Today a child also reports its progress and its questions to the parent, and each message gives the parent agent a turn to handle. The Git tab of the parent also shows a dot for feedback that already waits in the child. The owner approved this design on 2026-12-28.

## Goals

- A child asks the owner its questions in its own session.
- The parent hears from a child only when that changes what the parent does.
- A parent can see how far a child is without a message.
- Feedback on the work of a child signals once.

## Anti-goals

- Feedback goes unnoticed because the session that owns it no longer runs.
- A parent waits for a result that its child never reports.

## Behavior

A child asks the owner with `end_turn` and `waiting_for: "answer"`. It does not send the question to its parent.

A child sends a message to its parent in three cases: the work that the parent gave it is finished, a result changes what the parent must do, or the parent asked for something. An opened pull request, a CI result, a review round or a question for the owner is not a reason. A parent does not ask its children for progress reports, and it does not answer a report that needs no reply.

`read_status` gives, for each child, the phase that it works on as `current_phase`, and the step of that phase as `current_step`. A phase in progress comes before a phase that waits for the owner. A child without either has none of the two fields.

The Git tab of a session still lists the pull requests and issues of its children. The dot on the tab counts what waits on the items of the session itself. It counts the items of a child only when that child ended. Popups, the bell and "Needs you" do not change, because they already go only to the session that owns the item.

## Approaches

- Change the instructions, and let the parent read the progress (chosen). The agent knows best if a result changes the work of its parent.
- Limit or hold back messages in the daemon. The daemon cannot tell a finished piece of work from a progress report, so it can hold back the message that the parent waits for.
- Leave the items of children out of the Git tab of the parent. This removes the overview of the whole work, and the list itself does not signal.

## Limits

The daemon stops tracking the pull requests and issues of a session that the owner archives, so they leave the Git tab of the parent and its dot. This was so before this change. A session that takes over the work registers the item with `add_artifact`.

The instructions guide the agents, and nothing enforces them. A session that runs already keeps the instructions that it started with.
