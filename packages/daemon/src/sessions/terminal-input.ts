import type { Thread } from '@sessionhub/protocol';

/** ESC followed by carriage return: a new line inside the agent's input box. */
export const SOFT_NEWLINE = '\x1b\r';

/**
 * Turns text into keystrokes for an agent's input box: each line break becomes a
 * soft new line, so only the final carriage return submits the message.
 */
export function toSubmittedInput(text: string): string {
  return text.replace(/\r?\n/g, SOFT_NEWLINE) + '\r';
}

export function describeRange(thread: Pick<Thread, 'fromLine' | 'toLine'>): string {
  if (thread.fromLine === null || thread.toLine === null) return 'whole file';
  if (thread.fromLine === thread.toLine) return `line ${thread.toLine}`;
  return `lines ${thread.fromLine}-${thread.toLine}`;
}

/**
 * The message typed into the agent for a comment. The reference at its start lets
 * the agent answer with reply_to_comment.
 */
export function formatComment(
  thread: Thread,
  body: string,
  quote?: { author: string; text: string },
): string {
  const reference = `[sessionhub comment ${thread.id} · ${thread.path} ${describeRange(thread)}]`;
  const quoted = quote
    ? `\nGitHub review comment by ${quote.author}:\n> ${quote.text.replace(/\n/g, '\n> ')}`
    : '';
  const note = body.trim() ? `\n${body.trim()}` : '';
  return `${reference}${quoted}${note}`;
}
