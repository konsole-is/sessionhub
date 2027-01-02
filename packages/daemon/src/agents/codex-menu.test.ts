import { describe, it, expect } from 'vitest';
import { Scrollback } from '../pty/scrollback.ts';
import { codexFocus, codexMenu, menuDrawnAfter } from './codex-menu.ts';

const question = { title: 'What should we build?', options: ['A house', 'A boat'] };
const queue = '• Queued follow-up inputs';
const footer = '  enter submit   ^] skip   shift+→ main prompt';
const choices = [
  '  What should we',
  '  build?',
  '',
  '\x1b[7m  › 1. A house\x1b[0m',
  '    2. A boat',
  '    3. Other',
  '',
  footer,
];

async function screen(lines: string[], after = '') {
  const history = new Scrollback();
  history.append('\x1b[?1049h' + lines.join('\r\n') + after);
  await history.latest();
  return history.liveScreen();
}

describe('Codex question menu', () => {
  it('distinguishes a clipped answer field from the main prompt and quoted text', async () => {
    const questions = [{ title: 'Which site?', options: [] }];
    const view = await screen(['', '  Which site?', '  Type your answer', ''], '\x1b[3;3H');
    if (!view || view === 'redrawing') throw Error('Missing terminal screen');
    expect(codexFocus(view, questions)).toEqual({ index: 0, count: 1 });
    expect(codexMenu(view, questions)).toBeNull();
    const clipped = { ...view, lines: [queue, '', '  Which site?', '', '  ›'] };
    expect(codexFocus(clipped, questions)).toEqual({ index: 0, count: 1 });
    const prompt = {
      ...view,
      lines: [...view.lines, '› Ask anything'],
      cursorY: view.lines.length,
    };
    expect(codexFocus(prompt, questions)).toBeNull();
    expect(codexFocus({ ...view, lines: ['', '  Which site?', '› draft'] }, questions)).toBeNull();
  });

  it('tracks a wrapped free-text title and draft with the cursor on either draft row', async () => {
    const questions = [{ title: 'Which site should we use?', options: [] }];
    const lines = ['', '  Which site', '  should we use?', '  answer on', '  two rows', ''];
    const view = await screen(lines, '\x1b[5;11H');
    if (!view || view === 'redrawing') throw Error('Missing terminal screen');
    for (const cursorY of [3, 4]) {
      const editor = { ...view, cursorY };
      expect(codexFocus(editor, questions)).toEqual({ index: 0, count: 1 });
      expect(codexMenu(editor, questions)).toBeNull();
    }
    expect(codexFocus({ ...view, lines: [...lines, '› Main prompt'] }, questions)).toBeNull();
  });

  it('treats a clipped title shared by two questions as ambiguous in either order', async () => {
    const short = { title: 'Which site', options: [] };
    const long = { title: 'Which site should we use?', options: [] };
    const view = await screen(['', '  Which site', '  Type your answer', ''], '\x1b[3;3H');
    if (!view || view === 'redrawing') throw Error('Missing terminal screen');
    expect(codexFocus(view, [short, long])).toBe('unknown');
    expect(codexFocus(view, [long, short])).toBe('unknown');
    const wrapped = {
      ...view,
      lines: ['', '  Which site', '  should we use?', '  draft', ''],
      cursorY: 3,
    };
    expect(codexFocus(wrapped, [long, short])).toBe('unknown');
    const full = { ...view, lines: ['', '  Which site should we use?', '  Type your answer', ''] };
    expect(codexFocus(full, [short, long])).toEqual({ index: 1, count: 2 });
  });

  it('does not infer an editor from quoted text or a draft alone', async () => {
    const active = { title: 'Which site?', options: [] };
    const view = await screen(
      ['', '  Which site? was the question', '  a draft', ''],
      '\x1b[3;10H',
    );
    if (!view || view === 'redrawing') throw Error('Missing terminal screen');
    expect(codexFocus(view, [active], active)).toBeNull();
    const draft = { ...view, lines: ['', '  a draft', ''], cursorY: 1 };
    expect(codexFocus(draft, [active])).toBeNull();
    expect(codexFocus(draft, [active], active)).toBe('unknown');
    expect(codexFocus({ ...draft, lines: ['', '› a draft', ''] }, [active], active)).toBeNull();
  });

  it('matches a wrapped title and every choice on the live screen', async () => {
    const view = await screen([queue, '', ...choices]);
    expect(codexMenu(view, [question])).toEqual({ index: 0, selected: 0 });
    expect(codexMenu(view, [{ ...question, options: ['A boat', 'A house'] }])).toBeNull();
    expect(codexMenu(view, [question, question])).toBeNull();
  });

  it.each([
    ['macOS', '  enter submit   ⌃] skip   ⇧→ main prompt'],
    ['Windows', '  enter submit   ctrl+] skip   shift+→ main prompt'.padEnd(120)],
  ])(
    'recognizes the %s menu and its redraw without relying on a fresh highlight',
    async (_, hint) => {
      const view = await screen([queue, '', ...choices.slice(0, -1), hint]);
      if (!view || view === 'redrawing') throw Error('Missing terminal screen');
      expect(codexFocus(view)).toEqual({ index: 0, count: 1 });
      expect(codexMenu(view, [question])).toEqual({ index: 0, selected: 0 });
      expect(codexMenu({ ...view, highlighted: [] }, [question])).toBeNull();
      expect(codexFocus({ ...view, lines: [hint] })).toBe('unknown');
      const titleRedrawn = { ...view, printed: [0, 0, 2] };
      expect(menuDrawnAfter(titleRedrawn, 1)).toBe(true);
      expect(menuDrawnAfter(titleRedrawn, 2)).toBe(false);
    },
  );

  it('recognizes a folded macOS queue and both directions on the middle question', async () => {
    const batch = [{ title: 'First?', options: [] }, question, { title: 'Last?', options: [] }];
    const folded = await screen(
      [
        queue,
        '  ? 3 questions',
        '    ⇧← to answer',
        '',
        '──────────',
        '› Ask anything',
        '──────────',
      ],
      '\x1b[6;3H',
    );
    if (!folded || folded === 'redrawing') throw Error('Missing terminal screen');
    expect(codexFocus(folded)).toBe('prompt');
    expect(codexMenu(folded, batch)).toEqual({ index: 0, selected: null });
    const middle = [queue, '  2 of 3', ...choices.slice(0, -1)];
    const hints = '  enter submit   ⌃] skip   ⇧→ prev question   ⇧← next question';
    expect(codexMenu(await screen([...middle, hints]), batch)).toEqual({ index: 1, selected: 0 });
    expect(codexMenu(await screen([...middle, hints.replace('⇧←', 'shift+←')]), batch)).toBeNull();
    expect(
      codexMenu(await screen([...middle, hints.replace('prev question', 'main prompt')]), batch),
    ).toBeNull();
  });

  it('requires an active selection, the full menu and a unique title', async () => {
    for (const lines of [
      choices,
      [queue, ...choices.slice(0, -3), footer],
      [queue, ...choices.map((s) => s.replaceAll('\x1b', ''))],
      [queue, ...choices, 'Allow this command?'],
    ])
      expect(codexMenu(await screen(lines), [question])).toBeNull();
    expect(codexMenu(await screen([queue, ...choices], '\x1b[2J'), [question])).toBeNull();
    expect(codexMenu(await screen([queue, ...choices], '\x1b[?1049l'), [question])).toBeNull();
  });

  it('hides the old menu until Codex finishes a synchronized redraw', async () => {
    const history = new Scrollback();
    history.append('\x1b[?1049h' + [queue, '', ...choices].join('\r\n') + '\x1b[?2026h');
    await history.latest();
    expect(history.liveScreen()).toBe('redrawing');
    history.append('\x1b[?2026l');
    await history.latest();
    expect(codexMenu(history.liveScreen(), [question])).toEqual({ index: 0, selected: 0 });
  });

  it('distinguishes a folded queue with an untouched prompt from an active menu', async () => {
    const lines = [
      queue,
      '  ? 1 question',
      '    shift+← to answer',
      '',
      '──────────',
      '› Ask anything',
      '──────────',
    ];
    const view = await screen(lines, '\x1b[6;3H');
    expect(codexMenu(view, [question])).toEqual({ index: 0, selected: null });
    expect(codexMenu(view, [question, question])).toBeNull();
    expect(codexMenu(await screen(lines, '\x1b[6;8H'), [question])).toBeNull();
  });

  it('recognizes the shaded main prompt only when both padding rows are intact', async () => {
    const pad = (s: string) => '\x1b[38;2;255;255;255;48;2;30;30;30m' + s.padEnd(120) + '\x1b[0m';
    const lines = [
      queue,
      '  ? 1 question',
      '    shift+← to answer',
      '',
      pad(''),
      pad('› Ask anything'),
      pad(''),
    ];
    expect(codexMenu(await screen(lines, '\x1b[6;3H'), [question])).toEqual({
      index: 0,
      selected: null,
    });
    expect(codexMenu(await screen(lines, '\x1b[6;8H'), [question])).toBeNull();
    expect(codexMenu(await screen(lines.slice(0, -1), '\x1b[6;3H'), [question])).toBeNull();
    expect(
      codexMenu(await screen([...lines.slice(0, -1), pad('Allow?')], '\x1b[6;3H'), [question]),
    ).toBeNull();
  });

  it('recognizes a contrasting truecolor selection on middle and last questions', async () => {
    const other = { title: 'What next?', options: ['A', 'B'] };
    for (const count of [2, 3]) {
      const batch = count === 2 ? [other, question] : [other, question, other];
      const draw = (background: string) =>
        screen([
          queue,
          '  2 of ' + count,
          '  What should we build?',
          '',
          '\x1b[48;2;30;30;30m  \x1b[1;38;2;0;0;46;48;2;' + background + 'm› 1. A house\x1b[0m',
          '    2. A boat'.padEnd(120),
          '    3. Other'.padEnd(120),
          '',
          '  enter submit   ^] skip   shift+→ prev question' +
            (count === 3 ? '   shift+← next question' : ''),
        ]);
      expect(codexMenu(await draw('99;168;248'), batch)).toEqual({ index: 1, selected: 0 });
      expect(codexMenu(await draw('30;30;30'), batch)).toBeNull();
    }
  });

  it('rejects navigation hints left over from a different question', async () => {
    const previous = footer.replace('main prompt', 'prev question');
    const view = await screen([queue, ...choices.slice(0, -1), previous]);
    expect(codexMenu(view, [question])).toBeNull();
    const last = await screen([queue, '  2 of 2', ...choices]);
    expect(codexMenu(last, [{ title: 'First?', options: [] }, question])).toBeNull();
  });
});
