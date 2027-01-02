import type { LiveScreen } from '../pty/scrollback.ts';

type Question = { title: string; options: string[] };

const compact = (value: string) => value.trim().replace(/\s+/g, ' ');

const queueRow = (lines: string[]) =>
  lines.findLastIndex((line) => line.trim() === '• Queued follow-up inputs');

export function foldedQuestionCount(lines: string[], queue = queueRow(lines)) {
  if (queue < 0 || lines[queue + 2]?.trim() !== 'shift+← to answer') return 0;
  return Number(lines[queue + 1]?.trim().match(/^\? (\d+) questions?$/)?.[1] ?? 0);
}

export function menuDrawnAfter(screen: LiveScreen | 'redrawing' | null, output: number) {
  if (!screen || screen === 'redrawing') return false;
  const { lines, printed } = screen;
  const queue = queueRow(lines);
  const fresh = (row: number) => (printed[row] ?? 0) > output;
  if (foldedQuestionCount(lines, queue)) return fresh(queue + 1);
  const footer = lines.findLastIndex((line) => line.includes('^] skip'));
  if (queue < 0 || footer <= queue)
    return (
      !!codexFocus(screen) &&
      screen.highlighted.some((row) => row > queue && lines[row]?.startsWith('  › ') && fresh(row))
    );
  for (let row = queue + 1; row < footer; row++) {
    if (fresh(row) && lines[row]?.trim()) return true;
  }
  return false;
}

/** A clipped menu still takes keystrokes, even when it cannot identify a choice. */
export function codexFocus(screen: LiveScreen | null) {
  if (!screen) return null;
  const { lines } = screen;
  const queue = queueRow(lines);
  const footer = lines.findLast((line) => !!line.trim()) ?? '';
  if (queue < 0)
    return /\^\] skip|shift\+→ (main prompt|prev question)/.test(footer) ? 'unknown' : null;
  if (foldedQuestionCount(lines, queue)) return 'prompt';
  if (!footer.includes('^] skip'))
    return screen.highlighted.some((row) => row > queue && lines[row]?.trim().startsWith('› '))
      ? 'unknown'
      : null;
  const first = lines.slice(queue + 1).find((line) => !!line.trim());
  const position = first?.trim().match(/^(\d+) of (\d+)$/);
  return position
    ? { index: Number(position[1]) - 1, count: Number(position[2]) }
    : { index: 0, count: 1 };
}

/** A null selection means the owner can open the queue, but cannot select a number yet. */
export function codexMenu(
  screen: LiveScreen | 'redrawing' | null,
  questions: readonly Question[],
): { index: number; selected: number | null } | null {
  if (!screen || screen === 'redrawing' || !questions.length) return null;
  const { lines, cursorX, cursorY, highlighted } = screen;
  const queue = queueRow(lines);
  if (queue < 0) return null;
  const count = foldedQuestionCount(lines, queue);
  if (count) {
    const background = screen.rowBackground[cursorY];
    const framed = [-1, 1].every((offset) => /^─+$/.test(lines[cursorY + offset] ?? ''));
    const shaded =
      background !== undefined &&
      [-1, 1].every(
        (offset) =>
          screen.rowBackground[cursorY + offset] === background && !lines[cursorY + offset]?.trim(),
      );
    if (
      count !== questions.length ||
      questions.slice(1).some((q) => compact(q.title) === compact(questions[0]!.title)) ||
      cursorX !== 2 ||
      cursorY !== queue + 5 ||
      !lines[cursorY]?.startsWith('› ') ||
      (!framed && !shaded)
    )
      return null;
    return { index: 0, selected: null };
  }

  const footer = lines.findLastIndex((line) => !!line.trim());
  const title: string[] = [];
  const labels: string[] = [];
  let selected = -1;
  for (let row = queue + 1; row < footer; row++) {
    const text = lines[row]!.trimEnd();
    if (!text) continue;
    const choice = /^ {2}(› | {2})(\d+)\. (.+)$/.exec(text);
    if (choice) {
      if (Number(choice[2]) !== labels.length + 1) return null;
      if (choice[1] === '› ') {
        if (selected !== -1 || !highlighted.includes(row)) return null;
        selected = labels.length;
      }
      labels.push(choice[3]!);
    } else if (labels.length) {
      if (!text.startsWith('       ')) return null;
      labels[labels.length - 1] += ' ' + text.trim();
    } else if (title.length || !/^\d+ of \d+$/.test(text.trim())) title.push(text);
  }
  if (labels.pop() !== 'Other' || selected < 0 || selected >= labels.length) return null;
  const name = compact(title.join(' '));
  const index = questions.findIndex((q) => compact(q.title) === name);
  if (index < 0 || questions.findLastIndex((q) => compact(q.title) === name) !== index) return null;
  const back = index === 0 ? 'main prompt' : 'prev question';
  const next = index + 1 < questions.length ? ' shift+← next question' : '';
  if (compact(lines[footer]!) !== 'enter submit ^] skip shift+→ ' + back + next) return null;
  const { options } = questions[index]!;
  if (
    options.length !== labels.length ||
    !options.every((option, i) => compact(option) === compact(labels[i]!))
  )
    return null;
  return { index, selected };
}
