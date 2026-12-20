# Resume interrupted sessions after a daemon restart

The daemon reopens conversations after a restart. An interrupted agent still
needs the owner to type “continue”. Send that message automatically for each
hosted session that was working when the daemon stopped.

## Which sessions get a message

After the daemon reads queued hook events, keep ended sessions closed.
If a hosted session has a completion report, keep the report and leave the
agent stopped. This also restores sessions that an earlier restart left
in Starting. The owner can still reopen them.

Remember unfinished sessions in `working` and their agent conversation IDs
before recovery sets them to idle. A session waiting for CI or asking for
permission gets no continuation message.

When automatic recovery reopens the same conversation and the agent is
ready, send one message through the existing agent message queue.

> Sessionhub restarted and interrupted your turn. Check what already finished, then continue where you left off. Ask the owner if you need approval.

Use the queue’s checks for drafts, dialogs and a running agent. Cancel the
message if another turn starts first, the terminal changes or the daemon
stops. Skip sessions that fail to reopen or cannot confirm the original
conversation. Manual reopens and desktop reconnects never trigger a message.

## Approaches

Keep the pending message in memory for this automatic reopen. A second
restart before delivery can lose the message. Saving it for later would risk
restarting stale work after the owner has taken over. Sending a prompt on
every reopen would also wake idle conversations and could start a fresh agent
without the original context.
