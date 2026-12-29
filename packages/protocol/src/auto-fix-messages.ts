import type { Message } from './model.ts';

/** The instructions that follow each message that auto-fix sends, until the owner changes them. */
export const DEFAULT_REVIEW_INSTRUCTIONS = [
  'Fix what the feedback asks for when the change is clear and small enough to review, push it,',
  'and answer each entry with reply_to_comment and resolved: true.',
  'When an entry needs my decision, such as a change of design or scope, or when you disagree,',
  'do not change code for it: answer with ask_owner and say what you need to know.',
].join(' ');

/** The sounds that ship with the app for desktop notifications, by setting value. */
export const ALERT_SOUNDS = ['chime', 'bell', 'drop'] as const;
export type AlertSound = (typeof ALERT_SOUNDS)[number];

/** The entries of one pull request or issue that auto-fix sends, as typed blocks. */
export interface AutoFixItem {
  /** Such as "acme/widgets #5". */
  label: string;
  /** The blocks, never split. */
  blocks: string[];
}

/** The author name of the note that auto-fix adds to a thread when it sends the thread. */
export const AUTO_FIX_AUTHOR = 'Auto-fix';

/**
 * True for the note that auto-fix adds to a thread when it sends the thread to the session.
 * The owner did not write it, so the Git tab shows it on the entry, not in the chat.
 */
export function isAutoFixNote(message: Pick<Message, 'author' | 'authorName'>): boolean {
  return message.author === 'you' && message.authorName === AUTO_FIX_AUTHOR;
}

/** The most characters of one message, so that an agent's input box takes it whole. */
export const AUTO_FIX_MESSAGE_LIMIT = 8000;

/**
 * The parts of `items` that each fit in `limit` characters, as few as can be. The blocks of
 * one item stay in one part, unless they do not fit in one, and a block is never split.
 */
export function splitBlocks(items: AutoFixItem[], limit: number): AutoFixItem[][] {
  const parts: AutoFixItem[][] = [];
  let current: AutoFixItem[] = [];
  let size = 0;
  const flush = () => {
    if (current.length > 0) parts.push(current);
    current = [];
    size = 0;
  };
  for (const item of items) {
    const itemSize = item.blocks.reduce((sum, block) => sum + block.length + 2, 0);
    if (size > 0 && size + itemSize > limit) flush();
    if (itemSize <= limit) {
      current.push(item);
      size += itemSize;
      continue;
    }
    // One item alone is too long: split it between its blocks.
    let blocks: string[] = [];
    for (const block of item.blocks) {
      if (size > 0 && size + block.length + 2 > limit) {
        current.push({ label: item.label, blocks });
        flush();
        blocks = [];
      }
      blocks.push(block);
      size += block.length + 2;
    }
    if (blocks.length > 0) current.push({ label: item.label, blocks });
  }
  flush();
  return parts;
}

/**
 * One message for the part `part`: the line `head`, the blocks, and the owner's
 * instructions.
 */
export function blockMessage(head: string, part: AutoFixItem[], instructions: string): string {
  const blocks = part.flatMap((item) => item.blocks).join('\n\n');
  return `${head}\n\n${blocks}\n\nThe owner's instructions:\n${instructions.trim()}`;
}

/** The count of blocks in `part`, and the labels of its items. */
export function partSummary(part: AutoFixItem[]): { count: number; labels: string } {
  return {
    count: part.reduce((sum, item) => sum + item.blocks.length, 0),
    labels: [...new Set(part.map((item) => item.label))].join(', '),
  };
}

/**
 * The messages that auto-fix types into a session for `items`: as few as fit in `limit`
 * characters each, without the instructions. Each starts with a line that says how many
 * entries it holds and from which items, and ends with the owner's instructions once. Each
 * entry is a `[sessionhub comment N ...]` reference in a block, so a heading block counts as
 * none. The entries of one item stay in one message, unless they do not fit in one, and a
 * block is never split.
 */
export function autoFixMessages(
  items: AutoFixItem[],
  instructions: string,
  limit = AUTO_FIX_MESSAGE_LIMIT,
): string[] {
  return splitBlocks(items, limit).map((part) => autoFixMessage(part, instructions));
}

/** Formats one part from splitBlocks without splitting it again. */
export function autoFixMessage(part: AutoFixItem[], instructions: string): string {
  const { labels } = partSummary(part);
  const count = part
    .flatMap((item) => item.blocks)
    .reduce((sum, block) => sum + (block.match(/\[sessionhub comment /g)?.length ?? 0), 0);
  const head = `Auto-fix: ${count} new ${count === 1 ? 'entry' : 'entries'} of review feedback on ${labels}.`;
  return blockMessage(head, part, instructions);
}
