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

  it('replays a screen switch split at the cut without repeating the retained text', () => {
    const scrollback = new Scrollback(9);
    scrollback.append('old\x1b[?10');
    scrollback.append('49houtput');
    expect(scrollback.replay()).toBe('\x1b[?1049houtput');
    expect(scrollback.text()).toBe('49houtput');
  });

  it('restores only the last mouse protocol and clears modes on terminal reset', () => {
    const scrollback = new Scrollback(6);
    scrollback.append('\x1b[?1000;1006h\x1b[?1003h\noutput');
    expect(scrollback.replay()).toBe('\x1b[?1003h\x1b[?1006houtput');
    scrollback.append('\x1bccleared');
    expect(scrollback.replay()).toBe('leared');
  });

  it('gives the last lines of the screen without escape sequences', () => {
    const scrollback = new Scrollback();
    scrollback.append('\x1b[32mfirst\x1b[0m\r\nsecond\r\n\x1b[1mDo you want to proceed?\x1b[0m');
    expect(scrollback.tail(2)).toBe('second\nDo you want to proceed?');
  });

  it('removes colour, cursor and title sequences', () => {
    expect(stripAnsi('\x1b[1;31mred\x1b[0m \x1b[?25l\x1b]0;title\x07done')).toBe('red done');
  });

  it('keeps error lines searchable after colon-separated colour codes', () => {
    expect(stripAnsi('\x1b[38:5:196merror: \x1b[38:2::255:0:0mfailed\x1b[0m')).toBe(
      'error: failed',
    );
  });

  it('removes character set selections without changing the text between them', () => {
    expect(stripAnsi('\x1b(Berror: failed\x1b(0')).toBe('error: failed');
  });
});
