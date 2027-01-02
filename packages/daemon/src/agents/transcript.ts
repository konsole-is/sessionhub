import { codexTask } from './codex-events.ts';
import { matchingLinesFromEnd, readRegularFile } from '../fs/regular-file.ts';

export interface TranscriptMessage {
  at: number;
  text: string;
}

export interface TranscriptEntry extends TranscriptMessage {
  role: 'user' | 'assistant';
  /** Another process sent it to the session. */
  peer?: boolean;
}

/** Reads the end of a regular file, so that a long transcript does not load whole. */
function readTail(file: string, bytes: number): string | null {
  const tail = readRegularFile(file, bytes, { followSymlinks: true, fromEnd: true });
  if (!tail) return null;
  const text = tail.bytes.toString('utf8');
  // The first line can be cut in the middle when the read did not start at 0.
  return tail.truncated ? text.slice(text.indexOf('\n') + 1) : text;
}

/** The line that Claude Code puts before a message from another process. */
const PEER_INTRODUCTION = /^Another Claude session sent a message:\n/;

interface RawEntry {
  source?: string;
  status?: string;
  content?: string;
  created_at?: string;
  type?: string;
  isMeta?: boolean;
  origin?: { kind?: string };
  timestamp?: string;
  toolUseId?: string;
  message?: { role?: string; content?: unknown };
  payload?: {
    type?: string;
    phase?: string;
    message?: unknown;
    role?: string;
    content?: unknown;
  };
}

function textOf(content: unknown, type = 'text'): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (part): part is { type: string; text: string } =>
        part?.type === type && typeof part.text === 'string',
    )
    .map((part) => part.text)
    .join('\n');
}

