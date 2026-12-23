import { createHash } from 'node:crypto';

/**
 * A short id of a text, the same for the same text. The agent names it to say which text of a
 * comment it read.
 */
export const textId = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 8);
