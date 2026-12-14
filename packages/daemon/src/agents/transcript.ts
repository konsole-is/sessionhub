import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

export interface TranscriptMessage {
  at: number;
  text: string;
}

export interface TranscriptEntry extends TranscriptMessage {
  role: 'user' | 'assistant';
}

/** Reads the end of a regular file, so that a long transcript does not load whole. */
function readTail(file: string, bytes: number): string {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  let buffer: Buffer;
  let length: number;
  let size: number;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${file} is not a regular file`);
    size = stat.size;
    length = Math.min(size, bytes);
    buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  const text = buffer.toString('utf8');
  // The first line can be cut in the middle when the read did not start at 0.
  return length < size ? text.slice(text.indexOf('\n') + 1) : text;
}

interface RawEntry {
  type?: string;
  /** Set on text that Claude Code adds itself, such as a loaded skill. */
  isMeta?: boolean;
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
 * lines), oldest first, without the text that Claude Code adds itself. Only the end of
 * the file is read.
 */
export function transcriptEntries(file: string, tailBytes = 512_000): TranscriptEntry[] {
  let raw: string;
  try {
    raw = readTail(file, tailBytes);
  } catch {
    return [];
  }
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
    if ((role !== 'user' && role !== 'assistant') || entry.type !== role || entry.isMeta) continue;
    const text = textOf(entry.message!.content).trim();
    if (!text) continue;
    entries.push({ role, at: entry.timestamp ? Date.parse(entry.timestamp) : 0, text });
  }
  return entries;
}

export function lastAssistantMessage(file: string): TranscriptMessage | null {
  const last = transcriptEntries(file).findLast((entry) => entry.role === 'assistant');
  return last ? { at: last.at, text: last.text } : null;
}
