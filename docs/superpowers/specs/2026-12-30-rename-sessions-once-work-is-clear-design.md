# Rename a session once its work is clear

## Intent

The sidebar shows titles that fit the first prompt of a session, but not the work that followed. In the data of the owner, 232 of the 243 sessions that an agent named got exactly one name, at a median of one minute after the start. The instructions tell the agent to call `name_session` once. The owner approved this design on 2026-12-30.

## Goals

- A session gets a title early, as it does now.
- The agent looks at the title again when it knows what it will build or deliver.
- A missed second look is caught without an extra turn, for every agent program.

## Non-goals

- A limit on the number of names. A long session can move to a new task, and frequent renaming is not a problem today.
- Any change to a title that the owner typed.

## Behavior

The server instructions, the description of `name_session` and the sessionhub skill ask for a title early, and for a second look when the work is clear, such as after an investigation or an approved plan.

The daemon also asks once in the life of a session. The question is a line in the reply to the first `explain_changes`, or to the first `add_artifact` of a pull request: `This session is still named "X". If that no longer names the work, call name_session.`

The daemon does not ask when the owner chose the title, when the agent already replaced its own title with another one, or in a review session. The database keeps that the question was asked, so a restart does not repeat it. A session from before this change gets the question too.

## Approaches

- Change the instructions, and let the daemon ask once at the first result (chosen).
- Change only the instructions. Nothing catches an agent that does not follow them.
- Send a title with every `report_status`. Titles can then change often, and the owner loses track of sessions in the sidebar.

## Limits

A session that records no changes and no pull request gets only the instruction. A child session that its parent named counts as named by an agent, so its own first name settles the title.
