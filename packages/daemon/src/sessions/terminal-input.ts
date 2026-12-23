import type { Thread } from '@sessionhub/protocol';

/** ESC followed by carriage return: a new line inside the agent's input box. */
export const SOFT_NEWLINE = '\x1b\r';

/** A control character, line feed, tab, C1 characters and DEL included. */
// eslint-disable-next-line no-control-regex
export const ANY_CONTROL_CHARACTER = /[\x00-\x1f\x7f-\x9f]/;

/** A control character other than a line feed or a tab. */
export const CONTROL_CHARACTER = new RegExp(`(?![\\n\\t])${ANY_CONTROL_CHARACTER.source}`);

/** The Enter key, which submits the agent's input box. */
export const SUBMIT = '\r';

/**
 * Turns text into keystrokes for an agent's input box, without the Enter that submits it:
 * each line break becomes a soft new line. Control characters other than line breaks are
 * dropped and a tab becomes spaces, so the text cannot send keys such as Escape, Tab,
 * Ctrl+C or Enter.
 */
export function toInputText(text: string): string {
  const plain = text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(new RegExp(CONTROL_CHARACTER.source, 'g'), '');
  return plain.replace(/\n/g, SOFT_NEWLINE);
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
  instruction?: string,
): string {
  const entry = thread.host?.entry;
  const where = entry
    ? `${thread.host!.prUrl} ${entryLabels[entry]}`
    : thread.about && thread.path === ''
      ? thread.about.kind === 'hostComment'
        ? 'comment on the pull request'
        : 'overall comment of the review'
      : `${thread.path} ${describeRange(thread)}`;
  const reference = `[sessionhub comment ${thread.id} · ${where}]`;
  const quoted = !quote
    ? ''
    : entry === 'conflict'
      ? `\n${quote.text}`
      : `\n${thread.host ? `${thread.host.hostName} ${entry ? entryLabels[entry] : 'review comment'}` : 'Review comment'} by ${quote.author}:\n> ${quote.text.replace(/\n/g, '\n> ')}`;
  const note = body.trim() ? `\n${body.trim()}` : '';
  const ask = instruction ? `\n${instruction}` : '';
  return `${reference}${quoted}${note}${ask}`;
}

const entryLabels = { comment: 'comment', review: 'review', conflict: 'merge conflicts' } as const;
