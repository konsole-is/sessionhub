# Spawn sibling sessions

> Changed on 2026-12-29: the tool is now `spawn_independent_session` and has no
> `placement`. It only starts independent top-level sessions, which report only
> to the owner. A child that finds more work for its parent's task tells the
> parent, which decides if it starts another child. An installed skill keeps the
> old tool name until the owner chooses **Repair** for the integration under
> **Settings** > **Agents** > **Integrations**. Repair it first, then restart the
> agents that run. The text below describes the first version.

An agent can discover work outside its current task. The session that needs
the result should be able to track that work. An independent topic should
have its own top-level session, even when it concerns the same repository.

## Guidance in the Sessionhub skill

Teach this rule in the shared skill installed for Claude and Codex. Repeat it
in the MCP tool descriptions for agents that do not load skills.

> When starting another session, choose where it belongs by asking which
> task needs the result.
>
> - If your task needs it, start a child with `spawn_session`.
> - If it belongs to another part of your parent's task, start a sibling
>   with `spawn_sibling_session` and `placement: "parent"`.
> - If it is independent of both tasks, start a top-level session with
>   `spawn_sibling_session` and `placement: "root"`.
>
> Check `read_status` for your parent. Give the new session a short title
> and a self-contained prompt with the goal and the context it needs.

## What the daemon does

The new tool requires an explicit placement. The daemon never infers it
from the topic, folder or event that prompted the work.

- `parent` starts a child of the caller's live parent. It joins that parent's
  project, if any. The parent sees both sessions and can message each one.
  If there is no live parent, explain why the launch failed and suggest
  `root` for independent work. Never silently change the destination.
- `root` starts a top-level session with no parent or inherited project,
  even from a nested session. Its changes and pull requests stay outside the
  original tree. Archiving that tree leaves the new session running.

Existing child launches keep their behavior. Siblings gain no permission
to message one another.

## Approaches

A placement option on `spawn_session` would keep one tool, but an older
daemon can ignore the option and create a child. A separate tool lets that
daemon reject the call safely. Both tools can share the launch code and
accept the same folder, prompt, optional title and model.

## Launch rules

Resolve relative folders from the caller, even when the parent works
elsewhere. Keep the repository's worktree settings. For a separate branch,
pass the main checkout with session worktrees enabled. Refuse an occupied
linked worktree for the new tool so the new session cannot accidentally edit the
caller's branch. Return the new session ID and actual folder.

Apply child limits to the shared parent, including concurrent starts.
Bound agent launches at the root too, so a chain of independent starts
cannot bypass the existing safeguards. Keep launch accounting separate
from the parent links that control grouping and archiving.
