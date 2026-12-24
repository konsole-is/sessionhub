import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

// jsdom has no showPicker.
const showPicker = vi.fn<(this: HTMLSelectElement) => void>();
beforeEach(() => {
  showPicker.mockReset();
  HTMLSelectElement.prototype.showPicker = showPicker;
});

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

  it('hands the start to the app without creating the session itself', async () => {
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

  it('keeps Alt+J available when the last project disappears before launch', async () => {
    installBridge({ 'launcher.search': () => entries, 'projects.list': () => [] });
    const onStart = vi.fn();
    render(
      <QueryClientProvider client={client()}>
        <Launcher initialProjectId="gone" onClose={vi.fn()} onStart={onStart} />
      </QueryClientProvider>,
    );
    await screen.findByText('widgets-api');
    const user = userEvent.setup();
    await user.keyboard('{Enter}{Alt>}j{/Alt}');
    expect(onStart).not.toHaveBeenCalled();
    const field = screen.getByRole('combobox', { name: 'Project' });
    expect(field).toHaveFocus();
    await user.selectOptions(field, 'No project');
    await user.click(screen.getByRole('combobox', { name: 'Repo name or path' }));
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith({ cwd: '/work/widgets-api', name: 'widgets-api' }),
    );
  });

  it('shows no Project field when there is no project', async () => {
    installBridge({ 'launcher.search': () => entries, 'projects.list': () => [] });
    show(client());
    await screen.findByText('widgets-api');
    expect(screen.queryByRole('combobox', { name: 'Project' })).not.toBeInTheDocument();
  });

  it('opens the list of projects on Alt+J, from the repo field and from the Project field', async () => {
    installBridge({ 'launcher.search': () => entries, 'projects.list': () => [project] });
    show(client());
    const field = await screen.findByRole('combobox', { name: 'Project' });
    const user = userEvent.setup();
    await user.keyboard('{Alt>}j{/Alt}');
    expect(field).toHaveFocus();
    expect(showPicker.mock.contexts).toEqual([field]);
    await user.keyboard('{Alt>}j{/Alt}');
    expect(showPicker).toHaveBeenCalledTimes(2);
  });

  it('leaves the focus in an open list when Alt+J comes again', async () => {
    installBridge({ 'launcher.search': () => entries, 'projects.list': () => [project] });
    show(client());
    const field = await screen.findByRole('combobox', { name: 'Project' });
    await userEvent.setup().keyboard('{Alt>}j{/Alt}');
    const focus = vi.spyOn(field, 'focus');
    const option = screen.getByRole('option', { name: 'No project' });
    fireEvent.keyDown(option, { key: 'j', code: 'KeyJ', altKey: true });
    expect(focus).not.toHaveBeenCalled();
    expect(showPicker).toHaveBeenCalledTimes(1);
  });

  it('returns to the repo field when the list closes, so the owner can type the repo name', async () => {
    installBridge({ 'launcher.search': () => entries, 'projects.list': () => [project] });
    show(client());
    const field = await screen.findByRole('combobox', { name: 'Project' });
    await userEvent.setup().keyboard('{Alt>}j{/Alt}');
    // The browser moves the focus from the option to the field when it closes the list.
    const option = screen.getByRole('option', { name: 'No project' });
    fireEvent.focusIn(field, { relatedTarget: option });
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Repo name or path' })).toHaveFocus(),
    );
  });

  it('closes only the list on Escape, and the launcher on the next Escape', async () => {
    installBridge({ 'launcher.search': () => entries, 'projects.list': () => [project] });
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={client()}>
        <Launcher onClose={onClose} onStart={vi.fn()} />
      </QueryClientProvider>,
    );
    const field = await screen.findByRole('combobox', { name: 'Project' });
    // The browser sends the keys of an open list from the option that has the focus.
    fireEvent.keyDown(screen.getByRole('option', { name: 'No project' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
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

describe('Integration setup before launch', () => {
  const target = { agent: 'codex', configDir: '/work/.codex' } as const;
  const missing = { ...target, hooks: false, mcp: false, skills: false };
  const ready = { ...target, hooks: true, mcp: true, skills: true };

  it('asks before writing and keeps the selected agent, folder, project and checkout', async () => {
    const { request } = installBridge({
      'launcher.search': () => entries,
      'config.get': defaultConfig,
      'projects.list': () => [
        { id: 'p1', name: 'Export', summary: '', ownerId: 'm1', createdAt: 1, updatedAt: 1 },
      ],
      'install.status': () => [missing],
      'install.run': () => ready,
    });
    const onStart = vi.fn();
    show(client(), onStart);
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Project'), 'Export');
    await user.click(screen.getByLabelText('Repo name or path'));
    await user.keyboard('{Tab}{ArrowDown}{Shift>}{Enter}{/Shift}');
    expect(request).toHaveBeenCalledWith('install.status', { profile: 'codex' });
    expect(screen.getByText('Connect Codex?')).toBeVisible();
    expect(screen.getByText(/\/hooks/)).toBeVisible();
    expect(onStart).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalledWith('install.run', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Connect and start' }));
    expect(request).toHaveBeenCalledWith('install.run', target);
    expect(onStart).toHaveBeenCalledExactlyOnceWith({
      agent: 'codex',
      cwd: '/work/widgets-web',
      name: 'widgets-web',
      projectId: 'p1',
      inMainCheckout: true,
    });
  });

  it('keeps a failed Claude repair visible until the owner skips it', async () => {
    const partial = {
      agent: 'claude',
      configDir: '/claude',
      hooks: true,
      mcp: true,
      skills: false,
    } as const;
    installBridge({
      'launcher.search': () => entries,
      'install.status': () => [partial],
      'install.run': () => ({ ...partial, problem: 'Permission denied' }),
    });
    const onStart = vi.fn();
    show(client(), onStart);
    const user = userEvent.setup();
    await user.click(await screen.findByText('widgets-api'));
    await user.click(screen.getByRole('button', { name: 'Repair and start' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Permission denied');
    expect(onStart).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Start without setup' }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('offers no writes when the configuration folder is unknown', async () => {
    installBridge({
      'launcher.search': () => entries,
      'install.status': () => [{ ...missing, configDir: '', problem: 'Dynamic folder' }],
    });
    const onStart = vi.fn();
    show(client(), onStart);
    const user = userEvent.setup();
    await user.click(await screen.findByText('widgets-api'));
    expect(screen.getByRole('alert')).toHaveTextContent('Dynamic folder');
    expect(screen.queryByRole('button', { name: /and start/i })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('combobox')).toHaveFocus();
    expect(onStart).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'configured Codex', status: ready },
    { name: 'legacy daemon', status: { configDir: '/other', hooks: false, mcp: false } },
  ])('starts without prompting or writing for $name', async ({ status }) => {
    const { request } = installBridge({
      'launcher.search': () => entries,
      'install.status': () => [status],
    });
    const onStart = vi.fn();
    show(client(), onStart);
    await userEvent.setup().click(await screen.findByText('widgets-api'));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalledWith('install.run', expect.anything());
  });

  it('ignores a delayed check after closing the launcher', async () => {
    const check = Promise.withResolvers<(typeof ready)[]>();
    const { request } = installBridge({
      'launcher.search': () => entries,
      'install.status': () => check.promise,
    });
    const onStart = vi.fn();
    const view = show(client(), onStart);
    await screen.findByText('widgets-api');
    await userEvent.setup().keyboard('{Enter}{Enter}');
    expect(request.mock.calls.filter(([method]) => method === 'install.status')).toHaveLength(1);
    view.unmount();
    await act(async () => check.resolve([ready]));
    expect(onStart).not.toHaveBeenCalled();
  });

  it('waits for a decision when the integration check fails', async () => {
    installBridge({
      'launcher.search': () => entries,
      'install.status': () => {
        throw new Error('Check failed');
      },
    });
    const onStart = vi.fn();
    show(client(), onStart);
    await userEvent.setup().click(await screen.findByText('widgets-api'));
    expect(screen.getByRole('alert')).toHaveTextContent('Check failed');
    expect(onStart).not.toHaveBeenCalled();
  });
});
