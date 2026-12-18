import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type LauncherEntry, type Project } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { Launcher } from './Launcher.tsx';

const entries: LauncherEntry[] = [
  { path: '/work/widgets-api', name: 'widgets-api', kind: 'repo', detail: '~/work/widgets-api' },
  { path: '/work/widgets-web', name: 'widgets-web', kind: 'repo', detail: '~/work/widgets-web' },
];

const client = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

const show = (queries: QueryClient, onStart = vi.fn()) =>
  render(
    <QueryClientProvider client={queries}>
      <Launcher onClose={vi.fn()} onStart={onStart} />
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
    installBridge({ 'launcher.search': () => entries });
    const onStart = vi.fn();
    show(client(), onStart);
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{Enter}{Enter}');
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('hands the start to the app and sends no request itself', async () => {
    const { request } = installBridge({ 'launcher.search': () => entries });
    const onStart = vi.fn();
    show(client(), onStart);
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{Enter}');
    expect(onStart).toHaveBeenCalledWith({ cwd: '/work/widgets-api', name: 'widgets-api' });
    expect(request.mock.calls.some(([method]) => method === 'sessions.create')).toBe(false);
  });

  it('shows the active folder to screen readers through the field', async () => {
    installBridge({ 'launcher.search': () => entries });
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
    installBridge({ 'launcher.search': () => entries });
    const onStart = vi.fn();
    show(client(), onStart);
    await userEvent.setup().click(await screen.findByRole('option', { name: /widgets-web/ }));
    expect(onStart).toHaveBeenCalledWith({ cwd: '/work/widgets-web', name: 'widgets-web' });
  });

  it('starts the agent that Tab picked', async () => {
    installBridge({
      'launcher.search': () => entries,
      'config.get': () => ({
        ...defaultConfig(),
        agents: {
          claude: defaultConfig().agents.claude!,
          other: { command: 'other', resume: null },
        },
      }),
    });
    const onStart = vi.fn();
    show(client(), onStart);
    await screen.findByText('Tab picks another agent');
    await userEvent.setup().keyboard('{Tab}{Enter}');
    expect(onStart).toHaveBeenCalledWith({
      cwd: '/work/widgets-api',
      name: 'widgets-api',
      agent: 'other',
    });
  });

  it('shows the logo of the agent that Tab picked', async () => {
    installBridge({ 'launcher.search': () => entries, 'config.get': () => defaultConfig() });
    show(client());
    await screen.findByText('Tab picks another agent');
    const logo = (agent: string) =>
      screen.getByText(agent).parentElement!.querySelector('[data-provider]');
    expect(logo('claude')).toHaveAttribute('data-provider', 'claude');
    await userEvent.setup().keyboard('{Tab}');
    expect(logo('codex')).toHaveAttribute('data-provider', 'codex');
  });

  it('keeps the focus in the field when an option is clicked', async () => {
    installBridge({ 'launcher.search': () => entries });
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

  it('starts in the main checkout on Shift+Enter', async () => {
    installBridge({ 'launcher.search': () => entries });
    const onStart = vi.fn();
    show(client(), onStart);
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{Shift>}{Enter}{/Shift}');
    expect(onStart).toHaveBeenCalledWith({
      cwd: '/work/widgets-api',
      name: 'widgets-api',
      inMainCheckout: true,
    });
  });

  const project: Project = {
    id: 'p1',
    name: 'Export',
    summary: '',
    ownerId: 'm1',
    createdAt: 1,
    updatedAt: 1,
  };

  it('starts outside a project by default, and in the project that the owner picked', async () => {
    installBridge({ 'launcher.search': () => entries, 'projects.list': () => [project] });
    const onStart = vi.fn();
    show(client(), onStart);
    const field = await screen.findByRole('combobox', { name: 'Project' });
    expect(field).toHaveDisplayValue('No project');
    const user = userEvent.setup();
    await user.selectOptions(field, 'Export');
    await user.click(screen.getByRole('option', { name: /widgets-web/ }));
    expect(onStart).toHaveBeenCalledWith({
      cwd: '/work/widgets-web',
      name: 'widgets-web',
      projectId: 'p1',
    });
  });

  it('shows no Project field when there is no project', async () => {
    installBridge({ 'launcher.search': () => entries, 'projects.list': () => [] });
    show(client());
    await screen.findByText('widgets-api');
    expect(screen.queryByRole('combobox', { name: 'Project' })).not.toBeInTheDocument();
  });

  it('moves the focus to the Project field on Alt+J, while Tab still picks the agent', async () => {
    installBridge({
      'launcher.search': () => entries,
      'projects.list': () => [project],
      'config.get': () => ({
        ...defaultConfig(),
        agents: {
          claude: defaultConfig().agents.claude!,
          other: { command: 'other', resume: null },
        },
      }),
    });
    const onStart = vi.fn();
    show(client(), onStart);
    const field = await screen.findByRole('combobox', { name: 'Project' });
    await screen.findByText('Alt J picks a project');
    const user = userEvent.setup();
    await user.keyboard('{Tab}');
    expect(screen.getByRole('combobox', { name: 'Repo name or path' })).toHaveFocus();
    await user.keyboard('{Alt>}j{/Alt}');
    expect(field).toHaveFocus();
    await user.selectOptions(field, 'Export');
    await user.click(screen.getByRole('option', { name: /widgets-web/ }));
    expect(onStart).toHaveBeenCalledWith({
      cwd: '/work/widgets-web',
      name: 'widgets-web',
      agent: 'other',
      projectId: 'p1',
    });
  });
});
