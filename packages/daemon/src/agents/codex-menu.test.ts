import { describe, it, expect } from 'vitest';
import { Scrollback } from '../pty/scrollback.ts';
import { codexMenu } from './codex-menu.ts';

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
  it('matches a wrapped title and every choice on the live screen', async () => {
    const view = await screen([queue, '', ...choices]);
    expect(codexMenu(view, [question])).toEqual({ index: 0, selected: 0 });
    expect(codexMenu(view, [{ ...question, options: ['A boat', 'A house'] }])).toBeNull();
    expect(codexMenu(view, [question, question])).toBeNull();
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