/** The thread id in a prompt that sessionhub typed for a comment. */
export function commentIdOf(prompt: string): number | null {
  const id = prompt.match(/^\[sessionhub comment (-?\d+) /)?.[1];
  return id === undefined ? null : Number(id);
}

export function geminiDeliveryId(prompt: string | undefined) {
  return prompt
    ?.trimEnd()
    .split('\n')
    .at(-1)
    ?.match(/^\[Sent through sessionhub, delivery ([^.\s]+)\./)?.[1];
}

type Receipt = { deliveryId: string; at: number };

function geminiMessage(entry: RawEntry, receipt?: Receipt): TranscriptEntry | undefined {
  const { source, type, content, created_at, status } = entry;
  if (status !== 'DONE' || typeof content !== 'string') return;
  const at = typeof created_at === 'string' ? Date.parse(created_at) : NaN;
  if (type === 'USER_INPUT' && source === 'USER_EXPLICIT') {
    const text = content.match(/^<USER_REQUEST>\s*([\s\S]*)<\/USER_REQUEST>/)?.[1]?.trim();
    if (!text) return;
    if (Number.isFinite(at)) return { role: 'user', text, at };
    if (receipt && geminiDeliveryId(text) === receipt.deliveryId)
      return { role: 'user', text, at: receipt.at };
  } else if (
    type === 'PLANNER_RESPONSE' &&
    source === 'MODEL' &&
    content.trim() &&
    Number.isFinite(at)
  )
    return { role: 'assistant', text: content.trim(), at };
}

export function geminiDeliveryAnsweredBefore(
  file: string,
  receipt: Receipt,
  before: number,
  stoppedAt: readonly number[],
) {
  if (receipt.at >= before) return false;
  const stops = stoppedAt.filter((at) => at > receipt.at && at < before);
  const turns = readGeminiTurns(file, stops, Number.MAX_SAFE_INTEGER, receipt);
  for (const { prompt, answer, turnStop, nextPromptAt } of turns) {
    if (prompt.at !== receipt.at || geminiDeliveryId(prompt.text) !== receipt.deliveryId) continue;
    const end = turnStop ?? nextPromptAt;
    return answer !== undefined && answer.at >= prompt.at && answer.at <= end && end < before;
  }
  return false;
}

/** Yields prompts newest first, including the preceding turn when new rows can change its answer. */
export function* geminiTurnsFromEnd(
  file: string,
  stoppedAt: readonly number[] = [],
  maxBytes = Number.MAX_SAFE_INTEGER,
) {
  const missing = yield* readGeminiTurns(file, stoppedAt, maxBytes);
  if (missing === undefined || maxBytes === Number.MAX_SAFE_INTEGER) return;
  let index = 0;
  for (const turn of readGeminiTurns(file, stoppedAt, Number.MAX_SAFE_INTEGER)) {
    if (index++ !== missing) continue;
    yield turn;
    break;
  }
}

function* readGeminiTurns(
  file: string,
  stoppedAt: readonly number[],
  maxBytes: number,
  receipt?: Receipt,
) {
  const stops = stoppedAt.toSorted((a, b) => a - b);
  let turnStop: number | undefined;
  let prompts = 0;
  let answer: TranscriptMessage | undefined;
  let interruptedAt: number | undefined;
  let incomplete = false;
  let nextPromptAt = Infinity;
  for (const line of matchingLinesFromEnd(file, maxBytes, '{')) {
    if (
      line.length > 64_000 &&
      line.at(-1) === '}'.charCodeAt(0) &&
      line.includes('"TOOL_RESULT"') &&
      !line.includes('"USER_INPUT"') &&
      !line.includes('"PLANNER_RESPONSE"')
    )
      continue;
    let entry: RawEntry;
    try {
      entry = JSON.parse(line.toString('utf8'));
    } catch {
      incomplete = true;
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const message = geminiMessage(entry, receipt);
    if (stops.length && (message || entry.type === 'PLANNER_RESPONSE')) {
      const at = message?.at ?? Date.parse(entry.created_at ?? '');
      while (stops.length && at <= stops.at(-1)!) {
        turnStop = stops.pop();
        answer = undefined;
        interruptedAt = undefined;
      }
    }
    if (entry.type === 'USER_INPUT' && entry.source === 'USER_EXPLICIT') {
      if (message) {
        yield {
          prompt: message,
          nextPromptAt,
          turnStop,
          answer: incomplete ? undefined : answer,
          latest: prompts === 0,
          interruptedAt: answer ? undefined : interruptedAt,
        };
        nextPromptAt = message.at;
        prompts++;
      }
      incomplete = false;
      turnStop = undefined;
      answer = undefined;
      interruptedAt = undefined;
    } else if (entry.type === 'PLANNER_RESPONSE' && entry.status !== 'DONE') {
      interruptedAt ??= Date.parse(entry.created_at ?? '');
    } else if (message && interruptedAt === undefined) answer ??= message;
  }
  return prompts > 0 || answer !== undefined || interruptedAt !== undefined ? prompts : undefined;
}

function rolloutMessage(entry: RawEntry): TranscriptEntry | null {
  const { type, payload, timestamp } = entry;
  if (!payload || typeof timestamp !== 'string' || payload.phase === 'commentary') return null;
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at)) return null;
  if (type === 'event_msg') {
    const text = typeof payload.message === 'string' ? payload.message.trim() : '';
    if (!text) return null;
    if (payload.type === 'user_message') return { role: 'user', text: codexTask(text), at };
    if (payload.type === 'agent_message') return { role: 'assistant', text, at };
  }
  if (type === 'response_item' && payload.type === 'message') {
    const { role } = payload;
    // Codex also stores skill instructions as user response items. Only user_message starts a prompt.
    if (role !== 'assistant') return null;
    const text = textOf(payload.content, 'output_text').trim();
    if (text) return { role, text, at };
  }
  return null;
}

function invalidatesReply(entry: RawEntry, agent: string): boolean {
  if (agent === 'gemini')
    return (
      entry.type === 'TOOL_RESULT' ||
      entry.type === 'TOOL_CALL' ||
      (entry.type === 'PLANNER_RESPONSE' && entry.status !== 'DONE')
    );
  if (agent === 'codex')
    return entry.type === 'response_item' && /_call(_output)?$/.test(entry.payload?.type ?? '');
  const content = entry.message?.content;
  return (
    Array.isArray(content) &&
    content.some((part) => part?.type === 'tool_use' || part?.type === 'tool_result')
  );
}

/**
 * Lists the text messages of the user and the agent in a transcript (JSON
 * lines), in the order of the file, without entries marked `isMeta`, except the messages that
 * another process sent to the session. Only the end of the file is read.
 * With `reply`, tool calls and malformed JSON records can exclude earlier messages.
 * The caller still checks the last message's role and time against the current turn.
 */
export function transcriptEntries(
  file: string,
  tailBytes = 512_000,
  agent = 'claude',
  scope: 'all' | 'reply' = 'all',
): TranscriptEntry[] {
  const raw = readTail(file, tailBytes);
  if (raw === null) return [];
  const entries: TranscriptEntry[] = [];
  const seen = new Set<string>();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry: RawEntry | null;
    try {
      entry = JSON.parse(line) as RawEntry;
    } catch {
      entry = null;
    }
    if (scope === 'reply' && (!entry || invalidatesReply(entry, agent))) {
      entries.length = 0;
      seen.clear();
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    if (agent === 'gemini') {
      const message = geminiMessage(entry);
      if (message) entries.push(message);
      continue;
    }
    if (agent === 'codex') {
      const message = rolloutMessage(entry);
      if (!message || seen.has(line)) continue;
      seen.add(line);
      const previous = entries.at(-1);
      if (previous?.role !== message.role || previous.text !== message.text) entries.push(message);
      continue;
    }
    const role = entry.message?.role;
    if ((role !== 'user' && role !== 'assistant') || entry.type !== role) continue;
    const peer = entry.origin?.kind === 'peer';
    if (entry.isMeta && !peer) continue;
    const content = textOf(entry.message!.content);
    const text = (peer ? content.replace(PEER_INTRODUCTION, '') : content).trim();
    if (!text) continue;
    const at = entry.timestamp ? Date.parse(entry.timestamp) : 0;
    entries.push({ role, at, text, ...(peer ? { peer } : {}) });
  }
  return entries;
}

/**
 * Whether Codex lets its own reviewer answer the permission requests of a turn, so that none of
 * them waits for the owner. False when the transcript does not say it. Without `turnId`, it is
 * about the last turn.
 */
export function codexReviewsItself(file: string, turnId?: string | null): boolean {
  // Codex writes the settings at the start of a turn, and a long turn can write megabytes.
  for (const line of matchingLinesFromEnd(file, 16_000_000, '"turn_context"')) {
    let entry: { type?: string; payload?: { turn_id?: string; approvals_reviewer?: string } };
    try {
      entry = JSON.parse(line.toString('utf8'));
    } catch {
      continue;
    }
    if (entry?.type !== 'turn_context' || (turnId && entry.payload?.turn_id !== turnId)) continue;
    return entry.payload?.approvals_reviewer === 'auto_review';
  }
  return false;
}

/** How far from its end a transcript is searched for the answer to a permission request. */
const ANSWER_TAIL_BYTES = 512_000;

/**
 * What the owner answered to the permission request of a Claude Code tool call. 'allowed' also
 * covers a refusal with an instruction, after which the agent works on. 'refused' means that the
 * turn ended. Null while the transcript shows no answer, and always for a Claude Code older than
 * 2.1.349 until the call ends.
 */
export function permissionAnswer(file: string, toolUseId: string): 'allowed' | 'refused' | null {
  for (const line of matchingLinesFromEnd(file, ANSWER_TAIL_BYTES, toolUseId)) {
    let entry: RawEntry | null;
    try {
      entry = JSON.parse(line.toString('utf8'));
    } catch {
      continue;
    }
    if (entry?.type === 'call-started' && entry.toolUseId === toolUseId) return 'allowed';
    const content = entry?.type === 'user' ? entry.message?.content : null;
    if (!Array.isArray(content)) continue;
    const result = content.find(
      (part) => part?.type === 'tool_result' && part.tool_use_id === toolUseId,
    );
    if (!result) continue;
    // Claude Code tells the agent to stop only when the refusal ends the turn.
    const stops =
      result.is_error &&
      typeof result.content === 'string' &&
      /rejected[\s\S]*STOP what you are doing and wait/.test(result.content);
    return stops ? 'refused' : 'allowed';
  }
  return null;
}

export function lastAssistantMessage(file: string, agent = 'claude'): TranscriptMessage | null {
  const last = transcriptEntries(file, undefined, agent).findLast(
    (entry) => entry.role === 'assistant',
  );
  return last ? { at: last.at, text: last.text } : null;
}
