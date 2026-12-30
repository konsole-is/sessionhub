# Project autopilot

## Intent

A person running several sessions has to notice when a step becomes ready and start the next session. The plan can tell Sessionhub when to act. The owner wants to write their usual instructions once and change them for individual projects.

## Scope

Decision 002 in Sessionhub Projects covers one person working across sessions on one machine. Autopilot extends [starting work from the plan](2026-12-30-start-work-from-the-plan-design.md). The owner can still start work manually. Sharing, automatic reviews and merging pull requests are outside this change.

The owner can turn autopilot on or pause it for a single-user project. A pause prevents automatic starts and resumes. Sessions already at work can continue.

## What starts

Each step lists its prerequisites or explicitly says it has none. Until the plan records that choice, autopilot leaves the step alone. A prerequisite clears when its step is done. Dependencies can cross phases. Phase order alone creates no dependency.

Autopilot only starts work with a known destination. If a project has several repositories, each step must name one of them. A step without a destination can use the sole repository of a project. If an assigned repository is unavailable, the step waits for a correction. Unrelated steps can still start. A session can take several steps together only when they use the same repository.

Sessionhub looks for ready work when the owner enables or resumes autopilot and when the plan, phases or session states change. It uses the recorded dependencies, groups of steps and limit on parallel work. The same plan, scheduling settings and session states give the same result. Sessionhub does not ask an agent to choose.

Sessionhub starts independent work in parallel. It only starts a new session for unassigned steps that are ready and have no start in progress. Repeated updates cannot start the same work twice.

## When a session needs to wait

An agent that discovers a missing dependency records it with a reason and pauses the affected work. Once all prerequisites are done, autopilot resumes the same session if it paused for those prerequisites alone. A question for the owner stays with the session that asked it. Independent work continues.

## Which prompt the agent gets

The owner can set a default autopilot prompt in Sessionhub Settings. Each project shows whether it uses the default or its own prompt.

- A project that uses the default follows changes in Settings.
- A project prompt replaces the default for that project. An empty prompt adds no extra instructions.
- “Use default” removes the project prompt and restores the current default.

When autopilot starts a session, Sessionhub adds the chosen prompt to its instructions for the assigned steps. Edits apply to new sessions. Existing sessions keep their original instructions when they resume. Sessionhub never interprets the prompt as a scheduling rule or permission to bypass a dependency.

Suppose projects A and B use the default. The owner gives B a custom prompt and edits the default. The next session in A gets the new default. The next session in B gets only B’s custom instructions alongside its assigned steps. After the owner selects “Use default” in B, its next session also gets the new default.

## Approaches

The owner chose deterministic scheduling. An agent could interpret the prompt on every update, but that costs an agent turn and can yield different decisions for the same plan. Keeping the dependencies in the plan lets the owner see why work waits. The owner chose a default with project overrides because a copy in every project would go stale.

## Risks and constraints

- An agent can add a step before it records the waits. Autopilot must distinguish an incomplete plan from an explicit declaration of independence, including on plans from an older version.
- A manual start can race an automatic start. Both use the same reservation for a step. An automatic start never uses the manual override for an open wait.
- A dependency can clear while a session waits for an answer. Only a session that explicitly paused for the dependency can resume automatically.
- The owner controls the prompt. Project text from other sessions stays data. The assigned steps and the instructions that protect ownership remain in the first message.

## Engineering choices

The following choices make the scheduling behavior predictable.

- The plan author confirms the full list of prerequisite IDs in one operation. An edit that changes the set invalidates the confirmation. The manual start controls keep their current behavior.
- Resume eligible sessions before starting new ones. Use plan order to break ties. Group the eligible steps in a recommendation that share the same repository. Leave the rest for a later pass. A wait between two recommended steps always takes precedence.
- Default to two active sessions per project. Count starting and working sessions, including manual sessions, toward new automatic starts. A session that waits for a decision or a dependency leaves a slot free. Manual work can continue above the limit.
- Each launch uses the configured default agent and a separate Git worktree. A failed launch releases its reservation. Show the problem and allow a deliberate retry. Do not retry on unrelated updates.
- An explicit dependency wait belongs to the current turn of the session that requested it. A new turn cancels that request. Ordinary waits for CI or a decision never qualify.

The project already records groups of steps and rejects cycles. Use the existing project event log, session launch path and provider adapters. Tests use a script in place of a real agent.
