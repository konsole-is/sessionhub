import type { LiveScreen } from '../pty/scrollback.ts';

type Question = { title: string; options: string[] };

const compact = (value: string) => value.trim().replace(/\s+/g, ' ');

const shortcuts = [
  { skip: '^] skip', shift: 'shift+' },
  { skip: 'ctrl+] skip', shift: 'shift+' },
  { skip: '⌃] skip', shift: '⇧' },
];

const hasSkip = (line: string) => shortcuts.some(({ skip }) => line.includes(skip));

const queueRow = (lines: string[]) =>
  lines.findLastIndex((line) => line.trim() === '• Queued follow-up inputs');

export function foldedQuestionCount(lines: string[], queue = queueRow(lines)) {
  if (queue < 0) return 0;
  const hint = lines[queue + 2]?.trim();
  if (!shortcuts.some(({ shift }) => hint === shift + '← to answer')) return 0;
  return Number(lines[queue + 1]?.trim().match(/^\? (\d+) questions?$/)?.[1] ?? 0);
}

function clippedEditor(
  screen: LiveScreen,
  questions: readonly Question[],
  queue: number,
  editing?: Question,
) {
  const { lines, cursorY, cursorX } = screen;
  const last = lines.findLastIndex((line) => !!line.trim());
  const marker = queue >= 0 && lines[last]?.trim() === '›';
  const row = marker ? last : cursorY;
  const field = lines[row];
  if (row <= queue || !field?.startsWith('  ') || (!marker && cursorX < 2)) return null;
  if (lines.slice(row + 1, last + 1).some((line) => line.trim() && !line.startsWith('  ')))
    return null;
  const before = lines
    .slice(queue + 1, row)
    .map(compact)
    .filter(Boolean);
  if (/^\d+ of \d+$/.test(before[0] ?? '')) before.shift();
  if (editing && queue < 0 && !lines[0]?.trim() && !lines.at(-1)?.trim()) {
    const other = field.startsWith(`  › ${editing.options.length + 1}. `);
    const title = before.join(' ');
    if (
      (!editing.options.length || other) &&
      (title || lines.length === 3) &&
      compact(editing.title).startsWith(title)
    )
      return { row, focus: 'unknown' as const };
  }
  const matches = (q: Question) => {
    if (q.options.length) return false;
    let remaining = compact(q.title);
    for (const line of before) {
      if (remaining === line) return true;
      if (!remaining.startsWith(line + ' ')) return false;
      remaining = remaining.slice(line.length + 1);
    }
    return false;
  };
  const index = questions.findIndex(matches);
  if (index >= 0) {
    const title = compact(questions[index]!.title);
    const ambiguous = questions.some(
      (q, i) => i !== index && (compact(q.title).startsWith(title) || matches(q)),
    );
    if (!ambiguous) return { row, focus: { index, count: questions.length } };
  }
  if (index >= 0 || (cursorX === 2 && field.trim() === 'Type your answer'))
    return { row, focus: 'unknown' as const };
  return null;
}

export function menuDrawnAfter(
  screen: LiveScreen | 'redrawing' | null,
  output: number,
  questions: readonly Question[] = [],
) {
  if (!screen || screen === 'redrawing') return false;
  const { lines, printed } = screen;
  const queue = queueRow(lines);
  const fresh = (row: number) => (printed[row] ?? 0) > output;
  if (foldedQuestionCount(lines, queue)) return fresh(queue + 1);
  const footer = lines.findLastIndex(hasSkip);
  if (queue < 0 || footer <= queue) {
    const editor = clippedEditor(screen, questions, queue);
    if (editor) return fresh(editor.row);
    return (
      !!codexFocus(screen) &&
      screen.highlighted.some((row) => row > queue && lines[row]?.startsWith('  › ') && fresh(row))
    );
  }
  for (let row = queue + 1; row < footer; row++) {
    if (fresh(row) && lines[row]?.trim()) return true;
  }
  return false;
}

/** A clipped menu still takes keystrokes, even when it cannot identify a choice. */
export function codexFocus(
  screen: LiveScreen | null,
  questions: readonly Question[] = [],
  editing?: Question,
) {
  if (!screen) return null;
  const { lines } = screen;
  const queue = queueRow(lines);
  const footer = lines.findLast((line) => !!line.trim()) ?? '';
  if (foldedQuestionCount(lines, queue)) return 'prompt';
  const skip = hasSkip(footer);
  if (!skip) {
    const editor = clippedEditor(screen, questions, queue, editing);
    if (editor) return editor.focus;
  }
  if (queue < 0) {
    const back = shortcuts.some(
      ({ shift }) =>
        footer.includes(shift + '→ main prompt') || footer.includes(shift + '→ prev question'),
    );
    return skip || back ? 'unknown' : null;
  }
  if (!skip)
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
  const hints = compact(lines[footer]!);
  const matches = shortcuts.some(({ skip, shift }) => {
    const next = index + 1 < questions.length ? ' ' + shift + '← next question' : '';
    return hints === `enter submit ${skip} ${shift}→ ${back}${next}`;
  });
  if (!matches) return null;
  const { options } = questions[index]!;
  if (
    options.length !== labels.length ||
    !options.every((option, i) => compact(option) === compact(labels[i]!))
  )
    return null;
  return { index, selected };
}
