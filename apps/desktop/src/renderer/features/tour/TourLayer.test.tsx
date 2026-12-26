import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from '../../components/Dialog.tsx';
import type { TourStop } from './tour.ts';
import { TourLayer } from './TourLayer.tsx';

const place = { kind: 'launcher', starts: 'session' } as const;
const stops: TourStop[] = [
  { id: 'list', place, target: 'list', title: 'The list', text: 'All of it.' },
  {
    id: 'question',
    place,
    target: 'side',
    live: 'question',
    title: 'The question',
    text: 'It asks.',
    tryIt: 'Try it: answer.',
  },
  {
    id: 'last',
    place,
    target: 'side',
    title: 'The end',
    text: 'Go on.',
    action: { label: 'Open this setting', settings: 'autofix' },
  },
];

const onLeave = vi.fn();
const answered = vi.fn();
const outside = vi.fn();

function Page({ startAt = 0, children }: { startAt?: number; children?: React.ReactNode }) {
  const [index, setIndex] = useState(startAt);
  return (
    <>
      <div data-tour="list">
        <button onClick={outside}>A session</button>
      </div>
      <div data-tour="side">
        <button onClick={outside}>Activity</button>
        <div data-tour="question">
          <button onClick={answered}>Yes</button>
          <textarea aria-label="Reply" />
        </div>
      </div>
      {children}
      <TourLayer stops={stops} index={index} onIndex={setIndex} onLeave={onLeave} />
    </>
  );
}

const card = () => screen.getByRole('dialog', { name: /The / });
const title = () => within(card()).getByRole('heading').textContent;

