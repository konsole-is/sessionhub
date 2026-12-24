import xterm from '@xterm/headless';
import { describe, expect, it, vi } from 'vitest';
import { Scrollback, stripAnsi } from './scrollback.ts';
import { boundLinkMarkers } from './screen-links.ts';

const { UnicodeGraphemesAddon } = await import('@xterm/addon-unicode-graphemes');

async function replay(scrollback: Scrollback, cols = 10, extra = '') {
  const terminal = new xterm.Terminal({ cols, rows: 5, allowProposedApi: true });
  terminal.loadAddon(new UnicodeGraphemesAddon());
  const { buffer, sizes } = await scrollback.replay();
  let start = 0;
  const write = (value: string) => new Promise<void>((resolve) => terminal.write(value, resolve));
  for (const { offset, cols, rows } of sizes ?? []) {
    await write(buffer.slice(start, offset));
    terminal.resize(cols, rows);
    start = offset;
  }
  await write(buffer.slice(start) + extra);
  return terminal;
}

describe('Scrollback', () => {
  it('keeps the scroll region and pending wrap on a same-size resize with deep history', async () => {
    const history = new Scrollback();
    history.resize(10, 5);
    const output = 'a'.repeat(21_000) + '\r\n\x1b[2;4r\x1b[4;1H1234567890';
    history.append(output);
    const before = await history.latest();
    history.resize(10, 5);
    const after = await history.latest();
    history.append('!');
    for (const data of [
      output + '!',
      before.buffer + '!',
      after.buffer + '!',
      (await history.latest()).buffer,
    ]) {
      const term = new xterm.Terminal({
        cols: 10,
        rows: 5,
        scrollback: 4096,
        allowProposedApi: true,
      });
      await new Promise<void>((done) => term.write(data, done));
      const screen = term.buffer.normal;
      expect(screen.getLine(screen.baseY + 2)?.translateToString(true)).toBe('1234567890');
      expect(screen.getLine(screen.baseY + 3)?.translateToString(true)).toBe('!');
      expect(screen.cursorX).toBe(1);
      term.dispose();
    }
  });

  it('keeps every line when a resize expands the recent rows past the buffer limit', async () => {
    const history = new Scrollback();
    history.resize(240, 32);
    const labels = Array.from({ length: 349 }, (_, i) => 'row' + i.toString().padStart(3, '0'));
    history.append(labels.map((label) => label.padEnd(230, '.') + '\r\n').join('') + 'prompt');
    history.resize(10, 32);
    let { buffer, older } = await history.latest();
    while (older) {
      const page = history.older(older);
      buffer = page.buffer + buffer;
      older = page.older;
    }
    expect(buffer.match(/row\d{3}/g)).toEqual(labels);
  });

  it('disposes hyperlink markers before a terminal reset replaces their buffer', async () => {
    const term = new xterm.Terminal({ allowProposedApi: true });
    boundLinkMarkers(term);
    const write = (value: string) => new Promise<void>((done) => term.write(value, done));
    await write('\x1b]8;;https://example.com/\x07link\x1b]8;;\x07');
    const marker = term.markers[0]!;
    expect(marker.isDisposed).toBe(false);
    await write('\x1bc');
    expect(marker.isDisposed).toBe(true);
    term.dispose();
  });

  it.each(['\x9c', '\x18', '\x1a'])('keeps output after a title ends (case %#)', async (end) => {
    const history = new Scrollback();
    history.append('\x1b]0;title' + end + 'line\r\n'.repeat(1600) + 'prompt');
    expect((await history.latest()).buffer).toContain('prompt');
  });

  it.each([
    [10, 90, 457],
    [24, 150, 383],
  ])(
    'keeps the prompt on the bottom row when a pane grows from %i to %i rows after archiving',
    async (initialRows, rows, lines) => {
      const history = new Scrollback();
      history.resize(120, initialRows);
      history.append('line\r\n'.repeat(lines) + 'prompt');
      const initial = await history.latest();
      expect(initial.older).toBeDefined();
      history.resize(120, rows);
      const { buffer } = await history.latest();
      const term = new xterm.Terminal({ cols: 120, rows, allowProposedApi: true });
      await new Promise<void>((done) => term.write(buffer, done));
      expect(term.buffer.normal.cursorY).toBe(rows - 1);
      expect(
        term.buffer.normal.getLine(term.buffer.normal.baseY + rows - 1)?.translateToString(true),
      ).toBe('prompt');
      term.dispose();
    },
  );

  it.each(['', '?'])('continues after an erase at the bottom right (case %#)', async (prefix) => {
    const history = new Scrollback();
    history.resize(12, 5);
    history.append('first\x1b[5;12H!\x1b[' + prefix + '1J');
    history.append('\x1b[Hnext');
    const { buffer } = await history.latest();
    expect(buffer).toContain('next');
    expect(buffer).not.toContain('first');
  });

  it('keeps the normal scroll region when leaving a full-screen application', async () => {
    const history = new Scrollback();
    history.resize(12, 5);
    history.append('\x1b[5;1Hfooter\x1b[1;4r\x1b[4;1Hprompt\x1b[?1049h\x1b[Happ');
    const { buffer } = await history.latest();
    const term = new xterm.Terminal({ cols: 12, rows: 5, allowProposedApi: true });
    await new Promise<void>((done) => term.write(buffer + '\x1b[?1049l\r\nnext', done));
    const { normal } = term.buffer;
    expect(normal.getLine(normal.baseY + 4)?.translateToString(true)).toBe('footer');
    expect(normal.getLine(normal.baseY + 3)?.translateToString(true)).toBe('next');
    term.dispose();
  });

  it('discards older rows on a private erase-scrollback command', async () => {
    const history = new Scrollback();
    history.append('secret\r\n'.repeat(388));
    const { older } = await history.latest();
    expect(older).toBeDefined();
    history.append('\x1b[?3J');
    expect((await history.latest()).older).toBeUndefined();
    expect(history.older(older!).expired).toBe(true);
  });

  it('keeps shell rows under a full-screen application after shrinking', async () => {
    const history = new Scrollback();
    history.resize(20, 5);
    history.append('1234567890123456789\r\nrun now\r\n\x1b[?1049h\x1b[Happ');
    history.resize(10, 5);
    const { buffer, sizes } = await history.latest();
    const term = new xterm.Terminal({ cols: 10, rows: 5, allowProposedApi: true });
    const write = (value: string) => new Promise<void>((done) => term.write(value, done));
    let start = 0;
    for (const { offset, cols, rows } of sizes ?? []) {
      await write(buffer.slice(start, offset));
      term.resize(cols, rows);
      start = offset;
    }
    await write(buffer.slice(start) + '\x1b[?1049l$ ');
    expect(
      Array.from({ length: 4 }, (_, n) => term.buffer.normal.getLine(n)?.translateToString(true)),
    ).toEqual(['1234567890', '123456789', 'run now', '$ ']);
    term.dispose();
  });

  it('fills a wider pane when many recent rows unwrap', async () => {
    const history = new Scrollback();
    history.resize(20, 5);
    for (let i = 0; i < 82; i++) history.append('LINE ' + i + ' ' + '.'.repeat(70) + '\r\n');
    history.append('$ ');
    const snapshot = await history.latest();
    const term = new xterm.Terminal({ cols: 20, rows: 5, allowProposedApi: true });
    await new Promise<void>((done) => term.write(snapshot.buffer, done));
    term.resize(140, 32);
    expect(term.buffer.normal.cursorY).toBe(31);
    expect(term.buffer.normal.getLine(term.buffer.normal.baseY)?.translateToString(true)).toMatch(
      /^LINE 51 /,
    );
    term.dispose();
  });

  it.each([
    ['\x1b(', '0x\x1b(B', '│'],
    ['\x1b(0', 'x\x1b(B', '│'],
    ['\x1bP$q', 'm\x1b\\ok', 'ok'],
  ])('continues a control sequence after attach (case %#)', async (before, after, expected) => {
    const history = new Scrollback();
    history.append('prompt' + before);
    const { buffer } = await history.latest();
    const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
    await new Promise<void>((done) => term.write(buffer + after, done));
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('prompt' + expected);
    term.dispose();
  });

  it('keeps an open link active across the join to live output', async () => {
    const history = new Scrollback();
    const open = '\x1b]8;;https://example.com/\x07';
    history.append(open);
    const { buffer } = await history.latest();
    expect(buffer.endsWith(open)).toBe(true);
  });

  it.each([
    ['\x9d0;', 'hidden\x07right'],
    ['\x90q', '\x07hidden\x9cright'],
    ['\x9f', '\x07hidden\x1b\\right'],
    ['\x9e', '\x07hidden\x9cright'],
    ['\x98', '\x07hidden\x1b\\right'],
    ['x\x1b\x08]0;', 'hidden\x07right'],
    ['x\x1b\x08Pq', '\x07hidden\x1b\\right'],
    ['x\x1b\x08_', '\x07hidden\x9cright'],
    ['x\x1b\x08^', '\x07hidden\x9cright'],
    ['x\x1b\x08X', '\x07hidden\x1b\\right'],
  ] as const)(
    'keeps an unfinished control string hidden across attach and eviction (case %#)',
    async (start, tail) => {
      for (const size of [5, 9000]) {
        const history = new Scrollback(tail.length);
        const prefix = 'left' + start + 'x'.repeat(size);
        history.append(prefix);
        history.append('more');
        const { buffer } = await history.latest();
        expect(buffer.length).toBeLessThan(1024);
        history.append(tail);
        for (const data of [
          prefix + 'more' + tail,
          buffer + tail,
          (await history.latest()).buffer,
        ]) {
          const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
          await new Promise<void>((done) => term.write(data, done));
          expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('leftright');
          expect(term.buffer.normal.cursorX).toBe(9);
          term.dispose();
        }
        const legacy = await replay(history, 120);
        expect(legacy.buffer.normal.getLine(0)?.translateToString(true)).toBe('    right');
        legacy.dispose();
      }
    },
  );

  it.each(['\x1b[', '\x9b'])(
    'applies embedded controls once while CSI is unfinished (case %#)',
    async (csi) => {
      for (const zeros of [0, 9000]) {
        const history = new Scrollback(2);
        history.append('abcd' + csi + '0'.repeat(zeros) + '\x08\x07');
        history.append('2\x7f');
        const { buffer } = await history.latest();
        expect(buffer.length).toBeLessThan(1024);
        const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
        const bell = vi.fn();
        term.onBell(bell);
        const write = (value: string) => new Promise<void>((done) => term.write(value, done));
        await write(buffer);
        expect(bell).not.toHaveBeenCalled();
        expect(term.buffer.normal.cursorX).toBe(3);
        await write('D!');
        expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('a!cd');
        term.reset();
        history.append('D!');
        await write((await history.latest()).buffer);
        expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('a!cd');
        term.dispose();
        const legacy = await replay(history, 120);
        expect(legacy.buffer.normal.getLine(0)?.translateToString(true)).toBe(' !');
        legacy.dispose();
      }
    },
  );

  it.each([
    ['\x1b]', '\x1bP', ''],
    ['\x9d', '\x90', ''],
    ['\x1b]', '\x1bP', '0'.repeat(9000)],
    ['\x1b\x08]', '\x1b\x08P', '0'.repeat(9000)],
    ['\x9d', '\x90', '\x00'.repeat(9000)],
  ] as const)(
    'restores the color and answers once when a string terminator splits (case %#)',
    async (osc, dcs, padding) => {
      const history = new Scrollback();
      history.append(osc + padding + '11;#112233');
      expect((await history.latest()).buffer.length).toBeLessThan(1024);
      history.append('\x1b');
      const restored = new Scrollback();
      restored.append((await history.latest()).buffer + '\\' + osc + '11;?\x07');
      expect((await restored.latest()).pendingReplies).toEqual([
        '\x1b]11;rgb:1111/2222/3333\x1b\\',
      ]);

      history.append('\\' + dcs + padding + '$qm');
      history.append('\x1b');
      const snapshot = await history.latest();
      expect(snapshot.pendingReplies).toEqual(['\x1bP1$r0m\x1b\\']);
      const parsed = history.end;
      history.append('\\ok');
      expect((await history.latest(parsed)).pendingReplies).toEqual([]);
      const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
      const reply = vi.fn();
      term.onData(reply);
      await new Promise<void>((done) => term.write(snapshot.buffer + '\\ok', done));
      expect(reply).not.toHaveBeenCalled();
      expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('ok');
      term.dispose();
    },
  );

  it.each(['\x1b]', '\x9d', '\x1bP', '\x90'])(
    'keeps the trailing ESC when compaction splits a string terminator (case %#)',
    async (start) => {
      const history = new Scrollback(3);
      const color = start === '\x1b]' || start === '\x9d';
      const command = start + '0\x00'.repeat(4500) + (color ? '11;#112233' : '$qm');
      history.append(command + '\x1b');
      history.append('\\ok');
      const { buffer } = await history.replay();
      expect(buffer.length).toBeLessThan(1024);
      expect(buffer.endsWith('\x1b\\ok')).toBe(true);
      const restored = new Scrollback();
      restored.append(buffer + (color ? '\x1b]11;?\x07' : ''));
      expect((await restored.latest()).pendingReplies).toEqual([
        color ? '\x1b]11;rgb:1111/2222/3333\x1b\\' : '\x1bP1$r0m\x1b\\',
      ]);
    },
  );

  it.each(['\x1b]11;#112233', '\x9d11;#112233', '\x1bP$qm', '\x90$qm'])(
    'keeps the command in the saved prefix when eviction splits a string terminator (case %#)',
    async (command) => {
      const history = new Scrollback(3);
      history.append(command);
      history.append('\x1b');
      history.append('\\ok');
      const { pages, prefixLength } = await history.pagedReplay();
      const buffer = Array.from(pages).join('');
      expect(buffer.slice(0, prefixLength)).toBe(command + '\x1b');
      expect(buffer.slice(prefixLength)).toBe('\\ok');
      history.append('!');
      const term = await replay(history, 120);
      expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('  !');
      term.dispose();
    },
  );

  it('finishes a C1 color query only when its terminator arrives', async () => {
    const history = new Scrollback();
    history.append('\x9d11;#112233\x9c\x9d11;?');
    const { buffer, pendingReplies } = await history.latest();
    expect(pendingReplies).toEqual([]);
    history.append('\x9c');
    expect((await history.latest()).pendingReplies).toEqual(['\x1b]11;rgb:1111/2222/3333\x1b\\']);
    const restored = new Scrollback();
    restored.append(buffer + '\x9c');
    expect((await restored.latest()).pendingReplies).toEqual(['\x1b]11;rgb:1111/2222/3333\x1b\\']);
  });

  it.each(['Pq', '_', '^', 'X'])(
    'ignores BEL inside an oversized ESC %s string across attach',
    async (command) => {
      const history = new Scrollback();
      history.append('left\x1b' + command + 'x'.repeat(9000));
      const { buffer } = await history.latest();
      expect(buffer.length).toBeLessThan(1024);
      const tail = '\x07hidden\x1b\\right';
      history.append(tail);
      for (const restored of [buffer + tail, (await history.latest()).buffer]) {
        const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
        await new Promise<void>((done) => term.write(restored, done));
        expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('leftright');
        expect(term.buffer.normal.cursorX).toBe(9);
        term.dispose();
      }
    },
  );

  it.each([
    ['\x1b[?7l\x9b?', '7h', true],
    ['\x1b[?7l\x9b?', '7\x07h', true],
    ['\x1b[?' + '0'.repeat(9000), '7l', false],
    ['\x1b[?' + ';'.repeat(9000), '7l', true],
  ] as const)(
    'matches live wrapping after a split mode change (case %#)',
    async (prefix, tail, wrap) => {
      const history = new Scrollback();
      history.append(prefix);
      const { buffer } = await history.latest();
      history.append(tail);
      for (const data of [prefix + tail, buffer + tail, (await history.latest()).buffer]) {
        const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
        await new Promise<void>((done) => term.write(data, done));
        expect(term.modes.wraparoundMode).toBe(wrap);
        term.dispose();
      }
    },
  );

  it.each([
    ['\x1b[' + '0'.repeat(9000), '2D!', 'ab!d', 3],
    ['\x9b' + '0'.repeat(9000), '2D!', 'ab!d', 3],
    ['\x9b2', 'D!', 'ab!d', 3],
    ['\x9d0;title\x1b[2\x08', 'D!', 'a!cd', 2],
    ['\x1b\x08[2', 'D!', 'a!cd', 2],
    ['\x1b\x08(', '0x\x1b(B', 'abc│', 4],
    ['\x1b(\x08', '0x\x1b(B', 'abc│', 4],
    ['\x9b2\x18', 'D!', 'abcdD!', 6],
    ['\x1b[2\x1a', 'D!', 'abcdD!', 6],
    ['\x1b[' + '0'.repeat(9000) + '1', 'D!', 'abc!', 4],
    ['\x1b[?' + '0'.repeat(9000), '2D!', 'abcd!', 5],
    ['\x1b[' + '9'.repeat(9000), 'D!', '!bcd', 1],
    ['\x1b[2' + ' '.repeat(9000), 'D!', 'abcd!', 5],
    ['\x1b[2' + ' '.repeat(9000) + '0', 'D!', 'abcd!', 5],
    ['\x1b[2;' + ';'.repeat(9000), '5D!', 'ab!d', 3],
    ['\x1b[2' + ':'.repeat(9000), 'D!', 'ab!d', 3],
    ['\x1b[0?' + '0'.repeat(9000), '2D!', 'abcd!', 5],
    ['\x1b' + ' '.repeat(9000), 'A!', 'abcd!', 5],
  ] as const)(
    'continues a split escape without printing its final byte (case %#)',
    async (prefix, tail, text, col) => {
      const history = new Scrollback();
      history.append('abcd' + prefix);
      const { buffer } = await history.latest();
      expect(buffer.length).toBeLessThan(1024);
      history.append(tail);
      for (const data of ['abcd' + prefix + tail, buffer + tail, (await history.latest()).buffer]) {
        const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
        await new Promise<void>((done) => term.write(data, done));
        expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe(text);
        expect(term.buffer.normal.cursorX).toBe(col);
        term.dispose();
      }
    },
  );

  it.each([
    ['', 0, -1],
    ['\x1b[4m', 1, -1],
    ['\x1b[4:3;58;5;17m', 3, 17],
    ['\x1b[21;58;2;1;2;3m', 2, 0x010203],
  ] as const)(
    'keeps the original underline after a restored link closes (case %#)',
    async (style, expected, color) => {
      const history = new Scrollback();
      history.append(style + '\x1b]8;;https://example.com/\x07x');
      const { buffer } = await history.latest();
      const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
      await new Promise<void>((done) => term.write(buffer + 'y\x1b]8;;\x07z', done));
      const line = term.buffer.normal.getLine(0)!;
      expect(line.translateToString(true)).toBe('xyz');
      const after = line.getCell(2) as xterm.IBufferCell & {
        getUnderlineStyle(): number;
        getUnderlineColor(): number;
      };
      expect(after.getUnderlineStyle()).toBe(expected);
      expect(after.getUnderlineColor()).toBe(color);
      term.dispose();
    },
  );

  it('keeps link targets on the latest screen and older pages', async () => {
    const history = new Scrollback();
    const link = '\x1b]8;;file:///repo/name.ts\x07open file\x1b]8;;\x07';
    history.append(link + '\r\n' + 'text\r\n'.repeat(410) + link);
    const snapshot = await history.latest();
    expect(snapshot.buffer).toContain(link);
    expect(history.older(snapshot.older!).buffer).toContain(link);
  });

  it('preserves a saved cursor and a pending wrap in the current screen', async () => {
    const history = new Scrollback();
    history.resize(10, 5);
    history.append('text\r\n'.repeat(400) + '\x1b[2;3H\x1b7\x1b[4;1H12345678你');
    const snapshot = await history.latest();
    const terminal = new xterm.Terminal({ cols: 10, rows: 5, allowProposedApi: true });
    await new Promise<void>((done) => terminal.write(snapshot.buffer + '!\x1b8*', done));
    const normal = terminal.buffer.normal;
    expect(normal.getLine(normal.baseY + 3)?.translateToString(true)).toBe('12345678你');
    expect(normal.getLine(normal.baseY + 4)?.translateToString(true)).toBe('!');
    expect(
      normal
        .getLine(normal.baseY + 1)
        ?.getCell(2)
        ?.getChars(),
    ).toBe('*');
    terminal.dispose();
  });

  it('expires older pages after the retained output rolls over, even on the alternate screen', async () => {
    const history = new Scrollback(4000);
    history.append('a\r\n'.repeat(400));
    const { older } = await history.latest();
    expect(older).toBeDefined();
    history.append('\x1b[?1049h' + '\x1b[Habcd'.repeat(1000));
    await history.latest();
    expect(history.older(older!).expired).toBe(true);
  });

  it.each(['', '\x1b[?1049h'])(
    'restores a saved cursor color and charset (case %#)',
    async (screen) => {
      const history = new Scrollback();
      history.append(screen + '\x1b[2;1H\x1b[31m\x1b(0\x1b7\x1b(B\x1b[32m\x1b[H');
      const { buffer } = await history.latest();
      const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
      await new Promise<void>((done) => term.write(buffer + 'x\x1b8x', done));
      const current = term.buffer.active.getLine(0)?.getCell(0);
      const saved = term.buffer.active.getLine(1)?.getCell(0);
      expect(current?.getChars()).toBe('x');
      expect(current?.getFgColor()).toBe(2);
      expect(saved?.getChars()).toBe('│');
      expect(saved?.getFgColor()).toBe(1);
      term.dispose();
    },
  );

  it.each([
    ['\x1b[?1049h\x1b(0x\x1b[?1049l', 'x'],
    ['\x1b(0\x1b7\x1b(B\x1b8', '│'],
  ])('uses the charset restored before attach (case %#)', async (output, expected) => {
    const history = new Scrollback();
    history.append(output);
    const { buffer } = await history.latest();
    const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
    await new Promise<void>((done) => term.write(buffer + 'x', done));
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe(expected);
    term.dispose();
  });

  it('starts the next live line at column zero in automatic newline mode', async () => {
    const history = new Scrollback();
    history.append('\x1b[20habc');
    const { buffer } = await history.latest();
    const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
    await new Promise<void>((done) => term.write(buffer + '\ndef', done));
    expect(term.buffer.normal.getLine(1)?.translateToString(true)).toBe('def');
    term.dispose();
  });

  it('keeps a link in the final column when restoring a pending wrap', async () => {
    const history = new Scrollback();
    const restored = new Scrollback();
    const link = '\x1b]8;;https://example.com/\x07x\x1b]8;;\x07';
    history.append(' '.repeat(119) + link);
    restored.append((await history.latest()).buffer);
    restored.append('!');
    expect((await restored.latest()).buffer).toContain(link);
  });

  it('expires recent scrollback while a full-screen application keeps the shell hidden', async () => {
    const history = new Scrollback(4000);
    history.append('secret\r\n' + 'text\r\n'.repeat(60) + 'shell');
    expect((await history.latest()).buffer).toContain('secret');
    history.append('\x1b[?1049h' + '\x1b[Habcd'.repeat(1000));
    const snapshot = await history.latest();
    expect(snapshot.buffer).toContain('shell');
    expect(snapshot.buffer).not.toContain('secret');
    history.append('\x1b[?1049l' + 'new\r\n'.repeat(388));
    const { older } = await history.latest();
    expect(history.older(older!).buffer).not.toContain('secret');
  });

  it('keeps the preceding character available for a split repeat command', async () => {
    const history = new Scrollback();
    history.append('abc\x1b[3');
    expect((await history.latest()).precedingJoinState).toBeGreaterThan(0);
  });

  it.each(['', '\x1b[?1049h'])('restores custom tab stops (case %#)', async (screen) => {
    const history = new Scrollback();
    history.resize(20, 5);
    history.append('\x1b[3gA' + screen + (screen ? '\x1b[3g\x1b[5G\x1bH\rA' : ''));
    const { buffer } = await history.latest();
    const term = new xterm.Terminal({ cols: 20, rows: 5, allowProposedApi: true });
    const write = (value: string) => new Promise<void>((done) => term.write(value, done));
    await write(buffer);
    if (screen) {
      await write('\tB');
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('A   B');
      await write('\x1b[?1049l');
    }
    await write('\tB');
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('A' + ' '.repeat(18) + 'B');
    term.dispose();
  });

  it('expires the same logical lines after unwrapping hidden rows', async () => {
    const history = new Scrollback(4000);
    history.resize(20, 5);
    history.append(('A'.repeat(39) + '\r\n').repeat(30));
    history.append(('B'.repeat(39) + '\r\n').repeat(20));
    history.append('\x1b[?1049h');
    history.resize(40, 5);
    history.append('\x1b[Habc'.repeat(360));
    const { buffer } = await history.latest();
    expect(buffer.match(/A{39}/g)).toHaveLength(2);
    expect(buffer.match(/B{39}/g)).toHaveLength(20);
  });

  it('does not renew the age of a line when the shell gets narrower', async () => {
    const history = new Scrollback(6000);
    history.resize(40, 5);
    history.append(('A'.repeat(39) + '\r\n').repeat(100));
    history.append('\x1b[?1049h' + '\x1b[Habc'.repeat(270));
    history.resize(20, 5);
    history.append('\x1b[Habc'.repeat(100));
    const { buffer } = await history.latest();
    expect(buffer.match(/A{39}/g)?.length ?? 0).toBeLessThanOrEqual(4);
  });

  it('counts ignored clipboard data toward the history limit', async () => {
    const history = new Scrollback(4000);
    history.append('text\r\n'.repeat(388) + 'shell');
    const { older } = await history.latest();
    expect(older).toBeDefined();
    history.append('\x1b]52;c;' + 'A'.repeat(10000));
    history.append('\x07');
    expect((await history.latest()).older).toBeUndefined();
    expect(history.older(older!).expired).toBe(true);
  });

  it('keeps the editor cursor shape and the blink setting it overrides', async () => {
    const history = new Scrollback();
    history.append('\x1b[?1049h\x1b[?12l\x1b[5 qinsert');
    const { buffer } = await history.latest();
    expect(buffer).toContain('\x1b[?12l');
    expect(buffer).toContain('\x1b[5 q');
    history.append('\x1b[0 q');
    const reset = await history.latest();
    expect(reset.buffer).not.toContain('\x1b[5 q');
    expect(reset.buffer).toContain('\x1b[?12l');
  });

  it('keeps the background when a program restores the indexed palette', async () => {
    const history = new Scrollback();
    history.append('\x1b]4;1;#ff0000\x07\x1b]11;#112233\x07\x1b]104\x07\x1b]11;?\x07');
    const snapshot = await history.latest();
    expect(snapshot.buffer).toContain('\x1b]11;#112233');
    expect(snapshot.buffer).not.toContain('#ff0000');
    expect(snapshot.pendingReplies).toEqual(['\x1b]11;rgb:1111/2222/3333\x1b\\']);
  });

  it('switches back from drawing box characters after opening a session', async () => {
    const history = new Scrollback();
    history.append('\x1b)0\x0ex');
    const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
    const { buffer } = await history.latest();
    await new Promise<void>((done) => term.write(buffer + '\x0fx\x0ex', done));
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('│x│');
    term.dispose();
  });

  it.each([
    ['\x1b(A', '#', '£'],
    ['\x1b)K\x1b*R\x1b+Z', '\x0e@\x1bn@\x1bo[', '§à¡'],
    ['\x1b(A\x1b7\x1b(B', '\x1b8#', '£'],
    ['\x1b(0\x1b7\x1b(B\x1b8', 'x\x0e\x0fx', '│x'],
    ['\x1b)0\x0e\x1b7\x1b)B\x1b8', 'x\x0f\x0ex', '│x'],
    ['\x1b(A\x1b[?1049h\x1b(B', '\x1b[?1049l#', '£'],
  ])(
    'matches live character set switches after attach (case %#)',
    async (before, live, expected) => {
      const history = new Scrollback();
      history.append(before);
      const { buffer } = await history.latest();
      for (const prefix of [before, buffer]) {
        const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
        await new Promise<void>((done) => term.write(prefix + live, done));
        expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe(expected);
        term.dispose();
      }
    },
  );

  it('keeps the next shift separate from the character set inherited by a full-screen app', async () => {
    const history = new Scrollback();
    history.append('\x1b(A\x1b7\x1b(0\x1b8\x1b[?1049h');
    const snapshot = await history.latest();
    const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
    await new Promise<void>((done) => term.write(snapshot.buffer + '#', done));
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('£');
    expect(snapshot.shiftCharset).toBe('0');
    term.dispose();
  });

  it('keeps the background of erased cells throughout an older page', async () => {
    const history = new Scrollback();
    history.append('\x1b[41m' + 'a\x1b[K\r\n'.repeat(410));
    const { older } = await history.latest();
    const page = history.older(older!);
    const term = new xterm.Terminal({
      cols: page.cols,
      rows: page.rows + 1,
      allowProposedApi: true,
    });
    await new Promise<void>((done) => term.write(page.buffer, done));
    for (let i = 0; i < page.rows; i++)
      expect(term.buffer.normal.getLine(i)?.getCell(1)?.getBgColor()).toBe(1);
    term.dispose();
  });

  it.each([47, 1047, 1049])(
    'preserves the shell cursor saved before switching screens with mode %i',
    async (mode) => {
      const history = new Scrollback();
      history.append('abc\x1b7\r\ncmd\x1b[?' + mode + 'h\x1b[Happ');
      const term = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
      const { buffer } = await history.latest();
      await new Promise<void>((done) => term.write(buffer + '\x1b[?' + mode + 'l\x1b8!', done));
      const normal = term.buffer.normal;
      expect(normal.getLine(0)?.translateToString(true)).toBe(mode === 1049 ? 'abc' : 'abc!');
      expect(normal.getLine(1)?.translateToString(true)).toBe(mode === 1049 ? 'cmd!' : 'cmd');
      term.dispose();
    },
  );

  it('fills a wide screen when the shell unwraps three rows into one', async () => {
    const history = new Scrollback();
    history.resize(60, 24);
    history.append(('x'.repeat(180) + '\r\n').repeat(93) + 'prompt');
    history.resize(180, 64);
    const { buffer } = await history.latest();
    const term = new xterm.Terminal({ cols: 180, rows: 64, allowProposedApi: true });
    await new Promise<void>((done) => term.write(buffer, done));
    const { normal } = term.buffer;
    expect(normal.cursorY).toBe(63);
    expect(normal.getLine(normal.baseY + 63)?.translateToString(true)).toBe('prompt');
    term.dispose();
  });

  it('compresses older output losslessly and keeps the original cuts on eviction', async () => {
    const scrollback = new Scrollback(210_000);
    const first = '\x1b[?1049h' + '𐐷'.repeat(20_000);
    const second = 'c'.repeat(40_000);
    const last = 'd'.repeat(120_000);
    for (const data of [first, second, last]) scrollback.append(data);
    expect(await scrollback.compressOlder()).toBeGreaterThan(32_000);
    expect(scrollback.text()).toBe(first + second + last);
    scrollback.append('z'.repeat(21_000));
    expect((await scrollback.replay()).buffer.endsWith(second + last + 'z'.repeat(21_000))).toBe(
      true,
    );
    expect(scrollback.end).toBe(first.length + second.length + last.length + 21_000);
  });

  it('takes an immutable snapshot with bounded pages and does not split a surrogate pair', async () => {
    const scrollback = new Scrollback(300_000);
    const text = 'x'.repeat(98_303) + '😀' + 'a'.repeat(180_000);
    scrollback.append(text);
    const snapshot = scrollback.pagedReplay();
    scrollback.append('next'.repeat(60_000));
    const pages = [...(await snapshot).pages];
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

  it('matches full replay across a compressed cut, a screen restore and a late resize', async () => {
    const history = new Scrollback(220_000);
    history.append('\x1b[?1049hprompt');
    history.append('a'.repeat(110_000));
    history.resize(115, 36);
    history.append('b'.repeat(110_000));
    await history.compressOlder();
    const snapshot = history.pagedReplay();
    const whole = history.replay();
    history.resize(20, 10);
    history.append('later');
    const { pages, sizes } = await snapshot;
    const chunks = [...pages];
    expect(chunks.length).toBeGreaterThan(2);
    expect(sizes!.at(-1)!.offset).toBeGreaterThan(chunks[0]!.length);
    expect({ buffer: chunks.join(''), sizes }).toEqual(await whole);
  });

  it('counts the second column of a wide character once after a pane widens again', async () => {
    const edits = '\x1b[5;1H\x1b[2Knext';
    const scrollback = new Scrollback(edits.length, { cols: 13, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h123456789你\x1b[4;1H› prompt');
    for (const cols of [9, 10, 13]) scrollback.resize(cols, 5);
    scrollback.append('\x1b[1;12Hab');
    scrollback.append(edits);
    const terminal = await replay(scrollback, 13);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('123456789你ab');
    expect(terminal.buffer.active.getLine(3)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it.each(['你', '🤔'])(
    'does not wrap an orphaned %s over the prompt when a pane grows',
    async (glyph) => {
      const edits = '\x1b[5;1H\x1b[2Knext';
      const scrollback = new Scrollback(edits.length, {
        cols: 13,
        rows: 5,
        pause() {},
        resume() {},
      });
      scrollback.append('\x1b[?1049h123456789' + glyph + '\x1b[4;1H› prompt');
      scrollback.resize(9, 5);
      scrollback.resize(10, 5);
      scrollback.append('\x1b[Hworking');
      scrollback.append(edits);
      const terminal = await replay(scrollback);
      expect(terminal.buffer.active.getLine(3)?.translateToString(true)).toBe('› prompt');
      terminal.dispose();
    },
  );

  it('does not bring back draft characters clipped during a drag', async () => {
    const scrollback = new Scrollback(10, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[3;1H› promptok');
    for (const cols of [8, 6, 5, 7, 8, 9, 10]) scrollback.resize(cols, 5);
    scrollback.append('\x1b[3;8H!');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› promp!');
    terminal.dispose();
  });

  it('wraps onto the next row after clearing the final cell', async () => {
    const scrollback = new Scrollback(25, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h1234567890\x1b[2K');
    scrollback.append('› prompt\x1b[H\x1b[2Kworking');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it('keeps an erased wrapped row above the prompt', async () => {
    const edits = '\x1b[2;1H\x1b[2Kworking';
    const scrollback = new Scrollback(edits.length, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h1234567890something\x1b[2;1H\x1b[9X\x1b[3;1H› prompt\x1b[H');
    scrollback.append(edits);
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it('keeps the prompt background after a padded row', async () => {
    const scrollback = new Scrollback(10, { cols: 20, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h');
    scrollback.resize(10, 7);
    scrollback.append('\x1b[6;1H\x1b[48;5;235m1234567890\x1b[7;1H› prompt\x1b[0m');
    scrollback.append('\x1b[Hworking');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(6)?.getCell(0)?.getBgColor()).toBe(235);
    terminal.dispose();
  });

  it('keeps new wrapped rows below older wide rows after a resize', async () => {
    const scrollback = new Scrollback(40, { cols: 20, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h');
    scrollback.resize(10, 7);
    scrollback.append('\x1b[6;1H1234567890long row\x1b[7;1H› prompt');
    scrollback.append('\x1b[Hworking');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(6)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it('reveals the entire saved draft when a narrow pane widens again', async () => {
    const scrollback = new Scrollback(20, { cols: 20, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[2;1H› draft text here\x1b[5;1H› draft text here');
    scrollback.resize(10, 5);
    scrollback.append('\x1b[Hworking');
    scrollback.resize(20, 5);
    const terminal = await replay(scrollback, 20);
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› draft text here');
    expect(terminal.buffer.active.getLine(4)?.translateToString(true)).toBe('› draft text here');
    terminal.dispose();
  });

  it('shows the cursor and wraps again after a soft reset', async () => {
    const scrollback = new Scrollback(20, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?25l\x1b[?7l\x1b[!p\x1b[?1049h');
    scrollback.append('1234567890!');
    expect((await scrollback.replay()).buffer).not.toContain('\x1b[?25l');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('!');
    terminal.dispose();
  });

  it('respects disabled wrapping from before the screen switch', async () => {
    const scrollback = new Scrollback(20, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?7l');
    scrollback.append('\x1b[?1049h\x1b[2;1H› prompt\x1b[H');
    scrollback.append('working'.padEnd(19));
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it.each([
    ['\x1b7', '\x1b8'],
    ['\x1b[s', '\x1b[u'],
  ])('restores a cursor saved before trimming (case %#)', async (save, restore) => {
    const scrollback = new Scrollback(30, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h› prompt\x1b[3;1H' + save + '\x1b[2;1H');
    scrollback.append(restore + '\x1b[2Knext');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('› prompt');
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('next');
    terminal.dispose();
  });

  it('keeps a clipped wide character from wrapping over the prompt', async () => {
    const scrollback = new Scrollback(30, { cols: 13, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h123456789你\x1b[2;1H› prompt');
    scrollback.resize(10, 5);
    scrollback.append('\x1b[2;9H!');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› prompt!');
    terminal.dispose();
  });

  it('resets the margins even if a resize returns to the original width between writes', async () => {
    const scrollback = new Scrollback(10, { cols: 14, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[1;4r\x1b[1;1H› prompt\x1b[4;1Hnext');
    for (let cols = 15; cols < 80; cols++) scrollback.resize(cols, 5);
    scrollback.resize(14, 5);
    scrollback.append('\r\nmore');
    const terminal = await replay(scrollback, 14);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('› prompt');
    expect(terminal.buffer.active.getLine(4)?.translateToString(true)).toBe('more');
    terminal.dispose();
  });

  it.each(['\x1b[?1049l\x1b[?1049h', '\x1b[!p', '\x1bc\x1b[?1049h'])(
    'keeps the prompt after the scroll region resets (case %#)',
    async (reset) => {
      const edits = '\x1b[1;1H› prompt\x1b[4;1Hnext\r\nmore';
      const scrollback = new Scrollback(edits.length, {
        cols: 14,
        rows: 5,
        pause() {},
        resume() {},
      });
      scrollback.append('\x1b[?1049h\x1b[1;4r');
      scrollback.append(reset);
      scrollback.append(edits);
      const terminal = await replay(scrollback, 14);
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('› prompt');
      terminal.dispose();
    },
  );

  it('keeps the prompt when a program enables the alternate screen twice', async () => {
    const scrollback = new Scrollback(35, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[3;1H› prompt\x1b[?1049h\x1b[H');
    scrollback.append('working');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it.each([
    '\x1b]0;title',
    '\x1b]8',
    '\x1b]8;;file:///' + 'a'.repeat(200),
    '\x1b]0;' + 'x'.repeat(9000),
  ])('keeps a split title or link off the draft (case %#)', async (prefix) => {
    const scrollback = new Scrollback(20, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[3;1H› draft\x1b[3;3H' + prefix);
    scrollback.append('suffix\x07\x1b[Hworking');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› draft');
    terminal.dispose();
  });

  it('enables focus reporting just once on attach', async () => {
    const scrollback = new Scrollback(10);
    scrollback.append('\x1b[?1049h\x1b[?1004h› prompt');
    scrollback.append('\x1b[Hworking');
    expect((await scrollback.replay()).buffer.split('\x1b[?1004h')).toHaveLength(2);
  });

  it('resumes typing relative to the origin of the scroll region', async () => {
    const scrollback = new Scrollback(10, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[2;5r\x1b[?6h\x1b[3;1H› prompt');
    scrollback.append('!');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(3)?.translateToString(true)).toBe('› prompt!');
    terminal.dispose();
  });

  it('keeps the background of the last cell after a color reset', async () => {
    const scrollback = new Scrollback(10, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[48;5;235m› prompt  \x1b[0m\x1b[?2026l\x1b[?25h');
    scrollback.append('!');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(0)?.getCell(9)?.getBgColor()).toBe(235);
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('!');
    terminal.dispose();
  });

  it('does not collect a marker for every discarded redraw of the same link', async () => {
    const scrollback = new Scrollback(40);
    const writes = vi.spyOn(xterm.Terminal.prototype, 'write');
    try {
      scrollback.append('\x1b[?1049h');
      for (let i = 0; i < 100; i++)
        scrollback.append('\x1b[H\x1b]8;;https://x.co\x07link\x1b]8;;\x07');
      await scrollback.replay();
      const screen = writes.mock.contexts[0] as xterm.Terminal;
      expect(screen.markers.length).toBeLessThan(2);
    } finally {
      writes.mockRestore();
    }
  });

  it('keeps shell history between full-screen programs when the pane resizes', async () => {
    const scrollback = new Scrollback(100, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h' + '\x1b[H'.repeat(35));
    const shell = '\x1b[?1049l1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7\r\n\x1b[?1049h';
    scrollback.append(shell + '› prompt');
    scrollback.resize(11, 5);
    const terminal = await replay(scrollback, 11, '\x1b[?1049l');
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('1');
    terminal.dispose();
  });

  it('wraps above a footer after restoring the scroll region', async () => {
    const scrollback = new Scrollback(25, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[1;4r\x1b[4;1Hfooter\x1b[2;1H› 12345678');
    scrollback.append('!\x1b[Hworking');
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('!');
    terminal.dispose();
  });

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
    const { buffer, sizes } = await scrollback.replay();
    expect(buffer).toContain(link);
    expect(sizes).toEqual([
      { offset: 0, cols: 10, rows: 5 },
      { offset: buffer.length, cols: 11, rows: 5 },
    ]);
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
      expect((await scrollback.replay()).buffer).toContain('\x1b[?25l');
      terminal.dispose();
    },
  );

  it('keeps link targets and finishes a link split across the attach', async () => {
    const scrollback = new Scrollback(64);
    scrollback.append('\x1b[?1049h' + ' '.repeat(64));
    const links = '\x1b]8;;https://x.co\x07link\x1b]8;;\x07\x1b]8;;https://y';
    scrollback.append(links);
    expect((await scrollback.replay()).buffer).toContain(links);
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
    expect((await scrollback.replay()).buffer).toBe('\x1b[1;4H\x1b[?1049houtput');
    const terminal = await replay(scrollback, 120);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('   output');
    terminal.dispose();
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
    await render((await before).buffer);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› new');
    terminal.reset();
    terminal.resize(155, 57);
    await render((await after).buffer);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('› done');
    expect(terminal.buffer.active.getLine(53)?.translateToString(true)).toBe('› draft!');
    expect((await scrollback.replay()).buffer).toBe('back at the shell');
    terminal.dispose();
  });

  it('restores only the last mouse protocol and clears modes on terminal reset', async () => {
    const scrollback = new Scrollback(6);
    scrollback.append('\x1b[?1000;1006h\x1b[?1003h\noutput');
    expect((await scrollback.replay()).buffer).toBe('\x1b[2;1H\x1b[?1003h\x1b[?1006houtput');
    scrollback.append('\x1bccleared');
    expect((await scrollback.replay()).buffer).toBe('\x1b[1;2Hleared');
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

  it.each(['', '\x1b[?25l'])(
    'replays a width change before a partial redraw (case %#)',
    async (prefix) => {
      const draw = '\x1b[?1049h1234567890› prompt';
      const edit = '\x1b[H\x1b[2Kworking';
      const scrollback = new Scrollback(draw.length + edit.length, {
        cols: 10,
        rows: 5,
        pause() {},
        resume() {},
      });
      if (prefix) scrollback.append(prefix);
      scrollback.append(draw);
      scrollback.resize(20, 5);
      scrollback.append(edit);
      const terminal = await replay(scrollback, 20);
      expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› prompt');
      expect(terminal.cols).toBe(20);
      terminal.dispose();
    },
  );

  it.each([true, false])(
    'inherits the shell cursor when switching screens, separate writes %s',
    async (separate) => {
      const scrollback = new Scrollback(10, { cols: 12, rows: 5, pause() {}, resume() {} });
      const move = '\x1b[3;3H';
      const prompt = '\x1b[?1049h› prompt';
      if (separate) scrollback.append(move);
      scrollback.append(separate ? prompt : move + prompt);
      scrollback.append('\x1b[Hworking');
      const terminal = await replay(scrollback, 12);
      expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('  › prompt');
      terminal.dispose();
    },
  );

  it('wraps a prompt when the discarded shell line filled the last column', async () => {
    const prompt = '\x1b[?1049h› prompt';
    const scrollback = new Scrollback(prompt.length, {
      cols: 10,
      rows: 5,
      pause() {},
      resume() {},
    });
    scrollback.append('1234567890');
    scrollback.append(prompt);
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('› prompt');
    terminal.dispose();
  });

  it.each([10, 100])(
    'keeps the same draft characters as a live resize at limit %i',
    async (limit) => {
      const scrollback = new Scrollback(limit, { cols: 10, rows: 5, pause() {}, resume() {} });
      scrollback.append('\x1b[?1049h\x1b[3;1H1234567890');
      for (const cols of [8, 10, 4, 8, 6, 7, 10]) scrollback.resize(cols, 5);
      scrollback.append('\x1b[Hworking');
      const terminal = await replay(scrollback);
      expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('1234567');
      terminal.dispose();
    },
  );

  it('keeps hidden draft cells through a long drag without retaining every resize', async () => {
    const scrollback = new Scrollback(100, { cols: 10, rows: 5, pause() {}, resume() {} });
    scrollback.append('\x1b[?1049h\x1b[3;1H1234567890');
    for (let i = 0; i < 50; i++) {
      for (const cols of [8, 10, 4, 8, 6, 7, 10]) scrollback.resize(cols, 5);
    }
    expect((await scrollback.replay()).sizes!.length).toBeLessThan(20);
    const terminal = await replay(scrollback);
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('1234567');
    terminal.dispose();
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
