import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useArrowList } from './useArrowList.ts';

function List({
  names,
  current,
  orientation,
  onStep,
}: {
  names: string[];
  current?: string;
  orientation?: 'vertical' | 'horizontal';
  onStep?: (item: HTMLElement) => void;
}) {
  const ref = useRef<HTMLUListElement>(null);
  useArrowList(ref, { items: '[data-item]', orientation, onStep });
  return (
    <>
      <button type="button">Before</button>
      <ul ref={ref}>
        {names.map((name) => (
          <li key={name}>
            <button type="button" data-item aria-current={name === current ? 'true' : undefined}>
              {name}
            </button>
          </li>
        ))}
      </ul>
      <button type="button">After</button>
    </>
  );
}

// A link that a row loads by itself, after the list rendered.
function LateLink({ name, ready }: { name: string; ready: Promise<void> }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    void ready.then(() => setShown(true));
  }, [ready]);
  return shown ? <a href={`#${name}`}>{`${name} link`}</a> : null;
}

function Rows({ names, ready }: { names: string[]; ready: Promise<void> }) {
  const ref = useRef<HTMLUListElement>(null);
  useArrowList(ref, { items: '[data-row]', rows: true });
  return (
    <ul ref={ref}>
      {names.map((name) => (
        <li key={name} data-row aria-label={name}>
          <LateLink name={name} ready={ready} />
        </li>
      ))}
    </ul>
  );
}

const button = (name: string) => screen.getByRole('button', { name });
const stops = () =>
  screen
    .getAllByRole('button')
    .filter((item) => item.hasAttribute('data-item') && item.tabIndex === 0)
    .map((item) => item.textContent);

describe('useArrowList', () => {
  it('passes over a disabled item, and never makes it the Tab stop', async () => {
    function WithDisabled() {
      const ref = useRef<HTMLUListElement>(null);
      useArrowList(ref, { items: '[data-item]' });
      return (
        <ul ref={ref}>
          <li>
            <button type="button" data-item disabled aria-current="true">
              Off
            </button>
          </li>
          <li>
            <button type="button" data-item>
              One
            </button>
          </li>
          <li>
            <button type="button" data-item disabled>
              Off again
            </button>
          </li>
          <li>
            <button type="button" data-item>
              Two
            </button>
          </li>
        </ul>
      );
    }
    render(<WithDisabled />);
    expect(button('One').tabIndex).toBe(0);
    const user = userEvent.setup();
    act(() => button('One').focus());
    await user.keyboard('{ArrowDown}');
    expect(button('Two')).toHaveFocus();
  });

  it('keeps one Tab stop when a render changes the item selector and the items', () => {
    function Switching({ kind }: { kind: 'a' | 'b' }) {
      const ref = useRef<HTMLUListElement>(null);
      useArrowList(ref, { items: `[data-${kind}]` });
      const names = kind === 'a' ? ['A1', 'A2'] : ['B1', 'B2', 'B3'];
      return (
        <ul ref={ref}>
          {names.map((name) => (
            <li key={name}>
              <button
                type="button"
                {...{ [`data-${kind}`]: '' }}
                aria-current={name === 'B2' ? 'true' : undefined}
              >
                {name}
              </button>
            </li>
          ))}
        </ul>
      );
    }
    const { rerender } = render(<Switching kind="a" />);
    rerender(<Switching kind="b" />);
    expect(screen.getAllByRole('button').map((item) => item.tabIndex)).toEqual([-1, 0, -1]);
  });

  it('keeps a control that a row adds later out of the Tab order of the rows that are not the stop', async () => {
    let load!: () => void;
    const ready = new Promise<void>((resolve) => (load = resolve));
    render(<Rows names={['One', 'Two']} ready={ready} />);
    await act(async () => load());
    expect(screen.getByRole('link', { name: 'One link' })).not.toHaveAttribute('tabindex');
    expect(screen.getByRole('link', { name: 'Two link' })).toHaveAttribute('tabindex', '-1');
  });

  it('moves between the items with Down and Up', async () => {
    render(<List names={['One', 'Two', 'Three']} />);
    const user = userEvent.setup();
    act(() => button('One').focus());
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(button('Three')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(button('Two')).toHaveFocus();
  });

  it('goes to the first and the last item with Home and End', async () => {
    render(<List names={['One', 'Two', 'Three']} />);
    const user = userEvent.setup();
    act(() => button('Two').focus());
    await user.keyboard('{End}');
    expect(button('Three')).toHaveFocus();
    await user.keyboard('{Home}');
    expect(button('One')).toHaveFocus();
  });

  it('does not wrap around at the ends', async () => {
    render(<List names={['One', 'Two']} />);
    const user = userEvent.setup();
    act(() => button('Two').focus());
    await user.keyboard('{ArrowDown}');
    expect(button('Two')).toHaveFocus();
    act(() => button('One').focus());
    await user.keyboard('{ArrowUp}');
    expect(button('One')).toHaveFocus();
  });

  it('is one Tab stop: the current item, then the item that last had the focus', async () => {
    render(<List names={['One', 'Two', 'Three']} current="Two" />);
    expect(stops()).toEqual(['Two']);
    const user = userEvent.setup();
    act(() => button('Two').focus());
    await user.keyboard('{ArrowDown}');
    expect(stops()).toEqual(['Three']);
    await user.tab();
    expect(button('After')).toHaveFocus();
    await user.tab({ shift: true });
    expect(button('Three')).toHaveFocus();
  });

  it('makes the first item the Tab stop when the stop leaves the list', async () => {
    const { rerender } = render(<List names={['One', 'Two', 'Three']} />);
    const user = userEvent.setup();
    act(() => button('Three').focus());
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    rerender(<List names={['One', 'Two']} />);
    expect(stops()).toEqual(['One']);
  });

  it('leaves an arrow with a modifier alone', async () => {
    render(<List names={['One', 'Two']} />);
    const user = userEvent.setup();
    act(() => button('One').focus());
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(button('One')).toHaveFocus();
  });

  it('uses Left and Right in a list that goes across', async () => {
    render(<List names={['One', 'Two']} orientation="horizontal" />);
    const user = userEvent.setup();
    act(() => button('One').focus());
    await user.keyboard('{ArrowDown}');
    expect(button('One')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(button('Two')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(button('One')).toHaveFocus();
  });

  it('tells onStep about the item that a key moved to', async () => {
    const onStep = vi.fn();
    render(<List names={['One', 'Two']} onStep={onStep} />);
    const user = userEvent.setup();
    act(() => button('One').focus());
    await user.keyboard('{ArrowDown}');
    expect(onStep).toHaveBeenCalledWith(button('Two'));
  });
});
