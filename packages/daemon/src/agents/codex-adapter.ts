import { z } from 'zod';
import type { HookEventParams } from '@sessionhub/protocol';
import { childEnv } from '../sessions/child-process.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import type { AgentInbox } from './agent-inbox.ts';
import { CodexInbox } from './codex-inbox.ts';

const startSchema = z.object({ session_id: z.string().regex(/^[0-9a-fA-F-]{36}$/) });

export interface CodexAdapterOptions {
  store: Store;
  env: NodeJS.ProcessEnv;
  /** The Codex program that the session runs, or null when its agent is not Codex. */
  programOf: (session: SessionRecord) => string | null;
  /** SessionService.setInbox. */
  setInbox: (sessionId: string, inbox: AgentInbox | null) => void;
}

/** Learns the id of each Codex session from its start hook, to resume it and to send it messages. */
export class CodexAdapter {
  private readonly options: CodexAdapterOptions;

  constructor(options: CodexAdapterOptions) {
    this.options = options;
  }

  /** Applies one hook event, and returns its session, or null when it ignored the event. */
  handle(event: HookEventParams, spooled = false): SessionRecord | null {
    const { store, env, programOf, setInbox } = this.options;
    if (event.event !== 'SessionStart' || !event.sessionEnv) return null;
    const payload = startSchema.safeParse(event.payload);
    const session = store.getSession(event.sessionEnv);
    const program = session && programOf(session);
    if (!payload.success || !program) return null;
    const threadId = payload.data.session_id;
    store.updateSession(session.id, {
      agentSessionId: threadId,
      ...(event.configDir ? { configDir: event.configDir } : {}),
    });
    if (!spooled)
      setInbox(
        session.id,
        new CodexInbox({
          program,
          threadId,
          cwd: session.cwd,
          env: {
            ...childEnv(env),
            ...(event.configDir ? { CODEX_HOME: event.configDir } : {}),
          },
        }),
      );
    return store.getSession(session.id);
  }
}
