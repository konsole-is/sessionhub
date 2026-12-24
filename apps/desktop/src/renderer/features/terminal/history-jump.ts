import type { TerminalHistory } from '@sessionhub/protocol';

export interface ScreenRow {
  text: string;
  cursor?: boolean;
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
function messageAt(rows: ScreenRow[], y: number, messageMark: string, prefix = messageMark) {
  const { text, background } = rows[y]!;
  let message = text.slice(prefix.length);
  for (let i = y + 1; i < rows.length; i++) {
    const next = rows[i]!;
    if (!continuesMessage(next, background, messageMark)) return { text: squash(message), end: i };
    message += next.text;
  }
  return { text: squash(message), end: rows.length };
}

function headingEnd(
  rows: ScreenRow[],
  y: number,
  history: TerminalHistory,
  heading: string,
  allowPartial = false,
): number {
  const first = rows[y];
  if (!first || !first.text.trim()) return -1;
  const wanted = squash(heading);
  let text = squash(first.text);
  while (text !== wanted && wanted.startsWith(text)) {
    const next = rows[++y];
    if (!next && allowPartial) return y;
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

const separated = (rows: ScreenRow[], y: number) => y > 0 && !rows[y - 1]!.text.trim();

function scrollbackTask(rows: ScreenRow[], start: number, history: TerminalHistory) {
  let fallback = -1;
  for (let y = start + 1; y < rows.length; y++) {
    if (rows[y]!.text.startsWith(history.messageMark)) break;
    if (taskEnd(rows, y, history) < 0) continue;
    if (separated(rows, y)) return y;
    if (fallback < 0) fallback = y;
  }
  return fallback;
}

function launchMessageAt(rows: ScreenRow[], y: number, history: TerminalHistory) {
  const end = taskEnd(rows, y, history);
  return end < 0 ? undefined : messageAt(rows, end, history.messageMark, rows[end]!.text);
}

function conversation(rows: ScreenRow[], history: TerminalHistory): ScreenRow[] {
  if (!history.draftBelowRule) return rows;
  // Output can contain the same horizontal rule as the composer.
  const cursor = rows.findLastIndex((row) => row.cursor);
  const draft =
    cursor < 0
      ? rows.findLastIndex((row) => row.text.startsWith(history.messageMark))
      : rows.findLastIndex((row, y) => y < cursor && /^─+$/.test(row.text)) + 1;
  const rule = rows[draft - 1]?.text;
  if (!rule || !/^─+$/.test(rule) || !rows[draft]?.text.startsWith(history.messageMark))
    return rows;
  const framed = rows.slice(draft + 1).some((row) => row.text === rule);
  if (!framed && cursor !== draft && !rows[draft - 2]?.text.trimStart().startsWith('↓ Bottom'))
    return rows;
  const content = rows.slice(0, draft - 1);
  if (content.at(-1)?.text.trimStart().startsWith('↓ Bottom')) {
    const notice = content.findLastIndex((row) => /^[•◦] Reconnecting/.test(row.text));
    if (
      notice > 0 &&
      !content[notice - 1]!.text.trim() &&
      content[notice + 1]?.text.trimStart().startsWith('└')
    )
      return content.slice(0, notice - 1);
  }
  return content;
}

/** The rows, from the top, where a message that matches starts. */
function matches(rows: ScreenRow[], history: TerminalHistory, wanted: Wanted): number[] {
  const found: number[] = [];
  for (const [y, row] of rows.entries()) {
    if (!row.text.startsWith(history.messageMark)) continue;
    if (fits(messageAt(rows, y, history.messageMark).text, wanted)) found.push(y);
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
  const search = scrollbackSearch(history, text, newer);
  return search.scan(rows) ?? search.finish();
}

/** Scan from newest to oldest. Only finish at the start of available history. */
export function scrollbackSearch(history: TerminalHistory, text: string, newer: number) {
  const wanted = wantedOf(text);
  let latest = true;
  let launch: number | undefined;
  const continuation: ScreenRow[][] = [];
  function scan(page: ScreenRow[]) {
    if (launch !== undefined) launch += page.length;
    const rows = latest ? conversation(page, history) : page;
    latest = false;
    const first = rows.findIndex((row) => row.text.startsWith(history.messageMark));
    if (first < 0) {
      continuation.push(rows);
      return;
    }
    const complete = continuation.length ? rows.concat(...continuation.reverse()) : rows;
    continuation.length = 0;
    if (first > 0) continuation.push(rows.slice(0, first));
    const found = matches(complete, history, wanted);
    const row = found.at(-1 - newer);
    if (row !== undefined) return Math.max(0, row - NEAR_TOP);
    newer -= found.length;
    // Later prompts can quote the launch task. Only the oldest wrapper counts.
    if (newer || !history.launchTask) return;
    for (let y = first; y < rows.length; y++) {
      if (!rows[y]!.text.startsWith(history.messageMark) || !startsLaunch(complete, y, history))
        continue;
      const heading = scrollbackTask(complete, y, history);
      if (heading < 0) continue;
      const task = launchMessageAt(complete, heading, history);
      launch = task && fits(task.text, wanted) ? heading : undefined;
      break;
    }
  }
  return {
    scan,
    finish: () => (launch === undefined ? undefined : Math.max(0, launch - NEAR_TOP)),
  };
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

function codexContent(next: ScreenRow[]) {
  // Codex can put its progress indicator and scroll hint between adjacent pages.
  let end = next.length;
  let spacer = false;
  if (next.at(-1)?.text.trimStart().startsWith('↓ Bottom')) {
    end--;
    if (
      !next[end - 1]?.text.trim() &&
      /^[•◦] Working/.test(next[end - 2]?.text.trimStart() ?? '')
    ) {
      end -= 2;
      spacer = !next[end - 1]?.text.trim();
    }
  }

  return { rows: next.slice(0, end), spacer };
}

function codexPage(rows: ScreenRow[]) {
  const content = codexContent(rows);
  return content.spacer ? content.rows.slice(0, -1) : content.rows;
}

const startsWithRows = (rows: ScreenRow[], prefix: ScreenRow[]) =>
  prefix.every((row, i) => row.text === rows[i]?.text && row.background === rows[i]?.background);

function overlapSize(older: ScreenRow[], newer: ScreenRow[]): number {
  for (let y = 1; y < older.length; y++) {
    const overlap = older.slice(y);
    if (overlap.some((row) => row.text.trim()) && startsWithRows(newer, overlap)) {
      return overlap.length;
    }
  }
  return 0;
}

function repeatedBlockSize(rows: ScreenRow[]) {
  const size = rows.length - overlapSize(rows, rows);
  return size * 2 <= rows.length ? size : 0;
}

function skippedPromptShift(before: ScreenRow[], after: ScreenRow[], passed: number, mark: string) {
  // The answer can redraw during the scroll. Compare only through the skipped prompt.
  const { end } = messageAt(before, passed, mark);
  const prefix = before.slice(0, end);
  for (let shift = 1; shift + end <= after.length; shift++) {
    if (
      after[passed + shift]?.text === before[passed]?.text &&
      startsWithRows(after.slice(shift), prefix)
    )
      return shift;
  }
  return 0;
}

async function newPromptRows(
  screen: HistoryScreen,
  history: TerminalHistory,
  next: ScreenRow[],
  previous: ScreenRow[],
  spacer: boolean,
  signal: AbortSignal,
  fromBottom: boolean,
): Promise<{ fresh: ScreenRow[]; restored?: ScreenRow[] }> {
  const page = spacer ? next.slice(0, -1) : next;
  const first = previous[0];
  const last = page.at(-1);
  if (
    !spacer ||
    !last?.text.trim() ||
    last.background !== null ||
    !first ||
    !continuesMessage(first, null, history.messageMark) ||
    signal.aborted
  )
    return { fresh: page };

  // A blank above Working may belong to the conversation. Scroll one step to see what follows.
  const probe = codexContent(conversation(await screen.send(history.down), history));
  const visible = probe.spacer ? probe.rows.slice(0, -1) : probe.rows;
  if (visible.length !== page.length || !startsWithRows(visible, page)) {
    if (signal.aborted) return { fresh: page };
    let restored = conversation(await screen.send(history.up), history);
    // A clamped wheel step can move farther back up than it moved down.
    if (!startsWithRows(restored, page) && fromBottom && !signal.aborted) {
      await screen.send(history.toEnd);
      if (!signal.aborted) restored = conversation(await screen.send(history.pageUp), history);
    }
    if (!startsWithRows(restored, page)) return { fresh: restored, restored };
    const shared = overlapSize(page, visible);
    if (shared && visible[shared])
      return { fresh: startsWithRows(visible.slice(shared), [first]) ? page : next };
  }
  return { fresh: first.text.startsWith('  ') ? page : next };
}

function appendContinuation(page: ScreenRow[], previous: ScreenRow[], mark: string) {
  // Keep the continuation until the first boundary or enough text to rule out an exact match.
  let length = 0;
  for (const row of previous) {
    if (!continuesMessage(row, previous[0]!.background, mark)) break;
    page.push(row);
    length += squash(row.text).length;
    if (length > START) break;
  }
  return page;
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
  return searchHistory(screen, history, wantedOf(text), newer, signal);
}

async function searchHistory(
  screen: HistoryScreen,
  history: TerminalHistory,
  wanted: Wanted,
  newer: number,
  signal: AbortSignal,
  top?: ScreenRow[],
): Promise<JumpResult> {
  let rows = conversation(await screen.send(history.toEnd), history);
  const bottom = rows;
  let promptRows = rows;
  let toPass = newer;
  let sawTask = false;
  let hasSeparator = false;
  let blankAbove = false;
  let launchStart = -1;
  let phase: 'prompts' | 'instructions' | 'task' = 'prompts';
  let oldestLaunchHasSeparator: boolean | undefined;
  // The row of the message that the search passed last, while it is on the screen.
  let passed: number | null = null;
  let still = 0;
  for (let page = 0; ; page++) {
    if (signal.aborted) return 'stopped';
    const atTop = still >= STILL || page >= MAX_PAGES;
    // The agent can keep a copy of a message on the top row, which is not the message.
    const firstRow = atTop || history.launchTask ? 0 : 1;
    // The launch task is the oldest prompt. Only try it after skipping newer messages.
    const prompts = phase === 'prompts' ? matches(promptRows, history, wanted) : [];
    for (const row of prompts.reverse()) {
      if (row < firstRow || (passed !== null && row >= passed)) continue;
      if (toPass === 0) return moveNearTop(screen, history, wanted, row, rows, signal);
      toPass--;
      passed = row;
    }
    // Only the launch prompt owns the task heading. Page up to verify its start before
    // scrolling back down through instructions that span more than one screen.
    const launch = history.launchTask;
    if (
      launch &&
      phase === 'prompts' &&
      toPass === 0 &&
      (!still || oldestLaunchHasSeparator === undefined)
    ) {
      for (let y = promptRows.length - 1; y >= 0; y--) {
        const line = promptRows[y]!.text.trimEnd();
        const task = launchMessageAt(promptRows, y, history);
        if (task && (!hasSeparator || separated(promptRows, y))) {
          hasSeparator = separated(promptRows, y);
          sawTask = fits(task.text, wanted) || wanted.start.startsWith(task.text);
        }
        if (!line.startsWith(history.messageMark)) continue;
        if ((sawTask || hasSeparator) && startsLaunch(promptRows, y, history)) {
          oldestLaunchHasSeparator = hasSeparator;
        }
        sawTask = false;
        hasSeparator = false;
      }
    }
    // A later message can quote both headings. Only the oldest wrapper starts the session.
    if (launch && oldestLaunchHasSeparator !== undefined && phase === 'prompts' && atTop) {
      phase = 'instructions';
      hasSeparator = oldestLaunchHasSeparator;
      still = 0;
      passed = null;
    }
    if (phase === 'instructions') {
      launchStart = rows.findIndex((_, y) => startsLaunch(rows, y, history));
      if (launchStart < 0)
        launchStart = promptRows.findIndex((_, y) => startsLaunch(promptRows, y, history));
      if (launchStart >= 0) {
        phase = 'task';
      }
    }
    if (phase === 'task') {
      for (let y = launchStart + 1; y < rows.length; y++) {
        if (rows[y]!.text.startsWith(history.messageMark)) {
          await screen.send(history.toEnd);
          return 'missing';
        }
        if (hasSeparator && !(y === 0 ? blankAbove : separated(rows, y))) continue;
        if (taskEnd(rows, y, history) >= 0)
          return readLaunchTask(screen, history, wanted, y, rows, bottom, signal);
      }
    }
    if (still >= STILL || page >= MAX_PAGES) {
      await screen.send(history.toEnd);
      return 'missing';
    }
    // Keep an overlap while the skipped prompt is visible, even when a page would replace every row.
    // A repeated page can look stationary. A wheel step breaks the alignment.
    const wheel =
      passed !== null
        ? !still
        : still === 1 && !rows.some((_, y) => startsLaunch(rows, y, history));
    let keys = launch && wheel ? history.up : history.pageUp;

    if (phase !== 'prompts' && launch) {
      const target =
        phase === 'instructions' ? history.messageMark + launch.instructions : launch.task;
      const visible = codexPage(rows);
      const split = visible.some(
        (_, y) =>
          y > launchStart && headingEnd(visible, y, history, target, true) === visible.length,
      );
      keys = split || still === 1 ? history.down : launch.pageDown;
    }
    let next = conversation(await screen.send(keys), history);
    let stationary = sameTop(rows, next);
    if (launch && phase === 'prompts') {
      const before = codexContent(rows).rows;
      const { rows: after, spacer } = codexContent(next);
      const visible = spacer ? after.slice(0, -1) : after;
      if (before.length === after.length && startsWithRows(before, after)) {
        // A wheel step can replace one repeated block with an identical one. Check the
        // actual top once and replay from the bottom before counting that displacement.
        const period = keys === history.up && history.toStart ? repeatedBlockSize(visible) : 0;
        if (period && history.toStart && !signal.aborted) {
          if (!top) {
            const first = conversation(await screen.send(history.toStart), history);
            if (signal.aborted) return 'stopped';
            return searchHistory(screen, history, wanted, newer, signal, codexPage(first));
          }
          if (top.length !== visible.length || !startsWithRows(top, visible)) {
            stationary = false;
            if (passed !== null) passed += period;
          }
        }
      } else {
        const overlap = overlapSize(visible, before);
        let shift = overlap ? visible.length - overlap : 0;
        if (!shift && passed !== null && before[passed])
          shift = skippedPromptShift(before, visible, passed, history.messageMark);
        if (!shift && stationary) shift = movedDown(before, visible, history);
        // With identical prompts, require a change at both ends of the overlap to rule out a redraw.
        const movedBlock =
          overlap > 0 &&
          !startsWithRows(visible, before.slice(0, overlap)) &&
          !startsWithRows(before.slice(shift), visible.slice(shift));
        const displaced: boolean =
          passed !== null &&
          shift > 0 &&
          visible[passed + shift]?.text === before[passed]?.text &&
          (movedBlock || before[passed + shift]?.text !== before[passed]?.text);
        const promptStayed = passed !== null && startsWithRows(after, before.slice(0, passed + 1));
        stationary = !displaced && (promptStayed || (stationary && !shift));
        if (stationary) {
          // On colored prompts, blank rows can continue a message without revealing a shift.
          promptRows =
            !shift && visible.at(-1)?.background != null
              ? appendContinuation(visible, promptRows, history.messageMark)
              : after;
        } else {
          const { fresh, restored } = overlap
            ? { fresh: visible.slice(0, shift) }
            : await newPromptRows(screen, history, after, before, spacer, signal, page === 0);
          if (restored) {
            next = restored;
            promptRows = restored;
            passed = null;
          } else {
            promptRows = appendContinuation(fresh, promptRows, history.messageMark);
            passed = displaced && passed !== null ? passed + shift : null;
          }
        }
      }
    } else {
      if (phase === 'task' && !stationary) {
        const visible = codexPage(rows);
        const overlap = overlapSize(visible, next);
        launchStart = Math.max(-1, launchStart - (visible.length - overlap));
        blankAbove = !visible.at(-1 - overlap)?.text.trim();
      }
      promptRows = next;
      if (passed !== null) {
        passed += movedDown(rows, next, history);
        if (passed >= next.length) passed = null;
      }
    }
    still = stationary ? still + 1 : 0;
    rows = next;
  }
}

function launchShift(
  older: ScreenRow[],
  newer: ScreenRow[],
  history: TerminalHistory,
  bottom?: ScreenRow[],
) {
  const page = codexPage(older);
  const next = codexPage(newer);
  if (page.length > next.length && next.length) {
    const offset = page.findIndex((_, y) => y > 0 && startsWithRows(page.slice(y), next));
    if (offset > 0) return offset;
  }
  if (page.length === next.length && startsWithRows(page, next)) {
    if (bottom && startsWithRows(codexPage(bottom).slice(-page.length), page)) return 0;
    return repeatedBlockSize(page);
  }
  const shift = movedDown(newer, older, history);
  if (shift || sameTop(older, newer)) return shift;
  return page.length - overlapSize(page, newer);
}

async function readLaunchTask(
  screen: HistoryScreen,
  history: TerminalHistory,
  wanted: Wanted,
  heading: number,
  rows: ScreenRow[],
  bottom: ScreenRow[],
  signal: AbortSignal,
): Promise<JumpResult> {
  // Keep only rows that left the screen. The next draw supplies the overlap and any new text.
  const above: ScreenRow[] = [];
  let still = 0;
  let found = false;
  const headingRows = taskEnd(rows, heading, history) - heading + 1;
  let row = heading;
  let previousEnd: number | undefined;
  for (let step = 0; step < MAX_PAGES; step++) {
    if (signal.aborted) return 'stopped';
    if (!found) {
      const collected = [...above, ...rows];
      const task = launchMessageAt(collected, heading, history);
      if (!task) break;
      // A fixed footer can hide more lines. A real boundary moves with the task.
      const ended =
        still >= STILL ||
        task.end <= above.length ||
        (task.end < collected.length && task.end === previousEnd && still === 0);
      previousEnd = task.end < collected.length ? task.end : undefined;
      found = fits(task.text, wanted) && (!wanted.whole || ended);
      if (!found && (ended || !wanted.start.startsWith(task.text))) break;
      if (found) still = 0;
    }
    // When the heading fills the pane, leave the first line of the verified task visible.
    const showText = found && rows.length <= headingRows;
    const target = showText ? row + headingRows : row;
    if (showText && target >= 0 && target < rows.length) return 'found';
    if (found && !showText && row >= 0) {
      if (taskEnd(rows, row, history) < 0) break;
      return moveNearTop(screen, history, wanted, row, rows, signal);
    }
    if (still >= STILL) break;
    const up = found && target < 0;
    const next = conversation(await screen.send(up ? history.up : history.down), history);
    const shift = up ? launchShift(next, rows, history) : launchShift(rows, next, history, bottom);
    if (!found) above.push(...rows.slice(0, shift));
    row += up ? shift : -shift;
    still = shift === 0 ? still + 1 : 0;
    rows = next;
  }
  if (signal.aborted) return 'stopped';
  await screen.send(history.toEnd);
  return 'missing';
}

function stillMatches(
  rows: ScreenRow[],
  row: number,
  history: TerminalHistory,
  wanted: Wanted,
  first: string,
) {
  if (!history.launchTask) return matches(rows, history, wanted).includes(row);
  if (rows[row]?.text !== first) return false;
  const message = messageAt(rows, row, history.messageMark);
  if (fits(message.text, wanted)) return true;
  if (!wanted.start.startsWith(message.text)) return false;
  // A verified prompt can still extend below the viewport while moving toward the top.
  const content = codexContent(rows);
  return message.end >= content.rows.length - Number(content.spacer);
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
  let target = NEAR_TOP;
  if (history.launchTask) {
    const visible = codexPage(rows);
    const task = launchMessageAt(visible, row, history);
    const message = task ?? messageAt(visible, row, history.messageMark);
    if (!fits(message.text, wanted)) target = Math.min(NEAR_TOP, Math.floor(visible.length / 3));
  }
  while (row > target && still < STILL) {
    if (signal.aborted) return 'stopped';
    const next = conversation(await screen.send(history.down), history);
    // Another message with the same text can be on the screen, so follow the rows.
    const now = row - movedDown(next, rows, history);
    const task = taskEnd(rows, row, history) >= 0;
    if (
      now < (history.launchTask ? 0 : 1) ||
      (task
        ? taskEnd(next, now, history) < 0
        : !stillMatches(next, now, history, wanted, rows[row]!.text))
    ) {
      if (signal.aborted) return 'stopped';
      const restored = conversation(await screen.send(history.up), history);
      if (history.launchTask && !signal.aborted) {
        const back = now + movedDown(next, restored, history);
        if (restored[back]?.text !== rows[row]?.text) {
          await screen.send(history.toEnd);
          return 'missing';
        }
      }
      break;
    }
    still = now === row ? still + 1 : 0;
    row = now;
    rows = next;
  }
  return signal.aborted ? 'stopped' : 'found';
}
