import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { basename, join, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import type { HookEventParams } from '@sessionhub/protocol';
import type { Notifier } from '../notifier.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { findArtifactLinks, flattenToText } from './artifact-links.ts';
import { assistantMessages } from './transcript.ts';

const payloadSchema = z
  .object({
    session_id: z.string().optional(),
    transcript_path: z.string().optional(),
    cwd: z.string().optional(),
    hook_event_name: z.string().optional(),
    prompt: z.string().optional(),
    message: z.string().optional(),
    notification_type: z.string().optional(),
    tool_name: z.string().optional(),
    tool_input: z.unknown().optional(),
    tool_response: z.unknown().optional(),
    source: z.string().optional(),
  })
  .passthrough();

type Payload = z.infer<typeof payloadSchema>;

export interface ClaudeAdapterOptions {
  store: Store;
  notifier: Notifier;
  savedCopiesDir: string;
  /** Called after a turn ends, to look for comment replies in the transcript. */
  onTurnEnd?: (session: SessionRecord) => void;
}

const MAX_SAVED_COPY_BYTES = 512_000;

function truncate(text: string, length: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

function describeTool(name: string | undefined, input: unknown): string {
  const fields = (input ?? {}) as Record<string, unknown>;
  const detail = fields.command ?? fields.file_path ?? fields.url ?? fields.pattern ?? '';
  return truncate(`${name ?? 'a tool'}${detail ? `: ${String(detail)}` : ''}`, 140);
}

function isTemporary(path: string): boolean {
  return [tmpdir(), '/tmp', '/var/tmp'].some((dir) => path.startsWith(dir + '/'));
}

/**
 * Turns Claude Code hook events into session state, activity and artifacts. It also
 * registers sessions that started outside sessionhub.
 */
export class ClaudeAdapter {
  private readonly store: Store;
  private readonly notifier: Notifier;
  private readonly savedCopiesDir: string;
  private readonly onTurnEnd: ((session: SessionRecord) => void) | undefined;

  constructor(options: ClaudeAdapterOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.savedCopiesDir = options.savedCopiesDir;
    this.onTurnEnd = options.onTurnEnd;
  }

  handle(event: HookEventParams): void {
    const payload = payloadSchema.parse(event.payload);
    const session = this.resolveSession(event, payload);
    if (!session) return;
    const patch: Partial<SessionRecord> = { hooksSeen: true };
    if (payload.session_id) patch.agentSessionId = payload.session_id;
    if (payload.transcript_path) patch.transcriptPath = payload.transcript_path;
    if (event.configDir) patch.configDir = event.configDir;
    if (event.ancestors.length)
      patch.ancestors = [...new Set([...session.ancestors, ...event.ancestors])];
    this.store.updateSession(session.id, patch);

    switch (event.event) {
      case 'SessionStart':
        if (session.state === 'starting' || session.state === 'ended')
          this.setState(session, 'idle');
        break;
      case 'UserPromptSubmit':
        this.setState(session, 'working');
        if (payload.prompt && !payload.prompt.startsWith('[sessionhub comment')) {
          this.store.addActivity(
            session.id,
            `You asked: ${truncate(payload.prompt, 160)}`,
            'info',
            event.at,
          );
        }
        break;
      case 'PreToolUse':
        this.setState(session, 'working');
        break;
      case 'PostToolUse':
        this.collectArtifacts(session, payload);
        break;
      case 'PermissionRequest':
        this.needsYou(
          session,
          `Wants to run ${describeTool(payload.tool_name, payload.tool_input)}`,
          event.at,
        );
        break;
      case 'Notification':
        if (
          payload.notification_type === 'permission_prompt' ||
          /permission/i.test(payload.message ?? '')
        ) {
          this.needsYou(session, truncate(payload.message ?? 'Asks for permission', 160), event.at);
        } else if (payload.notification_type === 'idle_prompt') {
          this.setState(session, 'idle');
        }
        break;
      case 'Stop':
        this.setState(session, 'idle');
        this.onTurnEnd?.(this.store.getSession(session.id)!);
        break;
      case 'SessionEnd':
        this.store.updateSession(session.id, {
          state: 'ended',
          endedAt: event.at,
          attention: null,
        });
        this.store.addActivity(session.id, 'Ended', 'done', event.at);
        break;
    }
    this.notifier.changed('sessions');
    this.notifier.changed('overview', session.id);
  }

  private resolveSession(event: HookEventParams, payload: Payload): SessionRecord | null {
    if (event.sessionEnv) {
      const hosted = this.store.getSession(event.sessionEnv);
      if (hosted) return hosted;
    }
    if (!payload.session_id) return null;
    const known = this.store.findSessionByAgentId('claude', payload.session_id);
    if (known) return known;
    const cwd = payload.cwd ?? process.cwd();
    const now = event.at;
    const record: SessionRecord = {
      id: randomUUID(),
      title: basename(cwd),
      cwd,
      agent: 'claude',
      state: 'idle',
      outside: true,
      parentId: null,
      agentSessionId: payload.session_id,
      configDir: event.configDir,
      transcriptPath: payload.transcript_path ?? null,
      attention: null,
      needsReopen: false,
      hooksSeen: true,
      workspaces: [],
      ancestors: event.ancestors,
      createdAt: now,
      updatedAt: now,
      endedAt: null,
    };
    this.store.insertSession(record);
    this.store.addActivity(
      record.id,
      `Found a Claude session in ${cwd} outside sessionhub`,
      'info',
      now,
    );
    return record;
  }

  private setState(session: SessionRecord, state: SessionRecord['state']): void {
    if (session.state === 'archived') return;
    this.store.updateSession(session.id, { state, attention: null, endedAt: null });
  }

  private needsYou(session: SessionRecord, attention: string, at: number): void {
    this.store.updateSession(session.id, { state: 'needs_you', attention });
    this.store.addActivity(session.id, attention, 'attention', at);
  }

  private collectArtifacts(session: SessionRecord, payload: Payload): void {
    const text = flattenToText(payload.tool_response) + '\n' + flattenToText(payload.tool_input);
    for (const link of findArtifactLinks(text)) {
      const { created } = this.store.addArtifact(session.id, {
        kind: link.kind,
        title: link.title,
        url: link.url,
      });
      if (created) {
        const label =
          link.kind === 'pr' ? 'pull request' : link.kind === 'issue' ? 'issue' : 'Claude artifact';
        this.store.addActivity(session.id, `Linked ${label} ${link.title}`);
      }
    }
    if (payload.tool_name === 'Write') this.collectWrittenFile(session, payload.tool_input);
  }

  /** A Markdown file in a temporary folder or under docs/ is a document worth keeping in view. */
  private collectWrittenFile(session: SessionRecord, input: unknown): void {
    const path = (input as { file_path?: unknown } | undefined)?.file_path;
    if (typeof path !== 'string' || !path.endsWith('.md')) return;
    const inRepo =
      !relative(session.cwd, path).startsWith('..') && !isAbsolute(relative(session.cwd, path));
    const temporary = isTemporary(path);
    if (!temporary && !(inRepo && /(^|\/)docs\//.test(relative(session.cwd, path)))) return;
    let savedPath = path;
    let savedCopy = false;
    if (temporary) {
      try {
        if (statSync(path).size <= MAX_SAVED_COPY_BYTES) {
          mkdirSync(this.savedCopiesDir, { recursive: true });
          savedPath = join(this.savedCopiesDir, `${session.id}-${basename(path)}`);
          copyFileSync(path, savedPath);
          savedCopy = true;
        }
      } catch {
        return;
      }
    }
    this.store.addArtifact(session.id, {
      kind: 'file',
      title: basename(path),
      path: savedPath,
      savedCopy,
    });
  }
}

/**
 * Adds the agent's answer from the transcript to each comment thread that waits for
 * it, for agents that answered in the terminal instead of with reply_to_comment.
 */
export function collectTranscriptReplies(store: Store, session: SessionRecord): number {
  if (!session.transcriptPath) return 0;
  const waiting = store.threadsAwaitingAgent(session.id);
  if (waiting.length === 0) return 0;
  const messages = assistantMessages(session.transcriptPath);
  let added = 0;
  for (const thread of waiting) {
    const asked = thread.messages.at(-1)!.at;
    const answer = messages.filter((message) => message.at > asked).at(-1);
    if (!answer) continue;
    store.addMessage({
      threadId: thread.id,
      author: 'agent',
      authorName: 'Claude',
      body: answer.text,
      at: answer.at,
      fromTranscript: true,
    });
    added++;
  }
  return added;
}
