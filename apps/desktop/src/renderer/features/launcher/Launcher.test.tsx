import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, RpcError, type LauncherEntry } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { Launcher } from './Launcher.tsx';

const entries: LauncherEntry[] = [
  { path: '/work/widgets-api', name: 'widgets-api', kind: 'repo', detail: '~/work/widgets-api' },
  { path: '/work/widgets-web', name: 'widgets-web', kind: 'repo', detail: '~/work/widgets-web' },
];

const client = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

const show = (queries: QueryClient, onStarted = vi.fn()) =>
  render(
    <QueryClientProvider client={queries}>
      <Launcher onClose={vi.fn()} onStarted={onStarted} />
    </QueryClientProvider>,
  );

const searches = (request: ReturnType<typeof installBridge>['request']) =>
  request.mock.calls.filter(([method]) => method === 'launcher.search').length;

describe('Launcher', () => {
  it('searches again each time it opens, so it lists new repositories', async () => {
    const { request } = installBridge({ 'launcher.search': () => entries });
    const queries = client();
    const first = show(queries);
    await screen.findByText('widgets-api');
    first.unmount();
    show(queries);
    await waitFor(() => expect(searches(request)).toBe(2));
  });

  it('starts one session when Enter is pressed twice', async () => {
    const { request } = installBridge({
      'launcher.search': () => entries,
      'sessions.create': () => new Promise(() => {}),
    });
    show(client());
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{Enter}{Enter}');
    expect(request.mock.calls.filter(([method]) => method === 'sessions.create')).toHaveLength(1);
  });

  it('shows the active folder to screen readers through the field', async () => {
    installBridge({ 'launcher.search': () => entries, 'sessions.create': async () => session() });
    show(client());
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{ArrowDown}');
    const field = screen.getByRole('combobox', { name: 'Repo name or path' });
    const active = document.getElementById(field.getAttribute('aria-activedescendant')!);
    expect(active).toHaveAttribute('role', 'option');
    expect(active).toHaveTextContent('widgets-web');
    expect(screen.queryByRole('button', { name: /widgets-web/ })).not.toBeInTheDocument();
  });

  it('starts the folder that is clicked', async () => {
    const { request } = installBridge({
      'launcher.search': () => entries,
      'sessions.create': async () => session({ id: 's9' }),
    });
    const onStarted = vi.fn();
    show(client(), onStarted);
    await userEvent.setup().click(await screen.findByRole('option', { name: /widgets-web/ }));
    expect(request).toHaveBeenCalledWith('sessions.create', {
      cwd: '/work/widgets-web',
      warnIfWorktreeInUse: true,
    });
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith('s9'));
  });

  it('keeps the agent that is starting when Tab is pressed', async () => {
    installBridge({
      'launcher.search': () => entries,
      'config.get': () => defaultConfig(),
      'sessions.create': () => new Promise(() => {}),
    });
    show(client());
    await screen.findByText('widgets-api');
    await screen.findByText('claude');
    const user = userEvent.setup();
    await user.keyboard('{Enter}{Tab}');
    expect(screen.getByText('Starting').parentElement).toHaveTextContent('Starting claude');
  });

  it('keeps the focus in the field when an option is clicked', async () => {
    installBridge({
      'launcher.search': () => entries,
      'sessions.create': () => new Promise(() => {}),
    });
    show(client());
    await userEvent.setup().click(await screen.findByRole('option', { name: /widgets-web/ }));
    expect(screen.getByRole('combobox')).toHaveFocus();
  });

  it('says that no folder matches outside the list', async () => {
    installBridge({ 'launcher.search': () => [] });
    show(client());
    const none = await screen.findByText('No folder matches.');
    expect(screen.getByRole('listbox')).not.toContainElement(none);
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
  });

  it('stays open on Escape while a session starts, so a failure shows', async () => {
    let fail = (_: Error) => {};
    installBridge({
      'launcher.search': () => entries,
      'sessions.create': () => new Promise((_, reject) => (fail = reject)),
    });
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={client()}>
        <Launcher onClose={onClose} onStarted={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{Enter}{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => fail(new Error('The agent did not start')));
    expect(screen.getByText('The agent did not start')).toBeInTheDocument();
  });

  it('starts in the main checkout on Shift+Enter', async () => {
    const { request } = installBridge({
      'launcher.search': () => entries,
      'sessions.create': async () => session({ id: 's9' }),
    });
    show(client());
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{Shift>}{Enter}{/Shift}');
    expect(request).toHaveBeenCalledWith('sessions.create', {
      cwd: '/work/widgets-api',
      inMainCheckout: true,
      warnIfWorktreeInUse: true,
    });
  });

  it('keeps the main checkout after Start anyway on a Shift+Enter start', async () => {
    const { request } = installBridge({
      'launcher.search': () => entries,
      'sessions.create': async (params) => {
        if (!params.warnIfWorktreeInUse) return session({ id: 's9' });
        throw new RpcError('"Login bug" already works in /work/widgets-api', 'worktree_in_use');
      },
    });
    show(client());
    await screen.findByText('widgets-api');
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    await user.click(await screen.findByRole('button', { name: 'Start anyway' }));
    expect(request).toHaveBeenLastCalledWith('sessions.create', {
      cwd: '/work/widgets-api',
      inMainCheckout: true,
    });
  });

  it('lets Tab move the focus to the button that a failed start shows', async () => {
    installBridge({
      'launcher.search': () => entries,
      'config.get': () => ({
        ...defaultConfig(),
        agents: { ...defaultConfig().agents, other: { command: 'other', resume: null } },
      }),
      'sessions.create': async () => {
        throw new RpcError('could not create a worktree: no commit', 'worktree_failed');
      },
    });
    show(client());
    await screen.findByText('widgets-api');
    await screen.findByText('Tab picks another agent');
    const user = userEvent.setup();
    await user.keyboard('{Enter}');
    const button = await screen.findByRole('button', { name: 'Start in the main checkout' });
    await user.tab();
    expect(button).toHaveFocus();
  });

  it('shows a failed worktree creation with a button that starts in the main checkout', async () => {
    const { request } = installBridge({
      'launcher.search': () => entries,
      'sessions.create': async (params) => {
        if (params.inMainCheckout) return session({ id: 's9' });
        throw new RpcError('could not create a worktree: no commit', 'worktree_failed');
      },
    });
    const onStarted = vi.fn();
    show(client(), onStarted);
    await screen.findByText('widgets-api');
    const user = userEvent.setup();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('could not create a worktree: no commit')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start in the main checkout' }));
    expect(request).toHaveBeenLastCalledWith('sessions.create', {
      cwd: '/work/widgets-api',
      inMainCheckout: true,
    });
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith('s9'));
  });

  it('warns before it starts in a linked worktree that a live session uses', async () => {
    const { request } = installBridge({
      'launcher.search': () => entries,
      'sessions.create': async (params) => {
        if (!params.warnIfWorktreeInUse) return session({ id: 's9' });
        throw new RpcError('"Login bug" already works in /work/widgets-api', 'worktree_in_use');
      },
    });
    const onStarted = vi.fn();
    show(client(), onStarted);
    await screen.findByText('widgets-api');
    const user = userEvent.setup();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/"Login bug" already works in/)).toBeInTheDocument();
    expect(onStarted).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Start anyway' }));
    expect(request).toHaveBeenLastCalledWith('sessions.create', { cwd: '/work/widgets-api' });
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith('s9'));
  });

  it('shows another failure without a button', async () => {
    installBridge({
      'launcher.search': () => entries,
      'sessions.create': async () => {
        throw new RpcError('no agent named fake', 'invalid');
      },
    });
    show(client());
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{Enter}');
    expect(await screen.findByText('no agent named fake')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start/ })).not.toBeInTheDocument();
  });
});
