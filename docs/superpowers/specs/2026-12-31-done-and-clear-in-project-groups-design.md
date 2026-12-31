# Done and Clear for the sessions of a project

## Intent

The owner wants to clean up the sessions of a project in the sidebar in the same way as the sessions outside projects. A project gets a Done group, and its Stopped group gets a Clear button. Clear archives sessions, and an archive removes the work of a session from the project page. So the archive changes first.

## Goals

- An archive keeps the history of the project: who did a finished step, and which pull requests and issues belong to the work.
- A project lists its active sessions, then Done, then Stopped.
- Done and Stopped each have a Clear button for the sessions of that project only.

## Non-goals

- A way to open or restore an archived session.
- The history of sessions that were archived before this change. The log does not say why such a session left.
- The links of a step to files and artifacts of an archived session.

## Approaches

1. Keep the history first, then add the groups. This is the chosen approach. Clear is then safe to use often.
2. Add the groups alone, with a dialog that says what the project loses. It is smaller, but each Clear removes information that the owner still needs.

For the history, the archived session leaves the project and the project remembers it. The other option was to keep it as a member. Then each rule about members (messages, alerts, the assign menu, the mirror of the files) needs an exception for archived sessions.

## Archive keeps the history

The event `session.left` gets `archived: true` when an archive caused it. The state of the project then keeps the id in `archivedSessionIds`.

- A done step keeps its session. Any other step becomes free, because no one works on it now and another session must be able to take it.
- A change to a step of an archived session needs no confirmation, and another session can take the step.
- The daemon still reads the pull requests and issues of these sessions, at the idle interval, so that a merge shows. Nobody answers their feedback, so it deletes their alerts, read marks and CI results. If another session tracks the item later, the next read counts as the first one, and old feedback does not wait.
- The page shows the title of the session as text, because an archived session cannot be opened. Its items open in the browser.

A session that the owner removes from the project leaves as before: its steps and its items go with it.

## Groups in the sidebar

```
v Session export
    Export API
  > Done 2                Clear
  > Stopped 5             Clear
```

- Done has the rules of the Done group outside the projects. It lists the sessions that reported their work as done, idle or ended, the latest first. Each has a Stop button. A done session below an active session of the same project stays there.
- Clear on Done stops these sessions and moves them to Stopped. It archives none.
- Clear on Stopped asks first, and then archives the sessions of that group.
- Both groups start folded, and each project keeps its folds.
