import type { TerminalHistory } from '@sessionhub/protocol';

export interface ScreenRow {
  text: string;
  /** The color behind the start of the row, or null for the color of the terminal. */
  background: string | null;
}

/** The screen of an agent that keeps its own history. */
export interface HistoryScreen {
  /** Sends keys to the agent, and returns the rows of the screen after the agent drew again. */
  send(keys: string): Promise<ScreenRow[]>;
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

/** Whether a message without its whitespace is one that the search looks for. */
const fits = (message: string, { start, whole }: Wanted) =>
  whole ? message === start : message.startsWith(start);

/** Whether a search for the message `wanted` also finds `other`, so that it must count it. */
export function looksSame(other: string, wanted: string): boolean {
  return fits(squash(other), wantedOf(wanted));
}

function continuesMessage(row: ScreenRow, background: string | null, messageMark: string): boolean {
  return (
    row.background === background &&
    !row.text.startsWith(messageMark) &&
    (background !== null || row.text.trim() !== '')
  );
}

/**
 * The text of the message that starts on row y. The agent draws all rows of a message, also the
 * blank ones, on one background. Without colors, the message ends at its first blank row.
 */
function messageAt(
  rows: ScreenRow[],
  y: number,
  messageMark: string,
  prefix = messageMark,
): string {
  const { text, background } = rows[y]!;
  let message = text.slice(prefix.length);
  for (let i = y + 1; i < rows.length; i++) {
    const next = rows[i]!;
    if (!continuesMessage(next, background, messageMark)) break;
    message += next.text;
  }
  return squash(message);
}

function headingEnd(
  rows: ScreenRow[],
  y: number,
  history: TerminalHistory,
  heading: string,
): number {
  const first = rows[y];
  if (!first || !first.text.trim()) return -1;
  const wanted = squash(heading);
  let text = squash(first.text);
  while (text !== wanted && wanted.startsWith(text)) {
    const next = rows[++y];
    if (
      !next ||
      next.background !== first.background ||
      !next.text.trim() ||
      next.text.startsWith(history.messageMark)
    )
      return -1;
    text += squash(next.text);
  }
  return text === wanted ? y : -1;
}

function startsLaunch(rows: ScreenRow[], y: number, history: TerminalHistory): boolean {
  const launch = history.launchTask;
  return !!launch && headingEnd(rows, y, history, history.messageMark + launch.instructions) >= 0;
}

function taskEnd(rows: ScreenRow[], y: number, history: TerminalHistory): number {
  const launch = history.launchTask;
  const first = rows[y]?.text.trimEnd();
  if (!launch || !first || !launch.task.startsWith(first)) return -1;
  return headingEnd(rows, y, history, launch.task);
}

function taskText(rows: ScreenRow[], y: number, history: TerminalHistory): string | undefined {
  const end = taskEnd(rows, y, history);
  return end < 0 ? undefined : messageAt(rows, end, history.messageMark, rows[end]!.text);
}

function conversation(rows: ScreenRow[], history: TerminalHistory): ScreenRow[] {
  if (!history.draftBelowRule) return rows;
  const draft = rows.findIndex(
    (row, y) => row.text.startsWith(history.messageMark) && /^─+$/.test(rows[y - 1]?.text ?? ''),
  );
  return draft < 0 ? rows : rows.slice(0, draft - 1);
}

/** The rows, from the top, where a message that matches starts. */
function matches(
  rows: ScreenRow[],
  history: TerminalHistory,
  wanted: Wanted,
  insideLaunch = false,
): number[] {
  const found: number[] = [];
  let awaitingTask = insideLaunch;
  for (const [y, row] of rows.entries()) {
    if (row.text.startsWith(history.messageMark)) {
      awaitingTask = startsLaunch(rows, y, history);
      if (fits(messageAt(rows, y, history.messageMark), wanted)) found.push(y);
    } else if (awaitingTask) {
      const text = taskText(rows, y, history);
      if (text === undefined) continue;
      awaitingTask = false;
      if (fits(text, wanted)) found.push(y);
    }
  }
  return found;
}

/** The absolute viewport position for a message still in normal terminal scrollback. */
export function scrollbackLine(
  rows: ScreenRow[],
  history: TerminalHistory,
  text: string,
  newer: number,
): number | undefined {
  const row = matches(conversation(rows, history), history, wantedOf(text)).at(-1 - newer);
  return row === undefined ? undefined : Math.max(0, row - NEAR_TOP);
}

/** How many rows the text moved down from one screen to the next. */
function movedDown(from: ScreenRow[], to: ScreenRow[], history: TerminalHistory): number {
  const [before, after] = [from, to].map((rows) => rows.map(({ text }) => text)) as [
    string[],
    string[],
  ];
  // The input box under the conversation does not move, so it says nothing.
  let end = Math.min(before.length, after.length);
  while (end > 0 && before[end - 1] === after[end - 1]) end--;
  let best = { by: 0, score: 0 };
  for (let by = 0; by < end; by++) {
    let score = 0;
    // The agent can keep a row on top, which does not move.
    for (let y = history.launchTask ? 0 : 1; y + by < end; y++) {
      if (before[y] !== after[y + by]) score--;
      else if (before[y]!.trim() !== '') score += 2;
    }
    if (score > best.score) best = { by, score };
  }
  return best.by;
}

const sameTop = (a: ScreenRow[], b: ScreenRow[]) =>
  a.slice(0, Math.ceil(a.length / 2)).every(({ text }, y) => text === b[y]?.text);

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
  let rows = conversation(await screen.send(history.toEnd), history);
  let toPass = newer;
  let sawTask = false;
  let insideLaunch = false;
  // The row of the message that the search passed last, while it is on the screen.
  let passed: number | null = null;
  let still = 0;
  for (let page = 0; ; page++) {
    if (signal.aborted) return 'stopped';
    const atTop = still >= STILL || page >= MAX_PAGES;
    // The agent can keep a copy of a message on the top row, which is not the message.
    const firstRow = atTop || history.launchTask ? 0 : 1;
    for (const row of matches(rows, history, wanted, insideLaunch).reverse()) {
      if (insideLaunch && taskEnd(rows, row, history) < 0) continue;
      if (row < firstRow || (passed !== null && row >= passed)) continue;
      if (toPass === 0) return moveNearTop(screen, history, wanted, row, rows, signal);
      toPass--;
      passed = row;
    }
    // Only the launch prompt owns the task heading. Page up to verify its start before
    // scrolling back down through instructions that span more than one screen.
    const launch = history.launchTask;
    const heading = launch ? rows.findIndex((_, y) => taskEnd(rows, y, history) >= 0) : -1;
    if (launch && !insideLaunch && toPass === 0) {
      for (let y = rows.length - 1; y >= 0; y--) {
        const line = rows[y]!.text.trimEnd();
        const text = taskText(rows, y, history);
        if (text !== undefined) sawTask ||= fits(text, wanted) || wanted.start.startsWith(text);
        if (!line.startsWith(history.messageMark)) continue;
        if (sawTask && startsLaunch(rows, y, history)) {
          insideLaunch = true;
          still = 0;
          passed = null;
          break;
        }
        sawTask = false;
      }
    }
    if (insideLaunch && heading >= 0)
      return readLaunchTask(screen, history, wanted, heading, rows, signal);
    if (still >= STILL || page >= MAX_PAGES) {
      await screen.send(history.toEnd);
      return 'missing';
    }
    const keys = insideLaunch && launch ? launch.pageDown : history.pageUp;
    const next = conversation(await screen.send(keys), history);
    still = sameTop(rows, next) ? still + 1 : 0;
    if (passed !== null) {
      passed += movedDown(rows, next, history);
      if (passed >= next.length) passed = null;
    }
    rows = next;
  }
}

