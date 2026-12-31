import { claudeCommand, codexCommand, type HookEventParams } from '@sessionhub/protocol';
import { expandHome, nativeShellPath } from '../config.ts';
import { childEnv } from '../sessions/child-process.ts';
import type { SessionRecord } from '../store/store.ts';
import type { AgentInbox } from './agent-inbox.ts';
import { ClaudeInbox, deliversIn, settingsAccept } from './claude-inbox.ts';
import { CodexInbox } from './codex-inbox.ts';

/** The fields of a hook payload that tell where the agent takes messages. */
export interface InboxFields {
  session_id?: string | undefined;
  permission_mode?: string | undefined;
}

/** How the agent of a session was started. */
export interface AgentLaunch {
  command: string;
  shell?: string;
  initialPromptPending?: boolean;
  /** The system prompt of the agent has the text of `messageRule`. */
  hasMessageRule: boolean;
}

/**
 * The message queue of the Codex conversation `threadId` of `session`. Undefined when the launch
 * command does not name the Codex program.
 */
export function codexInbox(
  session: SessionRecord,
  launch: AgentLaunch,
  threadId: string,
  { searchPath, configDir }: { searchPath: string; configDir: string | null },
  env: NodeJS.ProcessEnv,
): CodexInbox | undefined {
  const { program } = codexCommand(launch.command, launch.shell);
  if (!program) return undefined;
  return new CodexInbox({
    program: nativeShellPath(expandHome(program, env.HOME)),
    threadId,
    cwd: session.cwd,
    env: {
      ...childEnv(env),
      PATH: searchPath,
      ...(configDir ? { CODEX_HOME: configDir } : {}),
    },
  });
}

/**
 * Where the agent that sent `event` takes messages. `launch` tells how the agent of
 * `session` was started, and `env` the environment of the daemon. Null when the agent can hold a
 * message now, and undefined when the event does not tell.
 */
export function inboxOf(
  session: SessionRecord,
  launch: AgentLaunch,
  event: HookEventParams,
  hook: InboxFields,
  env: NodeJS.ProcessEnv,
): AgentInbox | null | undefined {
  if (event.agent === 'codex') {
    if (!hook.session_id || !event.searchPath) return undefined;
    const configDir = event.configDir ?? session.configDir;
    return codexInbox(
      session,
      launch,
      hook.session_id,
      { searchPath: event.searchPath, configDir },
      env,
    );
  }
  // A Claude that another agent started has the session id of that agent in its environment.
  if (!claudeCommand(launch.command, launch.shell).matches || !hook.permission_mode)
    return undefined;
  const delivers = deliversIn(hook.permission_mode) && settingsAccept(event.configDir ?? undefined);
  if (!delivers || !launch.hasMessageRule) return null;
  return event.inbox && new ClaudeInbox(event.inbox, event.configDir);
}
