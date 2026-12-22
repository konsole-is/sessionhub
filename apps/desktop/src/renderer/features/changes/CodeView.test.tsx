import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { changedLine, fileContent, thread } from '../../test/changes.ts';
import { CodeView, type LineRange } from './CodeView.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { deletedFileRows, diffRows, fileRows, gapKey, splitLines } from './rows.ts';

const lines = splitLines(fileContent);
const hunks = [changedLine(5), changedLine(20)];

const view = (expanded: Set<string>) => (
  <CodeView
    rows={diffRows(hunks, lines, expanded)}
    threads={[thread({ fromLine: 20, toLine: 20 })]}
    selection={null}
    onSelect={vi.fn()}
    onExpandGap={vi.fn()}
    composer={null}
    focusedThread={null}
  />
);

describe('CodeView', () => {
  it('explains missed coverage on the new number of each uncovered addition only', () => {
    render(
      <CodeView
        rows={diffRows(hunks, lines)}
        threads={[]}
        uncovered={[[4, 5]]}
        selection={null}
        onSelect={vi.fn()}
        composer={null}
        focusedThread={null}
      />,
    );
    const number = screen.getByRole('button', { name: 'Select line 5' });
    expect(number).toHaveAccessibleDescription(/no test ran this line/i);
    expect(screen.getAllByTitle(/no test ran this line/i)).toEqual([number]);
  });

  it('keeps a reply draft under a later line when a gap above it expands', async () => {
    const { rerender } = render(view(new Set()));
    const reply = screen.getByRole('textbox', { name: 'Reply to the session' });
    await userEvent.setup().type(reply, 'Why a loop here?');
    rerender(view(new Set([gapKey(7, 18)])));
    expect(screen.getByText('line 10')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Reply to the session' })).toHaveValue(
      'Why a loop here?',
    );
  });

  it('marks the selected line numbers as pressed', () => {
    render(
      <CodeView
        rows={diffRows(hunks, lines)}
        threads={[]}
        selection={{ from: 5, to: 6 }}
        onSelect={vi.fn()}
        composer={null}
        focusedThread={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'Select line 5' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Select line 4' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('keeps the new-comment draft when the view switches from the diff to the whole file', async () => {
    const withRows = (rows: ReturnType<typeof fileRows>) => (
      <CodeView
        rows={rows}
        threads={[]}
        selection={{ from: 5, to: 5 }}
        onSelect={vi.fn()}
        composer={<Composer key="5-5" placeholder="Comment on line 5" onSend={vi.fn()} />}
        focusedThread={null}
      />
    );
    const { rerender } = render(withRows(diffRows(hunks, lines)));
    await userEvent.setup().type(screen.getByRole('textbox'), 'Name the constant');
    rerender(withRows(fileRows(lines)));
    expect(screen.getByRole('textbox')).toHaveValue('Name the constant');
  });

  describe('selecting lines with the mouse', () => {
    function Selectable() {
      const [selection, setSelection] = useState<LineRange | null>(null);
      return (
        <CodeView
          rows={fileRows(lines.slice(0, 12))}
          threads={[]}
          selection={selection}
          onSelect={setSelection}
          composer={<span>composer</span>}
          focusedThread={null}
        />
      );
    }
    const number = (line: number) => screen.getByRole('button', { name: `Select line ${line}` });
    const pressed = () =>
      screen
        .getAllByRole('button', { name: /^Select line/ })
        .filter((button) => button.getAttribute('aria-pressed') === 'true')
        .map((button) => Number(button.textContent));
    const rowOf = (line: number) => number(line).closest('tr')!;

    it('selects every line between the press and the release of a drag down the numbers', async () => {
      render(<Selectable />);
      await userEvent
        .setup()
        .pointer([
          { keys: '[MouseLeft>]', target: number(3) },
          { target: number(4) },
          { target: number(6) },
          { keys: '[/MouseLeft]', target: number(6) },
        ]);
      expect(pressed()).toEqual([3, 4, 5, 6]);
    });

    it('selects the same lines when the drag goes up', async () => {
      render(<Selectable />);
      await userEvent
        .setup()
        .pointer([
          { keys: '[MouseLeft>]', target: number(8) },
          { target: number(5) },
          { keys: '[/MouseLeft]', target: number(5) },
        ]);
      expect(pressed()).toEqual([5, 6, 7, 8]);
    });

    it('extends the drag over the code of a line, not only over its number', async () => {
      render(<Selectable />);
      await userEvent
        .setup()
        .pointer([
          { keys: '[MouseLeft>]', target: number(2) },
          { target: rowOf(4).lastElementChild! },
          { keys: '[/MouseLeft]', target: rowOf(4).lastElementChild! },
        ]);
      expect(pressed()).toEqual([2, 3, 4]);
    });

    it('starts a drag from the plus and minus column too', async () => {
      render(<Selectable />);
      await userEvent
        .setup()
        .pointer([
          { keys: '[MouseLeft>]', target: rowOf(6).children[2]! },
          { target: number(7) },
          { keys: '[/MouseLeft]', target: number(7) },
        ]);
      expect(pressed()).toEqual([6, 7]);
    });

    it('shows the comment form under the last line only after the release', async () => {
      render(<Selectable />);
      const user = userEvent.setup();
      await user.pointer([{ keys: '[MouseLeft>]', target: number(3) }, { target: number(5) }]);
      expect(screen.queryByText('composer')).not.toBeInTheDocument();
      await user.pointer({ keys: '[/MouseLeft]', target: number(5) });
      expect(rowOf(5).nextElementSibling).toHaveTextContent('composer');
    });

    it('stops extending once the button is up', async () => {
      render(<Selectable />);
      const user = userEvent.setup();
      await user.pointer([
        { keys: '[MouseLeft>]', target: number(3) },
        { target: number(4) },
        { keys: '[/MouseLeft]', target: number(4) },
      ]);
      await user.pointer({ target: number(9) });
      expect(pressed()).toEqual([3, 4]);
    });

    it('selects nothing when the press is cancelled before it moves', async () => {
      render(<Selectable />);
      await userEvent.setup().pointer({ keys: '[MouseLeft>]', target: number(3) });
      fireEvent.pointerCancel(window);
      await userEvent.setup().pointer({ target: number(6) });
      expect(pressed()).toEqual([]);
    });

    it('selects one line on a click and clears it on a second click', async () => {
      render(<Selectable />);
      const user = userEvent.setup();
      await user.click(number(4));
      expect(pressed()).toEqual([4]);
      await user.click(number(4));
      expect(pressed()).toEqual([]);
    });

    it('extends the selection with a Shift-click', async () => {
      render(<Selectable />);
      const user = userEvent.setup();
      await user.click(number(4));
      await user.keyboard('{Shift>}');
      await user.click(number(7));
      await user.keyboard('{/Shift}');
      expect(pressed()).toEqual([4, 5, 6, 7]);
    });

    it('selects a line from the keyboard', async () => {
      render(<Selectable />);
      const user = userEvent.setup();
      number(4).focus();
      await user.keyboard('{Enter}');
      expect(pressed()).toEqual([4]);
    });
  });

  describe('with the keyboard', () => {
    /** The code of the two hunks, with its selection kept, in a scroller like the file view's. */
    function Keyed({ fileLines = lines }: { fileLines?: string[] | null }) {
      const [selection, setSelection] = useState<LineRange | null>(null);
      const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
      return (
        <div data-main-scroller>
          <CodeView
            rows={diffRows(hunks, fileLines, expanded)}
            threads={[]}
            selection={selection}
            onSelect={setSelection}
            onExpandGap={(from, to) => setExpanded((keys) => new Set(keys).add(gapKey(from, to)))}
            composer={
              selection && (
                <Composer
                  key={`${selection.from}-${selection.to}`}
                  autoFocus
                  placeholder="Comment on the lines"
                  onSend={vi.fn()}
                  onCancel={() => setSelection(null)}
                />
              )
            }
            focusedThread={null}
          />
          <button type="button">After the code</button>
        </div>
      );
    }
    const line = (number: number) => screen.getByRole('button', { name: `Select line ${number}` });
    const gap = (count: number) =>
      screen.getByRole('button', { name: new RegExp(`${count} unchanged lines`) });

    it('makes the line numbers and the gaps one Tab stop', async () => {
      const user = userEvent.setup();
      render(<Keyed />);
      await user.tab();
      expect(gap(3)).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'After the code' })).toHaveFocus();
    });

    it('keeps the first selectable line reachable by Tab beyond a long deletion', async () => {
      const rows = [
        ...deletedFileRows(Array(500).fill('removed')),
        ...fileRows(['first', 'second']),
      ];
      render(
        <CodeView
          rows={rows}
          threads={[]}
          selection={null}
          onSelect={vi.fn()}
          composer={null}
          focusedThread={null}
        />,
      );
      await userEvent.setup().tab();
      expect(line(1)).toHaveFocus();
    });

    it('keeps the previous line as the tab stop after hiding and restoring the file', async () => {
      const rows = fileRows(Array.from({ length: 500 }, (_, index) => String(index + 1)));
      const code = (visible: boolean) => (
        <CodeView
          rows={rows}
          threads={[]}
          selection={null}
          onSelect={vi.fn()}
          visible={visible}
          composer={null}
          focusedThread={null}
        />
      );
      const { rerender } = render(code(true));
      const user = userEvent.setup();
      await user.tab();
      await user.keyboard('{End}');
      expect(line(500)).toHaveFocus();
      rerender(code(false));
      rerender(code(true));
      await user.tab();
      expect(line(500)).toHaveFocus();
    });

    it('keeps the tab stop on its line when a gap above opens', () => {
      const { rerender } = render(view(new Set()));
      act(() => line(20).focus());
      rerender(view(new Set([gapKey(7, 18)])));
      expect(line(20)).toHaveAttribute('tabindex', '0');
    });

    it('walks gaps by keyboard without mounting every distant gap button', async () => {
      const rows = diffRows(
        Array.from({ length: 400 }, (_, i) => changedLine(i * 10 + 5)),
        null,
      );
      render(
        <CodeView
          rows={rows}
          threads={[]}
          selection={null}
          onSelect={vi.fn()}
          onExpandGap={vi.fn()}
          composer={null}
          focusedThread={null}
        />,
      );
      const user = userEvent.setup();
      await user.tab();
      await user.keyboard('{End}{ArrowUp}{ArrowUp}{ArrowUp}');
      expect(document.activeElement).toHaveTextContent('7 unchanged lines');
      expect(document.querySelectorAll('[data-gap-button]').length).toBeLessThan(100);
    });

    it('moves to the next and the previous line number with Down and Up, past a deleted line', async () => {
      const user = userEvent.setup();
      render(<Keyed />);
      act(() => line(4).focus());
      await user.keyboard('{ArrowDown}');
      expect(line(5)).toHaveFocus();
      await user.keyboard('{ArrowDown}{ArrowDown}');
      expect(gap(12)).toHaveFocus();
      await user.keyboard('{ArrowUp}');
      expect(line(6)).toHaveFocus();
    });

    it('moves by the lines that fit the scroller with Page Down and Page Up', async () => {
      const user = userEvent.setup();
      const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
      const row = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(20);
      render(<Keyed />);
      act(() => line(4).focus());
      await user.keyboard('{PageDown}');
      expect(line(20)).toHaveFocus();
      await user.keyboard('{PageDown}');
      expect(gap(9)).toHaveFocus();
      await user.keyboard('{PageUp}');
      expect(line(6)).toHaveFocus();
      height.mockRestore();
      row.mockRestore();
    });

    it('focuses the first line of a gap that Enter shows, and Down goes on from it', async () => {
      const user = userEvent.setup();
      render(<Keyed />);
      act(() => gap(12).focus());
      await user.keyboard('{Enter}');
      expect(line(7)).toHaveFocus();
      await user.keyboard('{ArrowDown}');
      expect(line(8)).toHaveFocus();
    });

    it('focuses the first line of a gap once the file loads, unless the focus moved away', async () => {
      const user = userEvent.setup();
      for (const moves of [false, true]) {
        const { rerender, unmount } = render(<Keyed fileLines={null} />);
        act(() => gap(12).focus());
        await user.keyboard('{Enter}');
        expect(gap(12)).toHaveFocus();
        const after = screen.getByRole('button', { name: 'After the code' });
        if (moves) act(() => after.focus());
        rerender(<Keyed />);
        expect(moves ? after : line(7)).toHaveFocus();
        unmount();
      }
    });

    it('selects a line with Enter and extends the selection with Shift and Enter', async () => {
      const user = userEvent.setup();
      render(<Keyed />);
      act(() => line(4).focus());
      await user.keyboard('{Enter}');
      expect(line(4)).toHaveAttribute('aria-pressed', 'true');
      await user.keyboard('{ArrowDown}{ArrowDown}{Shift>}{Enter}{/Shift}');
      expect(line(4)).toHaveAttribute('aria-pressed', 'true');
      expect(line(5)).toHaveAttribute('aria-pressed', 'true');
      expect(line(6)).toHaveAttribute('aria-pressed', 'true');
      expect(line(6)).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('textbox')).toHaveFocus();
    });
  });
});
