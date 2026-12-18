import { claudeCommand, codexCommand, type HookEventParams } from '@sessionhub/protocol';
import { expandHome } from '../config.ts';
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

/**
 * Where the agent that sent `event` takes messages. `command` is the command that started the
 * agent of `session`, and `env` the environment of the daemon. Null when the agent can hold a
 * message now, and undefined when the event does not tell.
 */
export function inboxOf(
  session: SessionRecord,
  command: string,
  event: HookEventParams,
  hook: InboxFields,
  env: NodeJS.ProcessEnv,
): AgentInbox | null | undefined {
  if (event.agent === 'codex') {
    const { program } = codexCommand(command);
    if (!program || !hook.session_id || !event.searchPath) return undefined;
    const home = event.configDir ?? session.configDir;
    return new CodexInbox({
      program: expandHome(program, env.HOME),
      threadId: hook.session_id,
      cwd: session.cwd,
      env: {
        ...childEnv(env),
        PATH: event.searchPath,
        ...(home ? { CODEX_HOME: home } : {}),
      },
    });
  }
  // A Claude that another agent started has the session id of that agent in its environment.
  if (!claudeCommand(command).matches || !event.inbox || !hook.permission_mode) return undefined;
  const delivers = deliversIn(hook.permission_mode) && settingsAccept(event.configDir ?? undefined);
  return delivers ? new ClaudeInbox(event.inbox, event.configDir) : null;
}
