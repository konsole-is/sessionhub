import { readRegularFile } from '../fs/regular-file.ts';

export interface TranscriptMessage {
  at: number;
  text: string;
}

export interface TranscriptEntry extends TranscriptMessage {
  role: 'user' | 'assistant';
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
  type?: string;
  isMeta?: boolean;
  origin?: { kind?: string };
  timestamp?: string;
  message?: { role?: string; content?: unknown };
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (part): part is { type: string; text: string } =>
        part?.type === 'text' && typeof part.text === 'string',
    )
    .map((part) => part.text)
    .join('\n');
}

/**
 * Lists the text messages of the user and the agent in a Claude Code transcript (JSON
 * lines), in the order of the file, without entries marked `isMeta`, except the messages that
 * another process sent to the session. Only the end of the file is read.
 */
export function transcriptEntries(file: string, tailBytes = 512_000): TranscriptEntry[] {
  const raw = readTail(file, tailBytes);
  if (raw === null) return [];
  const entries: TranscriptEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry: RawEntry;
    try {
      entry = JSON.parse(line) as RawEntry;
    } catch {
      continue;
    }
    const role = entry.message?.role;
    if ((role !== 'user' && role !== 'assistant') || entry.type !== role) continue;
    const peer = entry.origin?.kind === 'peer';
    if (entry.isMeta && !peer) continue;
    const content = textOf(entry.message!.content);
    const text = (peer ? content.replace(PEER_INTRODUCTION, '') : content).trim();
    if (!text) continue;
    entries.push({ role, at: entry.timestamp ? Date.parse(entry.timestamp) : 0, text });
  }
  return entries;
}

export function lastAssistantMessage(file: string): TranscriptMessage | null {
  const last = transcriptEntries(file).findLast((entry) => entry.role === 'assistant');
  return last ? { at: last.at, text: last.text } : null;
}