async function readLaunchTask(
  screen: HistoryScreen,
  history: TerminalHistory,
  wanted: Wanted,
  heading: number,
  rows: ScreenRow[],
  signal: AbortSignal,
): Promise<JumpResult> {
  // Keep only rows that left the screen. The next draw supplies the overlap and any new text.
  const above: ScreenRow[] = [];
  const background = rows[heading]!.background;
  let still = 0;
  let found = false;
  for (let step = 0; step < MAX_PAGES && still < STILL; step++) {
    if (signal.aborted) return 'stopped';
    if (!found) {
      const text = taskText([...above, ...rows], heading, history);
      if (text === undefined) break;
      found = fits(text, wanted);
      if (!found && !wanted.start.startsWith(text)) break;
      if (
        !found &&
        above.length > heading &&
        rows[0] &&
        !continuesMessage(rows[0], background, history.messageMark)
      )
        break;
    }
    if (found && above.length <= heading) {
      const row = heading - above.length;
      if (taskEnd(rows, row, history) < 0) break;
      return moveNearTop(screen, history, wanted, row, rows, signal);
    }
    const next = conversation(await screen.send(found ? history.up : history.down), history);
    const shift = found ? movedDown(rows, next, history) : movedDown(next, rows, history);
    if (found) above.length = Math.max(0, above.length - shift);
    else above.push(...rows.slice(0, shift));
    still = shift === 0 ? still + 1 : 0;
    rows = next;
  }
  if (signal.aborted) return 'stopped';
  await screen.send(history.toEnd);
  return 'missing';
}

async function moveNearTop(
  screen: HistoryScreen,
  history: TerminalHistory,
  wanted: Wanted,
  row: number,
  rows: ScreenRow[],
  signal: AbortSignal,
): Promise<JumpResult> {
  let still = 0;
  while (row > NEAR_TOP && still < STILL) {
    if (signal.aborted) return 'stopped';
    const next = conversation(await screen.send(history.down), history);
    // Another message with the same text can be on the screen, so follow the rows.
    const now = row - movedDown(next, rows, history);
    const task = taskEnd(rows, row, history) >= 0;
    if (now <= 0 || !matches(next, history, wanted, task).includes(now)) {
      if (!signal.aborted) await screen.send(history.up);
      break;
    }
    still = now === row ? still + 1 : 0;
    row = now;
    rows = next;
  }
  return signal.aborted ? 'stopped' : 'found';
}
