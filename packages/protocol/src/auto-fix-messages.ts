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
  /**
   * The blocks, never split. Each entry is a `[sessionhub comment N ...]` reference in one of
   * them, and the count of references is the count of entries. A heading block holds none.
   */
  blocks: string[];
}

/** The most characters of one message, so that an agent's input box takes it whole. */
export const AUTO_FIX_MESSAGE_LIMIT = 8000;

/**
 * The messages that auto-fix types into a session for `items`: as few as fit in `limit`
 * characters each, without the instructions. Each starts with a line that says how many
 * references it holds and from which items, and ends with the owner's instructions once. The
 * entries of one item stay in one message, unless they do not fit in one, and a block is
 * never split.
 */
export function autoFixMessages(
  items: AutoFixItem[],
  instructions: string,
  limit = AUTO_FIX_MESSAGE_LIMIT,
): string[] {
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
  return parts.map((part) => {
    const count = part
      .flatMap((item) => item.blocks)
      .reduce((sum, block) => sum + (block.match(/\[sessionhub comment /g)?.length ?? 0), 0);
    const labels = [...new Set(part.map((item) => item.label))].join(', ');
    const head = `Auto-fix: ${count} new ${count === 1 ? 'entry' : 'entries'} of review feedback on ${labels}.`;
    const blocks = part.flatMap((item) => item.blocks).join('\n\n');
    return `${head}\n\n${blocks}\n\nThe owner's instructions:\n${instructions.trim()}`;
  });
}
