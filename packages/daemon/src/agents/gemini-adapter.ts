import { isAbsolute } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
import {
  isFromOwner,
  type DoneReport,
  type GeminiStatus,
  type HookEventParams,
} from '@sessionhub/protocol';
import { overviewChanged, type Notifier } from '../notifier.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { TurnReports } from './turn-reports.ts';

const launchSchema = z.object({
  sessionId: z.string(),
  launchId: z.string(),
});
const statusSchema = launchSchema.extend({
  conversationId: z.string(),
  transcriptPath: z.string().refine(isAbsolute).nullable(),
  agentState: z.string(),
  taskCount: z.number().int().nonnegative(),
  toolConfirmationPending: z.boolean(),
  searchPath: z.string(),
});

interface Launch {
  sessionId: string;
  status?: GeminiStatus;
  instructed?: boolean;
  turn?: { reminded: boolean; done?: DoneReport };
}

export function injectGeminiInstructions(text: string) {
  return text
    ? { stdout: JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }) }
    : null;
}

export class GeminiAdapter {
  private readonly launches = new Map<string, Launch>();
  private readonly store: Store;
  private readonly sessions: SessionService;
  private readonly notifier: Notifier;

  constructor(store: Store, sessions: SessionService, notifier: Notifier) {
    this.store = store;
    this.sessions = sessions;
    this.notifier = notifier;
  }

  start(terminalId: string, sessionId: string) {
    this.launches.set(terminalId, { sessionId });
  }

  forget(terminalId: string) {
    this.launches.delete(terminalId);
  }

  has(terminalId: string) {
    return this.launches.has(terminalId);
  }

  ownsSession(sessionId: string) {
    return this.has(this.sessions.agentTerminal(sessionId)?.id ?? '');
  }

  private live(terminalId: string, id: string) {
    return this.sessions.agentTerminal(id)?.id === terminalId && this.sessions.agentRunning(id);
  }

  /** A conversation switch suspends the original binding until the owner returns to it. */
  async report(params: unknown) {
    const identity = launchSchema.safeParse(params);
    if (!identity.success) return null;
    const { sessionId: id, launchId } = identity.data;
    const launch = this.launches.get(launchId);
    if (!launch || launch.sessionId !== id) return null;
    const parsed = statusSchema.safeParse(params);
    if (!parsed.success) {
      delete launch.status;
      return null;
    }
    const { sessionId: _id, launchId: _launchId, ...status } = parsed.data;
    await this.sessions.refreshAgents();
    if (!this.live(launchId, id)) return null;
    const session = this.store.getSession(id)!;
    launch.status = status;
    const { conversationId, transcriptPath, toolConfirmationPending, agentState } = status;
    if (
      !/^\w[\w-]*$/.test(conversationId) ||
      (session.agentSessionId && session.agentSessionId !== conversationId)
    )
      return null;
    const known = this.store.findSessionByAgentId('gemini', conversationId);
    if (known && known.id !== id) return null;
    const patch: Partial<SessionRecord> = {};
    if (!session.agentSessionId) patch.agentSessionId = conversationId;
    if (transcriptPath && session.transcriptPath !== transcriptPath)
      patch.transcriptPath = transcriptPath;
    if (toolConfirmationPending) {
      if (session.attentionKind !== 'permission') {
        patch.state = 'needs_you';
        patch.attentionKind = 'permission';
        patch.attention = 'Answer the permission request in Antigravity.';
        this.store.addActivity(id, patch.attention, 'attention');
      }
    } else if (session.state === 'starting' || session.attentionKind === 'permission') {
      patch.state =
        launch.turn || agentState === 'working' || agentState === 'tool_use' ? 'working' : 'idle';
      patch.attention = null;
    }
    if (Object.keys(patch).length) this.update(id, patch);
    return null;
  }

  /** Only a single live, visible client can claim a conversation. */
  find(conversationId: unknown) {
    if (typeof conversationId !== 'string' || !conversationId) return;
    let found: Launch | undefined;
    for (const [terminalId, launch] of this.launches) {
      if (
        launch.status?.conversationId !== conversationId ||
        !this.live(terminalId, launch.sessionId)
      )
        continue;
      if (found) return;
      found = launch;
    }
    if (found && this.store.getSession(found.sessionId)?.agentSessionId === conversationId)
      return found;
  }

