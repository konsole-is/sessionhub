import type { TerminalHistory } from '@sessionhub/protocol';

/** The screen of an agent that keeps its own history. */
export interface HistoryScreen {
  /** Sends keys to the agent, and returns the rows of the screen after the agent drew again. */
  send(keys: string): Promise<string[]>;
}

export type JumpResult = 'found' | 'missing' | 'stopped';

/** How much of a message the search compares. An agent can shorten a long message. */
const START = 60;
/** The message stops at one of the first rows, under the row that the agent can keep on top. */
const NEAR_TOP = 3;
/** The agent can draw late, so one screen without a change does not mean the end of a move. */
const STILL = 3;
/** Ends a search in a screen that changes all the time but does not scroll. */
const MAX_PAGES = 2000;

interface Wanted {
  start: string;
  /** Whether start is the whole message. */
  whole: boolean;
}

const squash = (text: string) => text.replace(/\s+/g, '');

function wantedOf(text: string): Wanted {
  const cut = text.endsWith('…');
  const all = squash(cut ? text.slice(0, -1) : text);
  return { start: all.slice(0, START), whole: !cut && all.length <= START };
}

/** Whether the search cannot tell two messages apart, so that it must count them. */
export function looksSame(a: string, b: string): boolean {
  const [one, other] = [wantedOf(a), wantedOf(b)];
  return one.start === other.start && one.whole === other.whole;
}

/** The rows, from the top, where a message that matches starts. */
function matches(rows: string[], mark: string, { start, whole }: Wanted): number[] {
  const found: number[] = [];
  rows.forEach((row, y) => {
    if (!row.startsWith(mark)) return;
    let joined = squash(row.slice(mark.length));
    // The text up to the first blank row, which tells "ok" from "ok, do it".
    let paragraph = joined;
    let inParagraph = true;
    for (const next of rows.slice(y + 1)) {
      if (next.startsWith(mark) || (!inParagraph && joined.length >= start.length)) break;
      if (next.trim() === '') inParagraph = false;
      joined += squash(next);
      if (inParagraph) paragraph += squash(next);
    }
    if (joined.startsWith(start) && (!whole || start.startsWith(paragraph))) found.push(y);
  });
  return found;
}

/** How many rows the text moved down from one screen to the next. */
function movedDown(before: string[], after: string[]): number {
  // The input box under the conversation does not move, so it says nothing.
  let end = Math.min(before.length, after.length);
  while (end > 0 && before[end - 1] === after[end - 1]) end--;
  let best = { by: 0, equal: 0 };
  for (let by = 0; by < end; by++) {
    let equal = 0;
    // The agent can keep a row on top, which does not move.
    for (let y = 1; y + by < end; y++)
      if (before[y]!.trim() !== '' && before[y] === after[y + by]) equal++;
    if (equal > best.equal) best = { by, equal };
  }
  return best.by;
}

const sameTop = (a: string[], b: string[]) => {
  const half = Math.ceil(a.length / 2);
  return a.slice(0, half).join('\n') === b.slice(0, half).join('\n');
};

/**
 * Scrolls the agent to the message that starts with text, and puts it near the top. It
 * passes over the first `newer` messages from the bottom that look the same. When the message
 * is missing, the agent ends at the bottom of its history. A stop leaves it where it is.
 */
export async function jumpToMessage(
  screen: HistoryScreen,
  history: TerminalHistory,
  text: string,
  newer: number,
  signal: AbortSignal,
): Promise<JumpResult> {
  const wanted = wantedOf(text);
  let rows = await screen.send(history.toEnd);
  let toPass = newer;
  // The row of the message that the search passed last, while it is on the screen.
  let passed: number | null = null;
  let still = 0;
  for (let page = 0; ; page++) {
    if (signal.aborted) return 'stopped';
    const atTop = still >= STILL || page >= MAX_PAGES;
    // The agent can keep a copy of a message on the top row, which is not the message.
    const firstRow = atTop ? 0 : 1;
    for (const row of matches(rows, history.messageMark, wanted).reverse()) {
      if (row < firstRow || (passed !== null && row >= passed)) continue;
      if (toPass === 0) return moveNearTop(screen, history, wanted, row, signal);
      toPass--;
      passed = row;
    }
    if (atTop) {
      await screen.send(history.toEnd);
      return 'missing';
    }
    const next = await screen.send(history.pageUp);
    still = sameTop(rows, next) ? still + 1 : 0;
    if (passed !== null) {
      passed += movedDown(rows, next);
      if (passed >= next.length) passed = null;
    }
    rows = next;
  }
}

async function moveNearTop(
  screen: HistoryScreen,
  history: TerminalHistory,
  wanted: Wanted,
  row: number,
  signal: AbortSignal,
): Promise<JumpResult> {
  let still = 0;
  while (row > NEAR_TOP && still < STILL) {
    if (signal.aborted) return 'stopped';
    const rows = await screen.send(history.down);
    const now = matches(rows, history.messageMark, wanted).findLast((y) => y > 0 && y <= row);
    if (now === undefined) {
      if (!signal.aborted) await screen.send(history.up);
      break;
    }
    still = now === row ? still + 1 : 0;
    row = now;
  }
  return signal.aborted ? 'stopped' : 'found';
}
