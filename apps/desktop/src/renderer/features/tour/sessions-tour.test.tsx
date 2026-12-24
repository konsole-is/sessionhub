import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectQueries } from '../../api/queries.ts';
import { isDone, stateLabel } from '../../components/sessionState.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { demoSessions } from './demo/story.ts';
import { sessionsTour } from './sessions-tour.tsx';
import { startDemo } from './start-demo.ts';
import { TourPage } from './TourPage.tsx';

const printed = vi.hoisted((): string[] => []);
// jsdom has no canvas, so xterm.js cannot draw. The fake keeps what the terminal prints.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    buffer = { active: { type: 'normal' }, onBufferChange() {} };
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    onData() {}
    onResize() {}
    focus() {}
    hasSelection() {
      return false;
    }
    write(data: string) {
      printed.push(data);
    }
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

const { stops } = sessionsTour;
const at = (id: string) => stops.findIndex((stop) => stop.id === id);

let refused: string[];

function show(startAt = 0) {
  const fake = startDemo(sessionsTour);
  const request = fake.bridge.request;
  fake.bridge.request = async (method, params) => {
    try {
      return await request(method, params);
    } catch (error) {
      refused.push((error as Error).message);
      throw error;
    }
  };
  window.sessionhub = fake.bridge;
  const onLeave = vi.fn();
  const { client } = renderWithQueries(
    <TourPage tour={sessionsTour} startAt={startAt} onLeave={onLeave} />,
  );
  connectQueries(client);
  return { onLeave };
}

const layer = () => document.querySelector<HTMLElement>('[data-tour-layer]')!;
const found = () => waitFor(() => expect(layer().dataset.tourLayer).toBe('shown'));
/** The shown element of that name. A tab that does not show keeps its elements. */
const part = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)].find(
    (element) => !element.closest('[hidden]'),
  )!;

