import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import type { HookEventParams } from '@sessionhub/protocol';
import { readRegularFile } from '../fs/regular-file.ts';
import type { Notifier } from '../notifier.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { findArtifactLinks, flattenToText } from './artifact-links.ts';
import { transcriptEntries } from './transcript.ts';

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

/** The thread id in a prompt that sessionhub typed for a comment. */
function commentIdOf(prompt: string): number | null {
  const id = prompt.match(/^\[sessionhub comment (\d+) /)?.[1];
  return id === undefined ? null : Number(id);
}

/** The form of a Claude session id. sessionhub puts it into a `--resume` command line. */
const AGENT_SESSION_ID = /^\w[\w-]*$/;

/**
 * True for a call that opened a pull request: `gh pr create`, `gh api` with a POST to
 * `repos/<owner>/<repo>/pulls`, or an MCP tool named `create_pull_request`.
 */
function createdPullRequest(payload: Payload): boolean {
  if (/^mcp__.+__create_pull_request$/.test(payload.tool_name ?? '')) return true;
  const command = (payload.tool_input as { command?: unknown } | undefined)?.command;
  if (payload.tool_name !== 'Bash' || typeof command !== 'string') return false;
  if (/\bgh\s+pr\s+create\b/.test(command)) return true;
  // gh api sends a POST when the command gives fields, unless it names another method.
  const posts =
    /(?:-X|--method)[\s=]*['"]?POST\b/i.test(command) ||
    (/\s(?:-f|-F|--field|--raw-field|--input)\b/.test(command) &&
      !/(?:-X|--method)[\s=]*['"]?(?!POST)\w/i.test(command));
  return (
    /\bgh\s+api\b/.test(command) &&
    /\brepos\/[\w.-]+\/[\w.-]+\/pulls(?=['"\s]|$)/.test(command) &&
    posts
  );
}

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
  /** The comment that the current turn of each session answers, by session id. */
  private readonly turnComments = new Map<string, number>();

  constructor(options: ClaudeAdapterOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.savedCopiesDir = options.savedCopiesDir;
    this.onTurnEnd = options.onTurnEnd;
  }

  /** Applies one hook event. Ignores an event whose payload does not have the expected types. */
  handle(event: HookEventParams): void {
    const parsed = payloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const payload = parsed.data;
    if (payload.session_id !== undefined && !AGENT_SESSION_ID.test(payload.session_id))
      delete payload.session_id;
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
      case 'UserPromptSubmit': {
        this.setState(session, 'working');
        const commentId = payload.prompt ? commentIdOf(payload.prompt) : null;
        if (commentId === null) this.turnComments.delete(session.id);
        else this.turnComments.set(session.id, commentId);
        if (payload.prompt && commentId === null) {
          this.store.addActivity(
            session.id,
            `You asked: ${truncate(payload.prompt, 160)}`,
            'info',
            event.at,
          );
        }
        break;
      }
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
      case 'Stop': {
        this.setState(session, 'idle');
        const current = this.store.getSession(session.id)!;
        const commentId = this.turnComments.get(session.id) ?? null;
        this.turnComments.delete(session.id);
        if (commentId !== null && collectTranscriptReplies(this.store, current, commentId) > 0)
          this.notifier.changed('changes', session.id);
        this.onTurnEnd?.(current);
        break;
      }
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

  /**
   * Links issues and Claude artifacts named in a tool's input or output. A pull request
   * link counts only in the output of a call that opened a pull request, so sessionhub
   * tracks only the pull requests that the session opened; the agent adds others with
   * add_artifact.
   */
  private collectArtifacts(session: SessionRecord, payload: Payload): void {
    const output = flattenToText(payload.tool_response);
    const opened = createdPullRequest(payload);
    for (const link of findArtifactLinks(output + '\n' + flattenToText(payload.tool_input))) {
      if (link.kind === 'pr' && !(opened && output.includes(link.url))) continue;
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
      const start = readRegularFile(path, MAX_SAVED_COPY_BYTES, { followSymlinks: true });
      if (!start) return;
      if (!start.truncated) {
        try {
          mkdirSync(this.savedCopiesDir, { recursive: true });
          // One copy per source file: two files with one name do not overwrite each other.
          const source = createHash('sha256').update(path).digest('hex').slice(0, 12);
          savedPath = join(this.savedCopiesDir, `${session.id}-${source}-${basename(path)}`);
          writeFileSync(savedPath, start.bytes);
          savedCopy = true;
        } catch {
          return;
        }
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
 * Adds the agent's answer from the transcript to the comment thread that the last turn
 * answered, for agents that answered in the terminal instead of with reply_to_comment.
 * `commentId` names that thread when the caller saw the prompt of the turn; otherwise the
 * last prompt in the transcript must start with the thread's reference. At most one
 * thread gets an answer per call.
 */
export function collectTranscriptReplies(
  store: Store,
  session: SessionRecord,
  commentId: number | null = null,
): number {
  if (!session.transcriptPath) return 0;
  const waiting = store.threadsAwaitingAgent(session.id);
  if (waiting.length === 0) return 0;
  const entries = transcriptEntries(session.transcriptPath);
  const prompt = entries.findLastIndex((entry) => entry.role === 'user');
  const id = commentId ?? (prompt === -1 ? null : commentIdOf(entries[prompt]!.text));
  const thread = waiting.find((candidate) => candidate.id === id);
  if (!thread) return 0;
  const asked = thread.messages.at(-1)!.at;
  const answer = entries
    .slice(commentId === null ? prompt + 1 : 0)
    .filter((entry) => entry.role === 'assistant' && entry.at > asked)
    .at(-1);
  if (!answer) return 0;
  store.addMessage({
    threadId: thread.id,
    author: 'agent',
    authorName: 'Claude',
    body: answer.text,
    at: answer.at,
    fromTranscript: true,
  });
  return 1;
}
