import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { installBridge } from './test/bridge.ts';
import { changesView, fileContent, thread } from './test/changes.ts';
import { session } from './test/fixtures.ts';
import { renderWithQueries } from './test/render.tsx';
import {
  defaultConfig,
  type Artifact,
  type Overview,
  type Session,
  type Terminal,
} from '@sessionhub/protocol';

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    buffer = { active: { type: 'normal' }, onBufferChange() {} };
    loadAddon() {}
    // Like xterm.js, the terminal takes keys through a textarea of its own.
    open(element: HTMLElement) {
      const textarea = document.createElement('textarea');
      textarea.className = 'xterm-helper-textarea';
      element.append(textarea);
    }
    attachCustomKeyEventHandler() {}
    onData() {}
    onResize() {}
    focus() {}
    hasSelection() {
      return false;
    }
    write() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

const setup = (sessions: Session[], handlers: Parameters<typeof installBridge>[0] = {}) => {
  const bridge = installBridge({
    'sessions.list': () => sessions,
    'terminals.list': () => [],
    'launcher.search': () => [],
    'terminals.openShell': () => {
      throw new Error('No shell is configured');
    },
    ...handlers,
  });
  renderWithQueries(<App />);
  return bridge;
};

const openShell = () => fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true });
const callsOf = (request: ReturnType<typeof installBridge>['request'], name: string) =>
  request.mock.calls.filter(([method]) => method === name);
const shellCalls = (request: ReturnType<typeof installBridge>['request']) =>
  callsOf(request, 'terminals.openShell');
const press = (patch: {
  code: string;
  key?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}) => fireEvent.keyDown(document.activeElement ?? window, { key: '', ...patch });
const waitForTextarea = async (container: HTMLElement) => {
  await screen.findAllByRole('region');
  const found = container.querySelector<HTMLElement>('.xterm-helper-textarea');
  if (!found) throw new Error('the terminal has no textarea');
  return found;
};
const terminal = (patch: Partial<Terminal>): Terminal => ({
  id: 't1',
  sessionId: 's1',
  kind: 'agent',
  title: 'claude',
  cwd: '/work/widgets-api',
  alive: true,
  ...patch,
});

