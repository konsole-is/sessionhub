import { closeSync, openSync, readSync, statSync } from 'node:fs';

export interface TranscriptMessage {
  at: number;
  text: string;
}

/** Reads the end of a file, so that a long transcript does not load whole. */
function readTail(file: string, bytes: number): string {
  const size = statSync(file).size;
  const length = Math.min(size, bytes);
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  const text = buffer.toString('utf8');
  // The first line can be cut in the middle when the read did not start at 0.
  return length < size ? text.slice(text.indexOf('\n') + 1) : text;
}

interface TranscriptEntry {
  type?: string;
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
 * Lists the agent's text messages in a Claude Code transcript (JSON lines), oldest
 * first. Only the end of the file is read.
 */
export function assistantMessages(file: string, tailBytes = 512_000): TranscriptMessage[] {
  let raw: string;
  try {
    raw = readTail(file, tailBytes);
  } catch {
    return [];
  }
  const messages: TranscriptMessage[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry: TranscriptEntry;
    try {
      entry = JSON.parse(line) as TranscriptEntry;
    } catch {
      continue;
    }
    if (entry.type !== 'assistant' || entry.message?.role !== 'assistant') continue;
    const text = textOf(entry.message.content).trim();
    if (!text) continue;
    messages.push({ at: entry.timestamp ? Date.parse(entry.timestamp) : 0, text });
  }
  return messages;
}

export function lastAssistantMessage(file: string): TranscriptMessage | null {
  return assistantMessages(file).at(-1) ?? null;
}
