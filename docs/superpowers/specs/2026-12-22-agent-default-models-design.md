# Default models for Claude and Codex

The owner wants to choose a default model for each agent from the choices
that its installed CLI offers. Today, the Model arguments field controls how
Sessionhub passes a model to the agent. It leaves the choice of model to
the agent unless a session requests one.

## Settings

Under Settings → Agents → Providers, expand Claude or Codex. The Default
model dropdown shows the names from that agent. Select a model to save
its alias or ID for that agent. Choose “Use agent default” to clear the
setting. A search for “default model” finds Providers.

Choose “Custom model…” to enter an alias or ID that the list omits.
If the lookup fails, show a short explanation and a retry action. Keep
the saved choice visible even if it is missing from the list. A failed
lookup or a change to the list must never change the saved value.

## Model lists

Ask the installed CLI for its list when the owner expands that agent.
Give each lookup a time limit and close the process after the lookup.
Send no chat prompt. Run only the known lookup commands, outside any
project folder. Never run a custom start command to populate a dropdown.

- For Codex, request the visible models from the app server with
  `model/list`. Read all pages and use each model’s display name and
  launch value.
- For Claude Code, read the models from the initialization response in
  safe mode. Show the CLI’s default entry only once as “Use agent default”.
  Save aliases as aliases so they follow the CLI’s choice of version.

The list reflects the CLI at lookup time. The agent determines which
models the account can use when a session starts.

## New and resumed sessions

When a new session requests a model, use that model. Otherwise, use the
default of the selected agent. This rule also applies to child sessions.
If neither supplies a model, pass no model argument.

Save the chosen model with the session. Reopening a session keeps its
original choice, even if the owner changed or cleared the default.
Sessions that started without a model continue to omit the argument.

## Approaches

Use an optional `defaultModel` field in the existing agent configuration.
A dropdown lets the owner choose without memorizing IDs. A fixed list
can go stale when the CLI changes. The custom entry keeps the setting
usable with older CLI versions. Sessionhub applies the same name
restrictions as for a model chosen for one session.

Putting the name in the start command can duplicate a model argument when
a session requests a different model. Keep the command and Model arguments
unchanged. Pass the chosen value as one argument through the existing
launch code. Existing configurations need no changes.
