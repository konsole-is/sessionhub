import xterm from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { Scrollback, stripAnsi } from './scrollback.ts';

describe('Scrollback', () => {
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
