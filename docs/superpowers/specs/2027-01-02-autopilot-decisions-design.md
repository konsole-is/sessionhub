# Project decisions on autopilot

A project owner can let agents settle formal decisions without waiting for the owner. Decision 008 in Sessionhub Projects defines the three modes.

## Who decides

The owner chooses a mode in Autopilot settings on the Plan tab. Manual is the default, including for existing projects. The choice applies to new proposals, corrections and revisions from project sessions while autopilot runs.

- In Manual, the owner accepts or rejects each proposal.
- In Delegated, Sessionhub starts a separate agent to review that revision. Only that reviewer can return a verdict and it must give a reason. The owner can still decide first. An agent blocked only on its own delegated proposal can release its slot and resume after the verdict.
- In Fully autonomous, the proposing agent makes the choice. Sessionhub accepts its valid proposal immediately and keeps its rationale.

A change to the setting alone never approves earlier proposals. Pausing autopilot or leaving Delegated cancels outstanding reviews. A failed, interrupted or expired review leaves the proposal with the owner. The bell alerts the owner only when the owner needs to act. The Decisions tab shows reviews in progress and records who decided.

## Approaches

A prompt alone cannot grant approval rights. A general approval tool would let one session approve unrelated work. Instead, the daemon checks the project, session and revision before applying the existing review rules. A fresh reviewer reads the proposal as data. It gets no instructions from the proposer. This costs an extra agent session. Fully autonomous skips that cost and the independent check.

Both paths preserve validation, conflict detection, the event log and notices to affected sessions. The setting does not delegate separate plan approvals, permission prompts or pull request merges.
