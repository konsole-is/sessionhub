import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { changesView, fileContent } from '../../test/changes.ts';
import { issueItem, prItem, waitingComment } from '../../test/git.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { reviewComment, reviewView } from '../../test/reviews.ts';
import { SessionView, type Tab } from './SessionView.tsx';

const view = (tab: Tab, onTab = vi.fn(), current = session()) => (
  <SessionView
    session={current}
    childCount={0}
    runningBelow={0}
    tab={tab}
    onTab={onTab}
    focus={null}
    onFocusHandled={vi.fn()}
    shell={{ busy: false, error: null, open: vi.fn() }}
    onOpenSettings={vi.fn()}
    onShowSession={vi.fn()}
    onOpenThreads={vi.fn()}
    connectionEpoch={1}
    shellPlacement={[]}
    onShellPlacement={vi.fn()}
    side={null}
    onSide={vi.fn()}
  />
);

const bridge = () =>
  installBridge({
    'terminals.list': () => [],
    'changes.get': () => changesView(),
    'files.read': () => ({ content: fileContent }),
  });

describe('SessionView', () => {
  it('keeps navigation first when Activity opens, and restores it when changing views', async () => {
    bridge();
    const user = userEvent.setup();
    const { rerender } = renderWithQueries(view('changes'));
    const tabs = () => within(screen.getByRole('tablist', { name: 'Side column' }));
    await screen.findByRole('tab', { name: 'Navigation', selected: true });
    await user.click(tabs().getByRole('tab', { name: 'Activity' }));
    expect(tabs().getAllByRole('tab')[0]).toHaveTextContent('Navigation');
    expect(screen.queryByRole('navigation', { name: 'Changed files' })).toBeNull();
    rerender(view('git'));
    expect(await screen.findByRole('tab', { name: 'Navigation', selected: true })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Minimize session panel' })).toBeVisible();
  });

  it('keeps older Activity pages across panel and session tabs and pauses hidden refreshes', async () => {
    const { request } = installBridge({
      'terminals.list': () => [],
      'changes.get': () => changesView(),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
      'activity.list': ({ before }) => ({
        entries: [
          {
            sessionId: 's1',
            at: 1000,
            id: before ? 1 : 2,
            text: before ? 'Started the build' : 'Finished the build',
            tone: 'info',
          },
        ],
        hasOlder: !before,
      }),
      'overview.get': () => ({
        session: session(),
        status: null,
        lastMessage: null,
        children: [],
        artifacts: [],
        activity: [],
        activitySummary: { attentionAt: null, latestOwnerMessageId: null },
      }),
    });
    const user = userEvent.setup();
    const { client, rerender } = renderWithQueries(view('changes'));
    await user.click(await screen.findByRole('tab', { name: 'Activity' }));
    await user.click(await screen.findByRole('button', { name: 'Show older' }));
    expect(await screen.findByText('Started the build')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: 'Navigation' }));
    request.mockClear();
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    expect(request).not.toHaveBeenCalledWith('activity.list', expect.anything());
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.getByText('Started the build')).toBeVisible();

    rerender(view('git'));
    expect(await screen.findByRole('tab', { name: 'Navigation', selected: true })).toBeVisible();
    request.mockClear();
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    expect(request).not.toHaveBeenCalledWith('activity.list', expect.anything());
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.getByText('Started the build')).toBeVisible();

    rerender(view('terminal'));
    rerender(view('git'));
    await user.click(await screen.findByRole('tab', { name: 'Activity' }));
    expect(screen.getByText('Started the build')).toBeVisible();
  });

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

  it('shows a dot on the Git tab while anything waits for the owner', async () => {
    installBridge({
      'terminals.list': () => [],
      'git.get': () => ({
        items: [prItem(5, { waiting: [waitingComment('a'), waitingComment('b')] }), issueItem(7)],
        hosts: [],
        threads: [],
      }),
    });
    renderWithQueries(view('terminal'));
    expect(await screen.findByRole('img', { name: '2 things wait for you' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Git/ })).toContainElement(
      screen.getByRole('img', { name: '2 things wait for you' }),
    );
  });

  it('shows no dot on the Git tab for what waits in a live child session', async () => {
    const { request } = installBridge({
      'terminals.list': () => [],
      'sessions.list': () => [session(), session({ id: 'child', parentId: session().id })],
      'git.get': () => ({
        items: [
          prItem(5, { waiting: [waitingComment('a')] }),
          prItem(6, {
            ownerSessionId: 'child',
            sessionIds: ['child'],
            waiting: [waitingComment('b')],
          }),
        ],
        hosts: [],
        threads: [],
      }),
    });
    renderWithQueries(view('terminal'));
    await waitFor(() => expect(request).toHaveBeenCalledWith('sessions.list', expect.anything()));
    expect(await screen.findByRole('img', { name: '1 thing waits for you' })).toBeInTheDocument();
  });

  it('keeps the terminals in their own look while the Overview tab shows', async () => {
    installBridge({
      'terminals.list': () => [],
      'overview.get': () => ({
        session: session(),
        status: null,
        lastMessage: null,
        children: [],
        artifacts: [],
        activity: [],
      }),
    });
    const { container } = renderWithQueries(view('overview'));
    const section = (element: Element) =>
      element.closest('[data-section]')!.getAttribute('data-section');
    expect(section(await screen.findByText('The agent is not running.'))).toBe('terminals');
    await waitFor(() =>
      expect(section(container.querySelector('[data-main-scroller]')!)).toBe('overview'),
    );
  });

  it('puts the tab row above the main column of the workspace, beside the side panel', () => {
    bridge();
    renderWithQueries(view('terminal'));
    const tabs = screen.getByRole('tablist', { name: 'Session views' });
    const main = screen.getByRole('region', { name: 'Agent terminal' }).parentElement!;
    expect(main).toContainElement(tabs);
    expect(main).not.toContainElement(screen.getByRole('tablist', { name: 'Side column' }));
  });

  it('keeps focus on the session tab when the panel changes', () => {
    bridge();
    const { rerender } = renderWithQueries(view('terminal'));
    const tabs = screen.getByRole('tablist', { name: 'Session views' });
    const git = screen.getByRole('tab', { name: 'Git' });
    act(() => git.focus());
    rerender(view('git'));
    expect(screen.getByRole('tablist', { name: 'Session views' })).toBe(tabs);
    expect(
      screen.getByRole('region', { name: 'Agent terminal', hidden: true }).parentElement,
    ).not.toContainElement(tabs);
    expect(git).toHaveFocus();
    const changes = screen.getByRole('tab', { name: 'Changes' });
    act(() => changes.focus());
    rerender(view('changes'));
    expect(changes).toHaveFocus();
  });

  it('names the panel of each tab, and opens a tab on a click', async () => {
    bridge();
    const onTab = vi.fn();
    renderWithQueries(view('terminal', onTab));
    const terminal = screen.getByRole('tab', { name: 'Terminal' });
    expect(document.getElementById(terminal.getAttribute('aria-controls')!)).toHaveAttribute(
      'role',
      'tabpanel',
    );
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Overview' }));
    expect(onTab).toHaveBeenLastCalledWith('overview');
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

  describe('of a review session', () => {
    const reviewSession = session({
      review: { slug: 'acme/widgets-api', number: 171, title: 'Retry restores', author: 'dana' },
    });
    const reviewBridge = () =>
      installBridge({
        'terminals.list': () => [],
        'reviews.get': () => reviewView(),
        'reviews.readFile': () => ({ content: fileContent }),
      });

    it.each(['review', 'reviews'] as const)(
      'shows review phases in %s before the first agent report',
      async (tab) => {
        installBridge({
          'terminals.list': () => [],
          'reviews.get': () => reviewView(),
          'reviews.readFile': () => ({ content: fileContent }),
          'overview.get': () => ({
            session: reviewSession,
            status: null,
            reviewPhases: [{ title: 'Review the pull request', state: 'waiting' }],
            lastMessage: null,
            children: [],
            artifacts: [],
            activity: [],
          }),
        });
        const user = userEvent.setup();
        renderWithQueries(view(tab, vi.fn(), reviewSession));
        await user.click(await screen.findByRole('tab', { name: 'Phases' }));
        const phases = screen.getByRole('region', { name: 'Phases' });
        expect(phases).toHaveTextContent('Review the pull request · Waits for you');
      },
    );

    it('keeps the Phases scroll position across panel tabs and review views', async () => {
      installBridge({
        'terminals.list': () => [],
        'reviews.get': () => reviewView(),
        'reviews.readFile': () => ({ content: fileContent }),
        'overview.get': () => ({
          session: reviewSession,
          status: {
            summary: 'Working',
            phases: [{ title: 'Build the column', state: 'doing' }],
            diagram: null,
            at: 1000,
          },
          lastMessage: null,
          children: [],
          artifacts: [],
          activity: [],
        }),
      });
      const user = userEvent.setup();
      const { rerender } = renderWithQueries(view('review', vi.fn(), reviewSession));
      const scroller = () =>
        within(screen.getByRole('region', { name: 'Phases' }))
          .getByText('Build the column')
          .closest('[data-list-scroller]')!;
      await user.click(await screen.findByRole('tab', { name: 'Phases' }));
      scroller().scrollTop = 137;
      await user.click(screen.getByRole('tab', { name: 'Files' }));
      await user.click(screen.getByRole('tab', { name: 'Activity' }));
      await user.click(screen.getByRole('tab', { name: 'Phases' }));
      expect(scroller().scrollTop).toBe(137);

      rerender(view('reviews', vi.fn(), reviewSession));
      await user.click(await screen.findByRole('tab', { name: 'Phases' }));
      expect(scroller().scrollTop).toBe(137);
      scroller().scrollTop = 218;
      rerender(view('review', vi.fn(), reviewSession));
      expect(await screen.findByRole('tab', { name: 'Files', selected: true })).toBeVisible();
      await user.click(screen.getByRole('tab', { name: 'Phases' }));
      expect(scroller().scrollTop).toBe(218);
    });

    it('shows the Changes tab and no Git tab', () => {
      reviewBridge();
      renderWithQueries(view('terminal', vi.fn(), reviewSession));
      expect(
        within(screen.getByRole('tablist', { name: 'Session views' }))
          .getAllByRole('tab')
          .map((tab) => tab.textContent),
      ).toEqual(['Terminal', 'Overview', 'Changes', 'Reviews']);
    });

    it('opens the review view on a click on Changes', async () => {
      reviewBridge();
      const onTab = vi.fn();
      const { rerender } = renderWithQueries(view('terminal', onTab, reviewSession));
      await userEvent.setup().click(screen.getByRole('tab', { name: 'Changes' }));
      expect(onTab).toHaveBeenLastCalledWith('review');
      rerender(view('review', onTab, reviewSession));
      expect(await screen.findByRole('region', { name: 'Review' })).toBeInTheDocument();
      const side = within(screen.getByRole('tablist', { name: 'Side column' }));
      expect(side.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
        'Files',
        'Your review',
        'Activity',
      ]);
      expect(screen.getByRole('button', { name: 'Minimize session panel' })).toBeVisible();
    });

    it('passes a file link on to the review view', async () => {
      reviewBridge();
      const onFocusHandled = vi.fn();
      Element.prototype.scrollIntoView = vi.fn();
      renderWithQueries(
        <SessionView
          session={reviewSession}
          childCount={0}
          runningBelow={0}
          tab="changes"
          onTab={vi.fn()}
          focus={{ path: 'retry.go', line: 5, nonce: 1 }}
          onFocusHandled={onFocusHandled}
          shell={{ busy: false, error: null, open: vi.fn() }}
          onOpenSettings={vi.fn()}
          onShowSession={vi.fn()}
          onOpenThreads={vi.fn()}
          connectionEpoch={1}
          shellPlacement={[]}
          onShellPlacement={vi.fn()}
          side={null}
          onSide={vi.fn()}
        />,
      );
      await waitFor(() => expect(onFocusHandled).toHaveBeenCalled());
    });

    it('shows Reviews for the Git tab, and counts the suggestions to decide on it', async () => {
      installBridge({
        'terminals.list': () => [],
        'reviews.get': () =>
          reviewView({
            comments: [
              reviewComment({ id: 1, state: 'proposed', origin: 'agent' }),
              reviewComment({ id: 2, state: 'proposed', origin: 'agent', outdated: true }),
            ],
          }),
      });
      renderWithQueries(view('git', vi.fn(), reviewSession));
      expect(
        await screen.findByRole('tab', { name: /Reviews.*1 suggestion to decide/ }),
      ).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByRole('tablist', { name: 'Reviews' })).toBeVisible();
    });

    it('shows the review view for the Changes tab, as its shortcut asks', async () => {
      reviewBridge();
      renderWithQueries(view('changes', vi.fn(), reviewSession));
      expect(screen.getByRole('tab', { name: 'Changes' })).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByRole('region', { name: 'Review' })).toBeInTheDocument();
    });
  });
});