describe('App shortcuts', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  it('opens a shell in a live session and shows why it failed', async () => {
    const { request } = setup([session({ state: 'idle' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    openShell();
    expect(shellCalls(request)).toHaveLength(1);
    expect(await screen.findByText(/Shell: No shell is configured/)).toBeInTheDocument();
  });

  it('opens one shell when the shortcut comes while the Shell button runs', async () => {
    const { request } = setup([session({ state: 'idle' })], {
      'terminals.openShell': () => new Promise(() => {}),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    await userEvent.setup().click(screen.getByRole('button', { name: /Shell/ }));
    openShell();
    expect(shellCalls(request)).toHaveLength(1);
  });

  it('opens no shell in an ended session', async () => {
    const { request } = setup([session({ state: 'ended' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    openShell();
    expect(shellCalls(request)).toHaveLength(0);
  });

  it('ignores the shortcuts while a dialog is open', async () => {
    const { request } = setup([session({ state: 'idle' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Open a repo' })).toBeInTheDocument();
    openShell();
    expect(shellCalls(request)).toHaveLength(0);
  });

  it('drops the shell error when the owner moves to another session', async () => {
    setup([session({ id: 's1' }), session({ id: 's2', title: 'Fix login' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    openShell();
    await screen.findByText(/Shell: No shell is configured/);
    await userEvent.setup().click(screen.getByRole('button', { name: /Fix login/ }));
    expect(screen.queryByText(/Shell: No shell is configured/)).not.toBeInTheDocument();
  });
});

describe('App session actions', () => {
  beforeEach(() => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  it('starts the rename on Alt+R', async () => {
    setup([session({ state: 'idle' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'KeyR', key: 'r', altKey: true });
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveFocus();
  });

  it('asks on Alt+A, and archives only after the owner presses Archive', async () => {
    const { request } = setup([session({ state: 'idle' })], { 'sessions.archive': () => null });
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'KeyA', key: 'a', altKey: true });
    const dialog = screen.getByRole('dialog', { name: 'Archive this session?' });
    expect(callsOf(request, 'sessions.archive')).toHaveLength(0);
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Archive' }));
    expect(request).toHaveBeenCalledWith('sessions.archive', { sessionId: 's1' });
  });

  it('opens the session in the editor on Ctrl+Shift+E', async () => {
    const { request } = setup([session()], { 'sessions.openInEditor': () => null });
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'KeyE', key: 'E', ctrlKey: true, shiftKey: true });
    expect(request).toHaveBeenCalledWith('sessions.openInEditor', { sessionId: 's1' });
  });

  it('opens the session in an external terminal on Ctrl+Shift+X', async () => {
    const { request } = setup([session()], { 'terminals.openExternal': () => null });
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'KeyX', key: 'X', ctrlKey: true, shiftKey: true });
    expect(request).toHaveBeenCalledWith('terminals.openExternal', { sessionId: 's1' });
  });

  it('closes the shell that has the focus on Ctrl+Shift+W, and no other', async () => {
    const { request } = setup([session({ state: 'idle' })], {
      'terminals.list': () => [
        terminal({ id: 'agent' }),
        terminal({ id: 'sh1', kind: 'shell', title: 'shell' }),
        terminal({ id: 'sh2', kind: 'shell', title: 'shell' }),
      ],
      'terminals.attach': () => ({ buffer: '' }),
      'terminals.detach': () => null,
      'terminals.resize': () => null,
      'terminals.close': () => null,
    });
    const shells = await screen.findAllByRole('region', { name: 'Shell' });
    expect(shells).toHaveLength(2);
    press({ code: 'KeyW', key: 'W', ctrlKey: true, shiftKey: true });
    expect(callsOf(request, 'terminals.close')).toHaveLength(0);
    act(() => shells[1]!.querySelector<HTMLElement>('.xterm-helper-textarea')!.focus());
    press({ code: 'KeyW', key: 'W', ctrlKey: true, shiftKey: true });
    expect(callsOf(request, 'terminals.close')).toEqual([
      ['terminals.close', { terminalId: 'sh2' }],
    ]);
  });

  it('runs a shortcut that comes from inside the agent terminal', async () => {
    setup([session({ state: 'idle' })], {
      'terminals.list': () => [terminal({ id: 'agent' })],
      'terminals.attach': () => ({ buffer: '' }),
      'terminals.detach': () => null,
      'terminals.resize': () => null,
    });
    const agent = await screen.findByRole('region', { name: 'Agent terminal' });
    const textarea = await waitForTextarea(agent);
    act(() => textarea.focus());
    fireEvent.keyDown(textarea, { key: 'r', code: 'KeyR', altKey: true });
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveFocus();
  });

  it('asks on Alt+A also for an ended session without children', async () => {
    const { request } = setup([session({ state: 'ended' })], { 'sessions.archive': () => null });
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'KeyA', key: 'a', altKey: true });
    expect(
      screen.getByRole('dialog', { name: 'Archive this session?' }),
    ).toHaveAccessibleDescription(/^This session ended\./);
    expect(callsOf(request, 'sessions.archive')).toHaveLength(0);
  });

  it('closes the More menu when a shortcut runs', async () => {
    setup([session()], { 'sessions.openInEditor': () => null });
    await screen.findByRole('heading', { name: 'Add retries' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'More' }));
    press({ code: 'KeyE', key: 'E', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
  });

  it('lets an action that moves the focus keep it after a shortcut closes the More menu', async () => {
    setup([session()]);
    await screen.findByRole('heading', { name: 'Add retries' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'More' }));
    press({ code: 'KeyR', key: 'r', altKey: true });
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveFocus();
  });

  it('closes a focused shell also after the session ended', async () => {
    const { request } = setup([session({ state: 'ended' })], {
      'terminals.list': () => [terminal({ id: 'sh1', kind: 'shell', title: 'shell' })],
      'terminals.attach': () => ({ buffer: '' }),
      'terminals.detach': () => null,
      'terminals.resize': () => null,
      'terminals.close': () => null,
    });
    const [shell] = await screen.findAllByRole('region', { name: 'Shell' });
    act(() => shell!.querySelector<HTMLElement>('.xterm-helper-textarea')!.focus());
    press({ code: 'KeyW', key: 'W', ctrlKey: true, shiftKey: true });
    expect(callsOf(request, 'terminals.close')).toEqual([
      ['terminals.close', { terminalId: 'sh1' }],
    ]);
  });

  it('runs no session shortcut while Settings shows, and puts the focus on its heading', async () => {
    const { request } = setup([session()], { 'sessions.openInEditor': () => null });
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'Comma', key: ',', ctrlKey: true });
    expect(screen.getByRole('heading', { name: 'Settings' })).toHaveFocus();
    press({ code: 'KeyE', key: 'E', ctrlKey: true, shiftKey: true });
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(0);
    openShell();
    expect(shellCalls(request)).toHaveLength(0);
    press({ code: 'Digit2', key: '2', ctrlKey: true });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back to the session' }));
    expect(await screen.findByRole('tab', { name: 'Terminal' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('ignores a shortcut value of the wrong type, and keeps the default key', async () => {
    setup([session({ state: 'idle' })], {
      'config.get': () => ({ ...defaultConfig(), shortcuts: { archive: false } }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    press({ code: 'KeyA', key: 'a', altKey: true });
    expect(screen.getByRole('dialog', { name: 'Archive this session?' })).toBeInTheDocument();
  });

  it('names no key on the empty screen when the launcher shortcut is off', async () => {
    localStorage.removeItem('sessionhub.lastSession');
    setup([], { 'config.get': () => ({ ...defaultConfig(), shortcuts: { launcher: null } }) });
    expect(await screen.findByText(/Open a repo in the sidebar/)).toBeInTheDocument();
    expect(screen.queryByText(/^Press/)).not.toBeInTheDocument();
  });

  it('runs no session shortcut while a dialog is open', async () => {
    const { request } = setup([session({ state: 'idle' })], {
      'sessions.openInEditor': () => null,
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'Space', key: ' ', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Open a repo' })).toBeInTheDocument();
    press({ code: 'KeyA', key: 'a', altKey: true });
    press({ code: 'KeyE', key: 'E', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Archive this session?' })).not.toBeInTheDocument();
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(0);
  });

  it('offers Reopen and not Stop for an ended session, and closes no shell in it', async () => {
    const { request } = setup([session({ state: 'ended' })], { 'terminals.close': () => null });
    await screen.findByRole('heading', { name: 'Add retries' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: /Reopen/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Stop/ })).not.toBeInTheDocument();
    press({ code: 'KeyW', key: 'W', ctrlKey: true, shiftKey: true });
    expect(callsOf(request, 'terminals.close')).toHaveLength(0);
  });

  it('shows each action of the More menu with its shortcut', async () => {
    setup([session({ state: 'idle' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'More' }));
    const item = (name: RegExp) => screen.getByRole('menuitem', { name });
    expect(item(/Open in editor/)).toHaveTextContent('Ctrl Shift E');
    expect(item(/External terminal/)).toHaveTextContent('Ctrl Shift X');
    expect(item(/Rename/)).toHaveTextContent('Alt R');
    expect(item(/Stop/)).toBeInTheDocument();
    expect(item(/Archive/)).toHaveTextContent('Alt A');
    expect(item(/Settings/)).toHaveTextContent('Ctrl ,');
  });

  it('uses the keys that the configuration gives, and none for a shortcut set to null', async () => {
    setup([session({ state: 'idle' })], {
      'config.get': () => ({ ...defaultConfig(), shortcuts: { rename: 'Alt+N', archive: null } }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('menuitem', { name: /Rename/ })).toHaveTextContent('Alt N');
    await user.keyboard('{Escape}');
    press({ code: 'KeyA', key: 'a', altKey: true });
    expect(screen.queryByRole('dialog', { name: 'Archive this session?' })).not.toBeInTheDocument();
    press({ code: 'KeyN', key: 'n', altKey: true });
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveFocus();
  });

  it('opens Settings on Ctrl+, and from the More menu', async () => {
    setup([session({ state: 'idle' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'Comma', key: ',', ctrlKey: true });
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Back to the session' }));
    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: /Settings/ }));
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  });
});

const prUrl = 'https://github.com/acme/widgets-api/pull/7';
const pr: Artifact = {
  id: 1,
  sessionId: 's1',
  kind: 'pr',
  title: '#7 · Add retries',
  url: prUrl,
  path: null,
  savedCopy: false,
  createdAt: 0,
  pr: {
    state: 'open',
    reviewDecision: null,
    checks: { total: 0, passed: 0, failed: 0, running: 0, failing: [] },
    unresolvedThreads: 1,
    fetchedAt: 0,
    baseRefName: 'main',
    headRefName: 'feat/retries',
  },
};

describe('App thread focus', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  it('does not show a thread that one session asked for in another session', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const overview: Overview = {
      session: session(),
      status: null,
      lastMessage: null,
      children: [],
      artifacts: [pr],
      activity: [],
    };
    const githubThread = thread({
      id: 9,
      sessionId: 's2',
      github: { prUrl, threadId: 'T9', outdated: false },
    });
    setup([session({ id: 's1' }), session({ id: 's2', title: 'Fix login' })], {
      'overview.get': () => overview,
      'changes.get': ({ sessionId }) =>
        sessionId === 's1'
          ? new Promise(() => {})
          : changesView({ sessionId: 's2', threads: [githubThread] }),
      'files.read': () => ({ content: '' }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', ctrlKey: true });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '1 unresolved thread' }));
    await user.click(screen.getByRole('button', { name: /Fix login/ }));
    await screen.findByRole('heading', { name: 'Fix login' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(document.getElementById('thread-9')).toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps a hanging shell request and its error with its session, and lets another session open one', async () => {
    const fail: Record<string, (error: Error) => void> = {};
    const { request } = setup([session({ id: 's1' }), session({ id: 's2', title: 'Fix login' })], {
      'terminals.openShell': ({ sessionId }: { sessionId: string }) =>
        new Promise((_, reject) => (fail[sessionId] = reject)),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    openShell();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Fix login/ }));
    await screen.findByRole('heading', { name: 'Fix login' });
    const button = screen.getByRole('button', { name: /^Shell/ });
    expect(button).toHaveAttribute('aria-disabled', 'false');
    await user.click(button);
    expect(shellCalls(request).map(([, params]) => params)).toEqual([
      { sessionId: 's1' },
      { sessionId: 's2' },
    ]);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await act(async () => fail.s1!(new Error('The first shell failed')));
    expect(screen.queryByText(/The first shell failed/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Add retries/ }));
    expect(await screen.findByText(/Shell: The first shell failed/)).toBeInTheDocument();
  });

  it('leaves Alt+Down to a comment field instead of moving to the next session', async () => {
    setup([session({ id: 's1' }), session({ id: 's2', title: 'Fix login' })], {
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Changes/ }));
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.click(screen.getByRole('textbox', { name: /on line 5/ }));
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
  });
});
