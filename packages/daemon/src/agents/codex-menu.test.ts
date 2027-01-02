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
});
