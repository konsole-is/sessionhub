import { act, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';
import type { Move } from './focus-map.ts';
import { claimMove, useOwnMoves } from './FocusZones.tsx';
import { useParts } from './useParts.ts';

function View() {
  const ref = useRef<HTMLDivElement>(null);
  useParts(ref);
  return (
    <div ref={ref}>
      <div data-part-column>
        <div data-part role="radiogroup" aria-label="Filters">
          <button type="button" role="radio" aria-checked="false">
            All
          </button>
          <button type="button" role="radio" aria-checked="true">
            Open
          </button>
        </div>
        <ul data-part data-part-start aria-label="Rows">
          <li>
            <button type="button">Row 1</button>
          </li>
          <li>
            <button type="button" aria-current="true">
              Row 2
            </button>
          </li>
          <li>
            <button type="button">Row 3</button>
          </li>
        </ul>
      </div>
      <div data-part-column>
        <header data-part>
          <a href="#item">Item</a>
        </header>
        <div hidden>
          <div data-part>
            <button type="button">Hidden</button>
          </div>
        </div>
        <p data-part>Nothing to focus</p>
        <div data-part aria-label="Conversation">
          <article data-part data-part-self tabIndex={-1} aria-label="Entry">
            <button type="button">Reply</button>
          </article>
        </div>
        <div data-part>
          <textarea aria-label="Comment" />
        </div>
        <div data-part data-part-self tabIndex={-1} aria-label="Scroller">
          <button type="button" aria-current="true">
            Current inside the scroller
          </button>
        </div>
      </div>
    </div>
  );
}

const move = (step: Move) => {
  let claimed = false;
  act(() => {
    claimed = claimMove(document.activeElement!, step);
  });
  return claimed;
};
const focus = (element: HTMLElement) => act(() => element.focus());
const button = (name: string) => screen.getByRole('button', { name });

describe('useParts', () => {
  it('moves down from a filter to the current row of the next part', () => {
    render(<View />);
    focus(screen.getByRole('radio', { name: 'All' }));
    expect(move('down')).toBe(true);
    expect(button('Row 2')).toHaveFocus();
  });

  it('moves right from a row to the start of the next column', () => {
    render(<View />);
    focus(button('Row 3'));
    expect(move('right')).toBe(true);
    expect(screen.getByRole('link', { name: 'Item' })).toHaveFocus();
  });

  it('moves left back to the start part of the column before, at its current item', () => {
    render(<View />);
    focus(button('Reply'));
    expect(move('left')).toBe(true);
    expect(button('Row 2')).toHaveFocus();
  });

  it('skips a hidden part and a part with nothing to focus', () => {
    render(<View />);
    focus(screen.getByRole('link', { name: 'Item' }));
    expect(move('down')).toBe(true);
    expect(screen.getByRole('article', { name: 'Entry' })).toHaveFocus();
  });

  it('focuses a part marked to take the focus itself, not a control in it', () => {
    render(<View />);
    focus(screen.getByRole('textbox', { name: 'Comment' }));
    expect(move('down')).toBe(true);
    expect(screen.getByLabelText('Scroller')).toHaveFocus();
  });

  it('walks the parts inside a part one at a time', () => {
    render(<View />);
    focus(button('Reply'));
    expect(move('down')).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveFocus();
    expect(move('up')).toBe(true);
    expect(screen.getByRole('article', { name: 'Entry' })).toHaveFocus();
  });

  it('leaves a move past the edge to the zones of the window', () => {
    render(<View />);
    focus(screen.getByRole('radio', { name: 'Open' }));
    expect(move('up')).toBe(false);
    expect(move('left')).toBe(false);
    focus(screen.getByLabelText('Scroller'));
    expect(move('down')).toBe(false);
    expect(move('right')).toBe(false);
  });

  it('moves from a column that holds parts into its parts and to the column beside', () => {
    function Columns() {
      const ref = useRef<HTMLDivElement>(null);
      useParts(ref);
      return (
        <div ref={ref}>
          <div data-part-column>
            <div data-part data-part-start>
              <button type="button" aria-current="true">
                Selected row
              </button>
            </div>
          </div>
          <div data-part-column data-part data-part-self tabIndex={-1} aria-label="Main">
            <header data-part>
              <button type="button">Header</button>
            </header>
            <section data-part>
              <button type="button">Body</button>
            </section>
          </div>
        </div>
      );
    }
    render(<Columns />);
    const main = screen.getByLabelText('Main');
    focus(main);
    expect(move('down')).toBe(true);
    expect(button('Header')).toHaveFocus();
    focus(main);
    expect(move('up')).toBe(false);
    expect(move('left')).toBe(true);
    expect(button('Selected row')).toHaveFocus();
  });

  it('passes over a disabled control to the next one that takes the focus', () => {
    function WithDisabled() {
      const ref = useRef<HTMLDivElement>(null);
      useParts(ref);
      return (
        <div ref={ref}>
          <div data-part>
            <button type="button">Top</button>
          </div>
          <div data-part>
            <button type="button" disabled tabIndex={0}>
              Stale stop
            </button>
            <select disabled aria-label="Session">
              <option>None</option>
            </select>
            <input aria-label="New step" />
          </div>
        </div>
      );
    }
    render(<WithDisabled />);
    focus(button('Top'));
    expect(move('down')).toBe(true);
    expect(screen.getByRole('textbox', { name: 'New step' })).toHaveFocus();
  });

  it('reaches a part that is a control itself, and a thread that holds a draft reply', () => {
    function Review() {
      const ref = useRef<HTMLDivElement>(null);
      useParts(ref);
      return (
        <div ref={ref}>
          <button type="button" data-part>
            Changed since your review
          </button>
          <article data-part data-part-self tabIndex={-1} aria-label="Thread">
            <button type="button">Resolve</button>
            <section data-part data-part-self tabIndex={-1} aria-label="Draft reply">
              <textarea aria-label="Reply" />
            </section>
          </article>
        </div>
      );
    }
    render(<Review />);
    const thread = screen.getByRole('article', { name: 'Thread' });
    focus(thread);
    expect(move('up')).toBe(true);
    expect(button('Changed since your review')).toHaveFocus();
    expect(move('down')).toBe(true);
    expect(thread).toHaveFocus();
    expect(move('down')).toBe(true);
    expect(screen.getByLabelText('Draft reply')).toHaveFocus();
    expect(move('up')).toBe(true);
    expect(thread).toHaveFocus();
  });

  it('takes no move from outside its parts', () => {
    render(
      <>
        <View />
        <button type="button">Outside</button>
      </>,
    );
    focus(button('Outside'));
    expect(move('down')).toBe(false);
  });

  it('keeps a part that holds parts when it has a control of its own, and focuses that control', () => {
    function Code() {
      const ref = useRef<HTMLDivElement>(null);
      useParts(ref);
      return (
        <div ref={ref}>
          <header data-part>
            <button type="button">Header</button>
          </header>
          <table data-part>
            <tbody>
              <tr>
                <td>
                  <button type="button" tabIndex={-1}>
                    Line 1
                  </button>
                </td>
              </tr>
              <tr>
                <td>
                  <div data-part data-part-self tabIndex={-1} aria-label="Thread">
                    <button type="button">In the thread</button>
                  </div>
                </td>
              </tr>
              <tr>
                <td>
                  <button type="button">Line 2</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      );
    }
    render(<Code />);
    focus(button('Header'));
    expect(move('down')).toBe(true);
    expect(button('Line 2')).toHaveFocus();
    expect(move('down')).toBe(true);
    expect(screen.getByLabelText('Thread')).toHaveFocus();
    expect(move('up')).toBe(true);
    expect(button('Line 2')).toHaveFocus();
  });

  it('takes no move that a handler inside it already took', () => {
    function Nested() {
      const ref = useRef<HTMLDivElement>(null);
      const inner = useRef<HTMLDivElement>(null);
      useParts(ref);
      useOwnMoves(inner, () => true);
      return (
        <div ref={ref}>
          <div ref={inner} data-part>
            <button type="button">Inner</button>
          </div>
          <div data-part>
            <button type="button">Below</button>
          </div>
        </div>
      );
    }
    render(<Nested />);
    focus(button('Inner'));
    expect(move('down')).toBe(true);
    expect(button('Inner')).toHaveFocus();
  });

  it('passes over a part that takes the focus itself once it holds parts', () => {
    function Column() {
      const ref = useRef<HTMLDivElement>(null);
      useParts(ref);
      return (
        <div ref={ref}>
          <nav data-part-column data-part>
            <button type="button">File</button>
          </nav>
          <div data-part-column data-part data-part-self tabIndex={-1} aria-label="Column">
            <button type="button">Loose</button>
            <header data-part>
              <button type="button">Header</button>
            </header>
          </div>
        </div>
      );
    }
    render(<Column />);
    focus(button('File'));
    expect(move('right')).toBe(true);
    expect(button('Header')).toHaveFocus();
  });

  describe('with a header above the columns', () => {
    function WithHeader() {
      const ref = useRef<HTMLDivElement>(null);
      useParts(ref);
      return (
        <div ref={ref}>
          <div data-part data-part-header>
            <button type="button">Folder 1</button>
            <button type="button" aria-current="true">
              Folder 2
            </button>
            <button type="button">Folder 3</button>
          </div>
          <nav data-part data-part-column>
            <button type="button">File</button>
          </nav>
          <div data-part data-part-column>
            <button type="button">Line</button>
          </div>
        </div>
      );
    }

    it.each(['File', 'Line'])('moves up from %s to the current item of the header', (name) => {
      render(<WithHeader />);
      focus(button(name));
      expect(move('up')).toBe(true);
      expect(button('Folder 2')).toHaveFocus();
    });

    it('moves down from the header to the first column', () => {
      render(<WithHeader />);
      focus(button('Folder 3'));
      expect(move('down')).toBe(true);
      expect(button('File')).toHaveFocus();
    });

    it('steps through the items of the header, and leaves the view past the last one', () => {
      render(<WithHeader />);
      focus(button('Folder 2'));
      expect(move('left')).toBe(true);
      expect(button('Folder 1')).toHaveFocus();
      expect(move('left')).toBe(false);
      focus(button('Folder 2'));
      expect(move('right')).toBe(true);
      expect(button('Folder 3')).toHaveFocus();
      expect(move('right')).toBe(false);
    });

    it('leaves a move up from the header to the window', () => {
      render(<WithHeader />);
      focus(button('Folder 1'));
      expect(move('up')).toBe(false);
    });
  });
});
