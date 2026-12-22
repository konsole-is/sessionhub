import { describe, expect, it } from 'vitest';
import { Scrollback, stripAnsi } from './scrollback.ts';

describe('Scrollback', () => {
  it('compresses older output losslessly and keeps the original cuts on eviction', async () => {
    const scrollback = new Scrollback(210_000);
    const first = '\x1b[?1049h' + '𐐷'.repeat(20_000);
    const second = 'c'.repeat(40_000);
    const last = 'd'.repeat(120_000);
    for (const data of [first, second, last]) scrollback.append(data);
    expect(await scrollback.compressOlder()).toBeGreaterThan(32_000);
    expect(scrollback.text()).toBe(first + second + last);
    scrollback.append('z'.repeat(21_000));
    expect(scrollback.replay()).toBe('\x1b[?1049h' + second + last + 'z'.repeat(21_000));
    expect(scrollback.end).toBe(first.length + second.length + last.length + 21_000);
  });

  it('takes an immutable snapshot with bounded pages and does not split a surrogate pair', () => {
    const scrollback = new Scrollback(300_000);
    const text = 'x'.repeat(98_303) + '😀' + 'a'.repeat(180_000);
    scrollback.append(text);
    const snapshot = scrollback.pages();
    scrollback.append('next'.repeat(60_000));
    const pages = [...snapshot];
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((page) => page.length <= 98_304 && page.isWellFormed())).toBe(true);
    expect(pages.join('')).toBe(text);
  });

  it('reads recent lines across blocks and a multiline terminal title', async () => {
    const scrollback = new Scrollback();
    scrollback.append('first\n' + 'a'.repeat(70_000) + '\nscreen\x1b]title\n');
    scrollback.append('extra\ntext\x07 end\r\nlast');
    await scrollback.compressOlder();
    expect(scrollback.tail(2)).toBe('screen end\nlast');
    expect(scrollback.tail(1)).toBe('last');
  });

  it('counts only visible newlines when a title spans several lines in the last block', () => {
    const scrollback = new Scrollback();
    scrollback.append('x'.repeat(70_000) + '\nfirst\n');
    scrollback.append('before\x1b]title\nmore\ntext\x07after');
    expect(scrollback.tail(2)).toBe('first\nbeforeafter');
  });

  it('keeps new output when history rolls over during compression', async () => {
    const scrollback = new Scrollback(150_000);
    scrollback.append('a'.repeat(80_000));
    scrollback.append('b'.repeat(70_000));
    const packing = scrollback.compressOlder();
    scrollback.append('c'.repeat(65_000));
    await packing;
    expect(scrollback.text()).toBe('b'.repeat(70_000) + 'c'.repeat(65_000));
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
});