  current(id: string) {
    const launch = this.find(this.store.getSession(id)?.agentSessionId);
    return launch?.sessionId === id ? launch : undefined;
  }

  /** A startup hook can precede the visible client's first status line. */
  async waitFor(root: unknown, conversation: unknown) {
    if (typeof root !== 'string' || !root || root !== conversation) return;
    await this.sessions.refreshAgents();
    const deadline = Date.now() + 500;
    while (
      !this.find(root) &&
      [...this.launches.values()].some((launch) => !launch.status?.conversationId) &&
      Date.now() < deadline
    )
      await pause(25);
    return this.find(root);
  }

  private update(id: string, patch: Partial<SessionRecord>) {
    this.store.updateSession(id, patch);
    this.notifier.changed('sessions');
    overviewChanged(this.notifier, this.store, id);
  }

  async handle(event: HookEventParams, turns: TurnReports, newTurn: (id: string) => void) {
    const { payload, at } = event;
    if (payload.hookEventName !== event.event) return;
    const launch = await this.waitFor(payload.rootConversationId, payload.conversationId);
    if (!launch) return;
    const id = launch.sessionId;
    const patch: Partial<SessionRecord> = { hooksSeen: true };
    const invocation = event.event === 'PreInvocation';
    const instructions = !launch.instructed && (invocation || event.event === 'SessionStart');
    if (instructions) launch.instructed = true;
    switch (event.event) {
      case 'SessionStart':
        break;
      case 'PreInvocation':
      case 'PreToolUse':
      case 'PostToolUse': {
        if (!launch.turn) {
          if (event.event === 'PostToolUse') return;
          launch.turn = { reminded: false };
          newTurn(id);
          void turns.start(id, at);
          patch.done = null;
          if (
            typeof payload.lastUserInput === 'string' &&
            payload.lastUserInput &&
            isFromOwner(payload.lastUserInput)
          )
            this.store.addOwnerMessage(
              id,
              payload.lastUserInput.replace(/\s+/g, ' ').slice(0, 160),
              at,
            );
        }
        if (!launch.status?.toolConfirmationPending) {
          patch.state = 'working';
          patch.attention = null;
        }
        const tool = payload.toolCall as { name?: unknown; args?: unknown } | undefined;
        if (event.event === 'PreToolUse' && typeof tool?.name === 'string') {
          this.store.addActivity(id, tool.name, 'info', at);
          turns.noteTool(id, tool.name, tool.args);
        }
        break;
      }
      case 'Stop': {
        const canceled =
          payload.terminationReason === 'USER_CANCELED' || payload.terminationReason === 'ERROR';
        if (!canceled && payload.fullyIdle !== true) return;
        if (canceled) {
          newTurn(id);
          turns.forget(id);
          delete launch.turn;
          patch.state = 'idle';
          patch.done = null;
          patch.attention = null;
          this.store.addActivity(
            id,
            payload.terminationReason === 'ERROR' ? 'Gemini stopped with an error' : 'Canceled',
            'info',
            at,
          );
        } else if (!launch.turn) return;
        break;
      }
      default:
        return;
    }
    this.update(id, patch);
    return { session: this.store.getSession(id)!, instructions, turn: launch.turn };
  }

  finish(id: string, turns: TurnReports, at: number) {
    const launch = this.current(id);
    if (!launch?.turn) return;
    const said = turns.turnEnd(id);
    const patch: Partial<SessionRecord> = {
      state: 'idle',
      attention: null,
      done: said?.waitingFor === 'done' ? (launch.turn.done ?? null) : null,
    };
    if (said?.waitingFor === 'answer' && said.question) {
      patch.state = 'needs_you';
      patch.attention = said.question.slice(0, 160);
      patch.attentionKind = 'question';
      patch.attentionOptions = said.options;
      this.store.addActivity(id, patch.attention, 'attention', at);
    } else if (said?.waitingFor === 'external' && said.waitingOn) {
      patch.state = 'waiting';
      patch.waitingSince = at;
      patch.attention = said.waitingOn.slice(0, 160);
      patch.attentionKind = null;
    }
    delete launch.turn;
    this.update(id, patch);
  }
}
