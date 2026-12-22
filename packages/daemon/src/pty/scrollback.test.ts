import xterm from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { Scrollback, stripAnsi } from './scrollback.ts';

async function replay(scrollback: Scrollback, cols = 10, extra = '') {
  const terminal = new xterm.Terminal({ cols, rows: 5, allowProposedApi: true });
  const data = await scrollback.replay();
  await new Promise<void>((resolve) => terminal.write(data + extra, resolve));
  return terminal;
}

describe('Scrollback', () => {
  it('wraps the next character when the last saved edit filled the row', async () => {
    const scrollback = new Scrollback(25, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[2;1H› 12345678');
    scrollback.append('9\x1b[Hworking');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› 12345678');
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('9');
    terminal.dispose();
  });

  it('keeps a clickable link on a resized screen', async () => {
    const scrollback = new Scrollback(50, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[2;1H› prompt' + '\x1b[H'.repeat(10));
    const link = '\x1b]8;;https://x.co\x07link\x1b]8;;\x07';
    scrollback.append('\x1b[3;1H' + link + ' after');
    scrollback.resize(11, 5);
    expect(await scrollback.replay()).toContain(link);
    const terminal = await replay(scrollback, 11);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('link after');
    terminal.dispose();
  });

  it('resumes typing at the exact column above a full-width footer', async () => {
    const scrollback = new Scrollback(8, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[3;1H› prompt\x1b[4;1H1234567890\x1b[3;3H');
    scrollback.append('\x1b[0m\x1b[0m');
    const terminal = await replay(scrollback, 10, '!');
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› !rompt');
    terminal.dispose();
  });

  it.each([30, 8])(
    'keeps the cursor hidden and scrolls only within the active region with a limit of %i',
    async (limit) => {
      const scrollback = new Scrollback(limit, { cols: 10, rows: 5, pause() {}, resume() {} });
      scrollback.append('\x1b[?1049h\x1b[2;1H› prompt');
      scrollback.append('\x1b[?25l\x1b[3;5r\x1b[5;1Hnext');
      scrollback.append('\x1b[0m\x1b[0m');
      const terminal = await replay(scrollback, 10, '\r\n!');
      expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› prompt');
      expect(await scrollback.replay()).toContain('\x1b[?25l');
      terminal.dispose();
    },
  );

  it('keeps link targets and finishes a link split across the attach', async () => {
    const scrollback = new Scrollback(64);
    scrollback.append('\x1b[?1049h' + ' '.repeat(64));
    const links = '\x1b]8;;https://x.co\x07link\x1b]8;;\x07\x1b]8;;https://y';
    scrollback.append(links);
    expect(await scrollback.replay()).toContain(links);
  });

  it('applies earlier edits at the width they were drawn for', async () => {
    const scrollback = new Scrollback(25, { cols: 20, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[3;1H› prompt');
    scrollback.append('\x1b[2;1Hworking at my desk');
    scrollback.resize(10, 5);
    scrollback.append('\x1b[Hupdate'.repeat(4));
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it('keeps long edits off the prompt when the agent disables wrapping', async () => {
    const scrollback = new Scrollback(20, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[?7l\x1b[2;1H› prompt\x1b[H');
    scrollback.append('123456789012345');
    const terminal = await replay(scrollback, 10, 'more');
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it('keeps the active text color off earlier rows', async () => {
    const scrollback = new Scrollback(16);
    scrollback.append('\x1b[?1049h› prompt\x1b[2;1H\x1b[38;5;201mprocessing');
    scrollback.append('\x1b[3;1Hnext');
    const terminal = await replay(scrollback, 120, '!');
    expect(terminal.buffer.active.getLine(0)?.getCell(0)?.isFgDefault()).toBeTruthy();
    expect(terminal.buffer.active.getLine(2)?.getCell(4)?.getFgColor()).toBe(201);
    terminal.dispose();
  });

  it('keeps all output below the limit', () => {
    const scrollback = new Scrollback(100);
    scrollback.append('one ');
    scrollback.append('two');
    expect(scrollback.text()).toBe('one two');
  });

  it('drops the oldest output past the limit and keeps the newest', () => {
    const scrollback = new Scrollback(10);
    scrollback.append('aaaaaaaa');
    scrollback.append('bbbbbbbb');
    expect(scrollback.text()).toBe('bbbbbbbb');
    scrollback.append('c'.repeat(25));
    expect(scrollback.text()).toBe('c'.repeat(10));
  });

  it('starts at a line start after it drops output, not inside an escape sequence', () => {
    const scrollback = new Scrollback(20);
    scrollback.append('\x1b[38;5;196mred line\r\n');
    scrollback.append('next\r\nlast');
    expect(scrollback.text()).toBe('next\r\nlast');
    scrollback.append('\x1b[38;5;196m' + 'x'.repeat(10) + '\r\nshort');
    expect(scrollback.text()).toBe('short');
  });

  it('keeps whole chunks as they are when it drops older chunks', () => {
    const scrollback = new Scrollback(20);
    scrollback.append('a'.repeat(15));
    scrollback.append('one\r\ntwo');
    scrollback.append('three\r\n');
    expect(scrollback.text()).toBe('one\r\ntwothree\r\n');
  });

  it('replays a screen switch split at the cut without repeating the retained text', async () => {
    const scrollback = new Scrollback(9);
    scrollback.append('old\x1b[?10');
    scrollback.append('49houtput');
    expect(await scrollback.replay()).toBe('\x1b[?1049houtput');
    expect(scrollback.text()).toBe('49houtput');
  });

  it('keeps successive snapshots separate across a resize and a split cursor move', async () => {
    const scrollback = new Scrollback(20);
    scrollback.append('\x1b[?1049h\x1b[3;1H› old\x1b[3;');
    scrollback.append('3Hnew');
    const before = scrollback.replay();
    scrollback.resize(155, 57);
    scrollback.append('\x1b[54;1H› draft\x1b[3;3Hdone');
    scrollback.append('\x1b[54;8H!');
    const after = scrollback.replay();
    scrollback.append('\x1b[?1049l');
    scrollback.append('back at the shell');
    const terminal = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
    const render = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
    await render(await before);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› new');
    terminal.reset();
    terminal.resize(155, 57);
    await render(await after);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› done');
    expect(terminal.buffer.active.getLine(53)?.translateToString(true)).toBe('› draft!');
    expect(await scrollback.replay()).toBe('back at the shell');
    terminal.dispose();
  });

  it('restores only the last mouse protocol and clears modes on terminal reset', async () => {
    const scrollback = new Scrollback(6);
    scrollback.append('\x1b[?1000;1006h\x1b[?1003h\noutput');
    expect(await scrollback.replay()).toBe('\x1b[?1003h\x1b[?1006houtput');
    scrollback.append('\x1bccleared');
    expect(await scrollback.replay()).toBe('leared');
  });

  it('resumes the output stream once a large burst of full-screen edits drains', async () => {
    const events: string[] = [];
    const scrollback = new Scrollback(20, {
      cols: 80,
      rows: 24,
      pause: () => events.push('pause'),
      resume: () => events.push('resume'),
    });
    scrollback.append('\x1b[?1049h' + '\x1b[Hedit'.repeat(160_000));
    scrollback.append('\x1b[Hdone');
    await scrollback.replay();
    expect(events).toEqual(['pause', 'resume']);
  });

  it('gives the last lines of the screen without escape sequences', () => {
    const scrollback = new Scrollback();
    scrollback.append('\x1b[32mfirst\x1b[0m\r\nsecond\r\n\x1b[1mDo you want to proceed?\x1b[0m');
    expect(scrollback.tail(2)).toBe('second\nDo you want to proceed?');
  });

  it('removes colour, cursor and title sequences', () => {
    expect(stripAnsi('\x1b[1;31mred\x1b[0m \x1b[?25l\x1b]0;title\x07done')).toBe('red done');
  });
});
