# Answered discussions leave "Needs you"

## Intent

The owner answered a question of a busy session in the private chat of the Git tab. The entry stayed in "Needs you" for minutes, although nothing was left for the owner to do. The owner wants the reply of the session before it starts to work, and no waiting entry for a question that they answered. They approved this design on 2026-12-28.

## Goals

- An entry waits for the owner only when it is the turn of the owner.
- The session replies first, and works after that.
- A discussion ends without a click when nothing is left to decide.

## Anti-goals

- A reply that the owner has not seen disappears from "Needs you".
- A message that the session never answers goes unnoticed.

## Behavior

Each open discussion records the session that owes the owner an answer, or none.

When the owner sends a message, Go ahead or Send to fix, the session owes the answer. The entry leaves "Needs you", its counts and the "Needs you" state of the session. It shows "Waiting for Codex", with the name of the agent. This does not depend on when the agent reads the message.

A private message tells the agent to reply before any other work, and to set `resolved: true` when the owner gave an instruction and has nothing left to decide.

The session no longer owes the answer, and the entry returns to "Needs you", when one of these happens:

- The session replies without `resolved: true`, which it does for an answer to a question.
- The session calls `ask_owner`.
- The turn of the session ends, or the session ends, without a reply. If the message starts the next turn, the session owes the answer again.

A reply with `resolved: true` closes the discussion if the session still owes the answer and no other private message waits for a reply. The same applies to the fix report after Go ahead or Send to fix, and the entry then shows under Auto-fixed. If the session answered something else in between, the discussion stays open, because the owner has a reply to read. Go ahead and Send to fix ask for no reply before the work, because they approve a fix that the owner already read. Their fix report is the reply.

An entry that the owner wrote in stays visible under the "Needs you" filter until the owner changes the filter or resolves the discussion, so that the reply is there to read.

If work that the session promised runs into a problem, the session calls `ask_owner`, which opens the discussion again.

## Approaches

- Record whose turn it is, and let the session close the discussion (chosen).
- Only tell the agent to reply first. The entry still waits after the reply, because only the owner could close a discussion.
- Hide an answered entry, but keep closing for the owner. The entry returns after each reply, also after "I will do that".

The chosen approach replaces a rule of #325, by which only the owner closes a discussion. That rule kept a request for clarification from ending a discussion. The turn that each discussion records now does that.

## Limits

Private discussions in a review session do not change. They have no "Needs you" entry.
