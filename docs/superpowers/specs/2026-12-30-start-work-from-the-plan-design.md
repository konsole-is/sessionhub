# Start work from the plan of a project

## Intent

To start the next piece of a project, the owner opens a session, opens the project, finds out what comes next, and then tells an agent. The plan already shows what comes next. The owner wants to start the work there, and to trust that an agent does not start work that must wait.

## Goals

- One action on a phase starts a session on the steps that belong together.
- One action starts the next ready step of the plan, and each ready step can start alone.
- The plan shows what a step waits for and why.
- An agent records or removes one wait with one small call that needs no approval.
- The steps belong to the new session from the click on.

## Non-goals

- A wait on a pull request, or on a review or a merge. Review requests in the Projects design cover those.
- An automatic start when a wait ends.
- A change to who can take, rename or remove a step.

## Approaches

Three ways to choose the steps that go together:

1. Agents record a recommendation in the plan. Chosen: the agent that writes the plan knows why steps belong together, the answer is there before the click, and the owner sees the reason.
2. An agent chooses after the click. It is always current, but the owner waits for it and cannot look first.
3. sessionhub derives the choice from the waits and the links. It needs no agent, but a shared design section does not mean shared work.

Without a recommendation, the first ready step is selected.

Three places for a wait:

1. On the step that waits. Chosen: one change adds or removes one wait, and a removed step takes its waits with it.
2. In the design links of the step. A change there is a decision that the owner accepts, and it replaces every link of the step.
3. In a separate graph that an agent sends as a whole. Two agents then overwrite each other.

## Waits

A step can wait for other steps of the plan. Each wait names the step that comes first, the reason, and the session that recorded it. The wait ends when the other step is done. Nobody has to remove it. If the other step opens again, the wait counts again.

A step is **ready** when it is free, its state is next, and none of its waits is open.

`propose_plan_change` gets two kinds:

- `wait` with `step_id` and `on` records one wait. For a pair that exists, it replaces the reason.
- `unwait` with `step_id` and `on` removes one wait.

The reason of the call is the reason of the wait, unless the change gives its own. Both kinds land at once, also on a step that another session holds: a wait is advice, and it takes nothing from the holder. The holder gets the usual note that the project changed. A call that also holds a change which stops for the owner waits as a whole, because the changes of a call land together.

The daemon refuses a wait of a step on itself, a wait on an unknown step, and a wait that closes a circle. The refusal names the steps of the circle. The removal of a step removes its waits and the waits on it.

A move changes no wait. Plan order is for reading.

## Recommendations

A recommendation names one or more steps that one session takes together, with a reason. `propose_plan_change` gets two kinds:

- `recommend` with `step_ids` records one. It replaces each recommendation that shares a step with it.
- `unrecommend` with `step_id` removes the recommendation that holds the step.

Both land at once, as a wait does. The steps of a recommendation are in one phase, because the owner starts them there. A phase can have more than one, such as two steps now and three later. The page uses the first one, in plan order, that still has a step to start.

## Starting a session

`sessions.create` takes `stepIds` with a `projectId`. The daemon then:

1. Refuses the start when a step is gone, is not free, or already belongs to a start that runs.
2. Refuses the start with the code `step_waits` when a step has an open wait on a step outside the selection. With `ignoreWaits`, it starts anyway.
3. Reserves the steps. Until the session exists, no other session can take them, and the project shows them as starting.
4. Gives the steps to the session in the same moment in which the session joins the project.
5. Frees the steps when the start fails.

A start never touches the other steps of a phase. The phase shows progress because its steps do.

The daemon writes the first prompt. It names the steps with their ids and tells the agent to:

- take only these steps and read each one with `read_step`,
- look at what the other sessions of the project work on,
- stop and tell the owner when a step must wait for something that the plan does not record, and record that wait,
- in a start that ignores a wait: go on, and keep the work of the other session intact.

The session gets the title of its step. For more steps it gets the title of the phase. The agent can rename it.

## The project page

The Storybook mockups of 2026-12-30 are the reference, and the owner approved them.

- **Start next**, beside the Plan heading, starts the next ready step in plan order. It never picks a step that waits.
- **A phase** with a ready step shows a quiet Start control. A click opens a panel with the free steps of the phase. The recommendation is selected, else the first ready step. The panel shows the reason, the folder and the agent. The owner can change all three and then starts one session.
- **A ready step** has its own start mark, which starts it at once.
- **A step that waits** shows "After Step 2: reason" and no start mark. "Start anyway" appears when the pointer or the focus is on the step. It leaves the wait in the plan. "Remove wait" is in the actions of the step.
- **A phase in which every open step waits** shows "Waits for Project alerts". Three dots appear on hover or focus and open the panel with nothing selected.
- In the panel, the owner can select a step that waits. The panel then says "Does not wait for" with the title in amber, and the button says "Start anyway".

A start stays on the project page. When a start fails, the page says why and offers the same retry as the New session dialog.

The folder is the main checkout of the repository that the newest session of the project works in, else the first repository of the project. The agent is the default agent. A project without a repository has no folder to start in, so its plan shows no start controls.

## For agents

`read_project` and `read_step` show the waits of a step, whether each is still open, and the recommendations. The project skill tells agents to record a wait when they find one, to remove a wait that no longer holds, and to recommend steps when they write or change the plan. `plan.md` in the project directory holds the same facts.

The answer of `propose_plan_change` names the ids of the steps that it added, so that the next call can record their waits.

## Compatibility

An older app ignores the waits and the recommendations. A newer app hides the controls when the daemon does not know them. The log keeps both as plan changes, and a rebuild gives the same plan.
