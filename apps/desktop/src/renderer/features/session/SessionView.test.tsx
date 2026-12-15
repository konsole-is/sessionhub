import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { changesView, fileContent } from '../../test/changes.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SessionView, type Tab } from './SessionView.tsx';

const view = (tab: Tab, onTab = vi.fn()) => (
  <SessionView
    session={session()}
    childCount={0}
    tab={tab}
    onTab={onTab}
    focus={null}
    onFocusHandled={vi.fn()}
    shell={{ busy: false, error: null, open: vi.fn() }}
    onOpenSettings={vi.fn()}
    onShowSession={vi.fn()}
    onOpenThreads={vi.fn()}
    connectionEpoch={1}
  />
);

const bridge = () =>
  installBridge({
    'terminals.list': () => [],
    'changes.get': () => changesView(),
    'files.read': () => ({ content: fileContent }),
  });

describe('SessionView', () => {
  it('keeps a comment draft in the Changes tab across a switch to another tab', async () => {
    bridge();
    const { rerender } = renderWithQueries(view('changes'));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.type(screen.getByRole('textbox', { name: /on line 5/ }), 'Name the constant');
    rerender(view('terminal'));
    rerender(view('changes'));
    expect(screen.getByRole('textbox', { name: /on line 5/ })).toHaveValue('Name the constant');
  });

  it('moves between tabs with the arrow keys, and each tab names its panel', async () => {
    bridge();
    const onTab = vi.fn();
    renderWithQueries(view('terminal', onTab));
    const terminal = screen.getByRole('tab', { name: 'Terminal' });
    expect(document.getElementById(terminal.getAttribute('aria-controls')!)).toHaveAttribute(
      'role',
      'tabpanel',
    );
    terminal.focus();
    const user = userEvent.setup();
    await user.keyboard('{ArrowRight}');
    expect(onTab).toHaveBeenLastCalledWith('overview');
    await user.keyboard('{ArrowLeft}');
    expect(onTab).toHaveBeenLastCalledWith('changes');
  });

  it('stops refetching the hidden Changes tab, and catches up when it shows again', async () => {
    const { request } = bridge();
    const { rerender, client } = renderWithQueries(view('changes'));
    await screen.findByRole('button', { name: 'Select line 5' });
    const fetches = () => request.mock.calls.filter(([method]) => method === 'changes.get').length;
    const before = fetches();
    rerender(view('terminal'));
    await act(() => client.invalidateQueries({ queryKey: ['changes'] }));
    expect(fetches()).toBe(before);
    rerender(view('changes'));
    await waitFor(() => expect(fetches()).toBe(before + 1));
  });

  describe('with fake timers', () => {
    afterEach(() => vi.useRealTimers());

    it('keeps a draft in the Changes tab after it stays hidden for more than 5 minutes', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      bridge();
      const { rerender } = renderWithQueries(view('changes'));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
      await user.type(screen.getByRole('textbox', { name: /on line 5/ }), 'Name the constant');
      rerender(view('terminal'));
      await act(async () => vi.advanceTimersByTime(6 * 60_000));
      rerender(view('terminal'));
      rerender(view('changes'));
      expect(screen.getByRole('textbox', { name: /on line 5/ })).toHaveValue('Name the constant');
    });
  });

  it('keeps the Changes view and its draft when a refetch fails, and shows the error', async () => {
    let fail = false;
    installBridge({
      'terminals.list': () => [],
      'changes.get': () => {
        if (fail) throw new Error('The daemon stopped');
        return changesView();
      },
      'files.read': () => ({ content: fileContent }),
    });
    const { rerender, client } = renderWithQueries(view('changes'));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.type(screen.getByRole('textbox', { name: /on line 5/ }), 'Name the constant');
    rerender(view('terminal'));
    await act(() => client.invalidateQueries({ queryKey: ['changes'] }));
    fail = true;
    rerender(view('changes'));
    expect(await screen.findByText('The daemon stopped')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /on line 5/ })).toHaveValue('Name the constant');
  });
});