beforeEach(() => {
  // jsdom has no layout, and a part without a size counts as missing.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 100, 50),
  );
  onLeave.mockClear();
  answered.mockClear();
  outside.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('TourLayer', () => {
  it('says that the data is not real, where the stop is, and what it explains', () => {
    render(<Page />);
    expect(screen.getByText('Demo data. Nothing here is real.')).toBeVisible();
    expect(card()).toHaveAccessibleDescription(/All of it\./);
    expect(within(card()).getByText('1 of 3')).toBeVisible();
  });

  it('scrolls to the element of a stop once, and again when it grows', async () => {
    const scrolled: Array<string | undefined> = [];
    Element.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset.tour);
    };
    try {
      const frames = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      render(<Page />);
      await frames();
      expect(scrolled).toEqual(['list']);
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(
        new DOMRect(0, 0, 100, 200),
      );
      await frames();
      expect(scrolled).toEqual(['list', 'list']);
      await userEvent.click(screen.getByRole('button', { name: 'Next' }));
      await frames();
      expect(scrolled).toEqual(['list', 'list', 'side']);
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('explains each mark of the legend of a stop', () => {
    const legend = [{ mark: <i data-testid="mark" />, label: 'Idle', text: 'It finished.' }];
    render(
      <TourLayer
        stops={[{ ...stops[0]!, legend }]}
        index={0}
        onIndex={() => {}}
        onLeave={onLeave}
      />,
    );
    const row = within(card()).getByRole('listitem');
    expect(row).toHaveTextContent('Idle');
    expect(row).toHaveTextContent('It finished.');
    expect(within(row).getByTestId('mark')).toBeInTheDocument();
    expect(card()).toHaveAccessibleDescription(/Idle.*It finished\./);
  });

  it('goes on and back with the buttons', async () => {
    const user = userEvent.setup();
    render(<Page />);
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(title()).toBe('The question');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(title()).toBe('The list');
  });

  it('goes on with Right Arrow and Enter, and back with Left Arrow', async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.keyboard('{ArrowLeft}');
    expect(title()).toBe('The list');
    await user.keyboard('{ArrowRight}');
    expect(title()).toBe('The question');
    await user.keyboard('{Enter}');
    expect(title()).toBe('The end');
    await user.keyboard('{ArrowLeft}');
    expect(title()).toBe('The question');
  });

  it('lets Enter press the button that has the focus', async () => {
    const user = userEvent.setup();
    render(<Page startAt={1} />);
    screen.getByRole('button', { name: 'Back' }).focus();
    await user.keyboard('{Enter}');
    expect(title()).toBe('The list');
  });

  it('leaves with Escape and with Leave tour', async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Leave tour' }));
    expect(onLeave.mock.calls).toEqual([[null], [null]]);
  });

  it('leaves at the end, by the action of the stop or by the way back', async () => {
    const user = userEvent.setup();
    render(<Page startAt={2} />);
    await user.click(screen.getByRole('button', { name: 'Open this setting' }));
    expect(onLeave).toHaveBeenLastCalledWith(stops[2]!.action);
    await user.click(screen.getByRole('button', { name: 'Back to sessionhub' }));
    expect(onLeave).toHaveBeenLastCalledWith(null);
  });

  it('leaves the keys to a text field that the stop opens', async () => {
    const user = userEvent.setup();
    render(<Page startAt={1} />);
    await user.click(screen.getByRole('textbox', { name: 'Reply' }));
    await user.keyboard('ab{ArrowLeft}c{Enter}{Escape}');
    expect(screen.getByRole('textbox', { name: 'Reply' })).toHaveValue('ac\nb');
    expect(title()).toBe('The question');
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('gives clicks only to the live element', () => {
    render(<Page startAt={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'A session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(outside).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    expect(answered).toHaveBeenCalledOnce();
  });

  it('gives no click to the page at a stop that explains only', () => {
    render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: 'A session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    expect(outside).not.toHaveBeenCalled();
    expect(answered).not.toHaveBeenCalled();
  });

  it('scrolls the element that the stop explains, and nothing else', () => {
    const { container } = render(<Page />);
    const shield = container.querySelector('[data-tour-shield]')!;
    const scroller = (name: string) => {
      const element = container.querySelector<HTMLElement>(`[data-tour="${name}"]`)!;
      element.style.overflowY = 'auto';
      Object.defineProperty(element, 'scrollHeight', { value: 500 });
      Object.defineProperty(element, 'clientHeight', { value: 100 });
      return element;
    };
    const wheelOver = (element: HTMLElement) => {
      // jsdom has no layout, so it cannot find an element by its point.
      document.elementsFromPoint = () => [shield, element.querySelector('button')!, element];
      fireEvent.wheel(shield, { deltaY: 40 });
    };
    const list = scroller('list');
    const side = scroller('side');
    wheelOver(list);
    wheelOver(side);
    expect(list.scrollTop).toBe(40);
    expect(side.scrollTop).toBe(0);
  });

  it('leaves the window buttons in use', () => {
    const close = vi.fn();
    render(
      <Page>
        <header data-title-bar>
          <button onClick={close}>Close</button>
        </header>
      </Page>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps Tab in the card and the live element', async () => {
    const user = userEvent.setup();
    render(<Page startAt={1} />);
    const seen = new Set<string>();
    for (let press = 0; press < 12; press++) {
      await user.tab();
      const at = document.activeElement!;
      seen.add(at.getAttribute('aria-label') ?? at.textContent!);
    }
    expect([...seen].sort()).toEqual(['Back', 'Leave tour', 'Next', 'Reply', 'Yes']);
  });

  it('takes the focus on each stop, and back from the page', async () => {
    const user = userEvent.setup();
    render(<Page />);
    expect(card()).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(card()).toHaveFocus();
    act(() => screen.getByRole('button', { name: 'A session' }).focus());
    expect(card()).toHaveFocus();
  });

  it('keeps its keys and an open dialog of the app', async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(
      <Page>
        <Dialog label="Open a repo" onClose={close}>
          <input aria-label="Repo" />
        </Dialog>
      </Page>,
    );
    act(() => screen.getByRole('textbox', { name: 'Repo' }).focus());
    await user.keyboard('{Escape}');
    expect(close).not.toHaveBeenCalled();
    expect(onLeave).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('shows the card without a highlight when the element does not show in two seconds', () => {
    vi.useFakeTimers();
    const missing: TourStop[] = [{ ...stops[0]!, target: 'nowhere' }, stops[1]!];
    const { container } = render(
      <TourLayer stops={missing} index={0} onIndex={() => {}} onLeave={onLeave} />,
    );
    const root = container.querySelector<HTMLElement>('[data-tour-layer]')!;
    act(() => void vi.advanceTimersByTime(1_900));
    expect(root.dataset.tourLayer).toBe('searching');
    act(() => void vi.advanceTimersByTime(200));
    expect(root.dataset.tourLayer).toBe('missing');
    fireEvent.click(screen.getByRole('button', { name: 'Leave tour' }));
    expect(onLeave).toHaveBeenCalledOnce();
  });

  it.each([
    ['without a size', new DOMRect()],
    ['outside the window', new DOMRect(0, -200, 100, 50)],
  ])('shows the card without a highlight for an element %s', (_, rect) => {
    vi.useFakeTimers();
    const { container } = render(<Page />);
    vi.spyOn(
      container.querySelector<HTMLElement>('[data-tour="list"]')!,
      'getBoundingClientRect',
    ).mockReturnValue(rect);
    act(() => void vi.advanceTimersByTime(2_100));
    expect(container.querySelector('[data-tour-layer="missing"]')).toBeInTheDocument();
  });

  it('does not count an element in a hidden tab as shown', () => {
    const { container } = render(
      <>
        <div hidden>
          <div data-tour="list" />
        </div>
        <TourLayer stops={stops} index={0} onIndex={() => {}} onLeave={onLeave} />
      </>,
    );
    expect(container.querySelector('[data-tour-layer="searching"]')).toBeInTheDocument();
  });
});