beforeEach(() => {
  refused = [];
  printed.length = 0;
  localStorage.clear();
  // jsdom has no layout, and a part without a size counts as missing.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute('data-title-bar')
      ? new DOMRect(0, 0, 1200, 32)
      : new DOMRect(0, 32, 1200, 700);
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the sessions tour', () => {
  it('keeps to seven stops and two sentences in each', () => {
    expect(stops.length).toBeLessThanOrEqual(7);
    for (const { text } of stops) expect(text.match(/[.!?](\s|$)/g)!.length).toBeLessThanOrEqual(2);
  });

  it('finds the element of each stop, and gets an answer to each request', async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, 'error');
    const { onLeave } = show();
    await screen.findByRole('heading', { name: 'Keep the cart after sign-in' });
    for (const stop of stops) {
      expect(screen.getByRole('heading', { name: stop.title })).toBeInTheDocument();
      await found();
      if (stop.live) await waitFor(() => expect(part(stop.live!)).toBeDefined());
      await user.keyboard('{ArrowRight}');
    }
    expect(onLeave).toHaveBeenCalledExactlyOnceWith(null);
    expect(refused).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('explains the state of every session in the list', () => {
    show(at('sidebar'));
    const dots = screen
      .getByRole('dialog', { name: 'All your sessions' })
      .querySelectorAll('[role="img"]');
    const states = demoSessions(0).map((session) =>
      isDone(session) ? 'Done' : stateLabel[session.state],
    );
    expect([...dots].map((dot) => dot.getAttribute('aria-label')).sort()).toEqual(
      [...new Set(states)].sort(),
    );
    expect(dots).toHaveLength(5);
  });

  it('goes back to the first stop through each place', async () => {
    const user = userEvent.setup();
    show(stops.length - 1);
    for (const stop of stops.toReversed()) {
      expect(screen.getByRole('heading', { name: stop.title })).toBeInTheDocument();
      await found();
      await user.keyboard('{ArrowLeft}');
    }
    expect(screen.getByRole('dialog', { name: 'Open a repo' })).toBeInTheDocument();
  });

  it('shows the Artifacts tab beside the terminal', async () => {
    show(at('answer'));
    await found();
    expect(
      await within(part('session-terminal')).findByRole('tab', { name: /^Artifacts/ }),
    ).toBeInTheDocument();
  });

  it('gives the answer of the user to the agent, which goes on', async () => {
    const user = userEvent.setup();
    show(at('answer'));
    await waitFor(() => expect(part('session-question')).toBeDefined());
    await user.click(within(part('session-question')).getByRole('button', { name: '30 days' }));
    await waitFor(() => expect(part('session-question')).toBeUndefined());
    await waitFor(
      () => expect(printed.join('')).toMatch(/> 30 days[^]*cart now stays for 30 days/),
      {
        timeout: 3_000,
      },
    );
    expect(layer().dataset.tourLayer).toBe('shown');
    expect(refused).toEqual([]);
  });

  it('shows an open phase with links, before and after the answer', async () => {
    const user = userEvent.setup();
    show(at('overview'));
    await found();
    const overview = () => within(part('session-overview'));
    const steps = (name: string) => within(overview().getByRole('list', { name }));
    const waiting = steps('Keep the cart of a guest');
    for (const name of ['acme/storefront#214', 'Preview: the merged cart', 'guest-cart.ts'])
      expect(waiting.getByRole('link', { name })).toBeInTheDocument();
    await user.click(overview().getByRole('button', { name: '30 days' }));
    await waitFor(() =>
      expect(
        steps('Get the pull request merged').getByRole('link', { name: 'acme/storefront#214' }),
      ).toBeInTheDocument(),
    );
  });

  it('answers a comment on a line', async () => {
    const user = userEvent.setup();
    show(at('changes'));
    const line = await screen.findByRole('button', { name: 'Select line 5' });
    fireEvent.click(line, { detail: 0 });
    await user.type(await screen.findByRole('textbox'), 'Why a map?');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Why a map?')).toBeInTheDocument();
    expect(
      await screen.findByText(/^This answer is part of the demo/, {}, { timeout: 3_000 }),
    ).toBeInTheDocument();
    expect(refused).toEqual([]);
  });

  it('has an answer for the actions beside the comments', async () => {
    const user = userEvent.setup();
    show(at('changes'));
    await user.click(await screen.findByRole('checkbox', { name: 'Reviewed' }));
    await waitFor(() => expect(screen.getAllByText('1 of 3')).not.toHaveLength(0));
    await user.click(screen.getByRole('checkbox', { name: /Whole group reviewed/ }));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Whole group reviewed' })).toBeChecked(),
    );
    expect(refused).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Open in editor' }));
    expect(await screen.findByText(/^The demo has no files on your disk\./)).toBeInTheDocument();
  });

  it('says that the demo does not listen, and leaves the comment ready to send', async () => {
    const user = userEvent.setup();
    show(at('changes'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select line 5' }), { detail: 0 });
    await user.type(await screen.findByRole('textbox'), 'Why a map?');
    const composer = within(screen.getByRole('textbox').closest<HTMLElement>('[data-composer]')!);
    await user.click(composer.getByRole('button', { name: 'Start listening' }));
    expect(await composer.findByText(/^The demo does not listen\./)).toBeInTheDocument();
    expect(composer.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('leaves the card in reach of a screen reader while the launcher is open', async () => {
    show(at('launcher'));
    expect(await screen.findByRole('dialog', { name: 'Open a repo' })).toBeInTheDocument();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  });

  it('shows the comment that auto-fix handled as finished', async () => {
    show(at('autofix'));
    expect(await screen.findByText(/^You are right\./)).toBeInTheDocument();
    expect(screen.queryByText(/works on it/)).not.toBeInTheDocument();
  });

  it('runs no shortcut of the app', async () => {
    show(at('overview'));
    await found();
    act(() => void fireEvent.keyDown(document.body, { key: ' ', code: 'Space', ctrlKey: true }));
    act(() => void fireEvent.keyDown(document.body, { key: '1', code: 'Digit1', altKey: true }));
    act(() => void fireEvent.keyDown(document.body, { key: ',', code: 'Comma', ctrlKey: true }));
    expect(screen.queryByRole('dialog', { name: 'Open a repo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  });
});
