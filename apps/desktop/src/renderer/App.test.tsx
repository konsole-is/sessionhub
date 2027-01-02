import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { invalidateTopic, keys } from './api/queries.ts';
import { App } from './App.tsx';
import { ZoomKeys } from './features/zoom/ZoomKeys.tsx';
import { loadPage } from './load-page.ts';
import type { Notice } from '../shared/bridge.ts';
import { installBridge } from './test/bridge.ts';
import { change, changeFile, changesView, fileContent, thread, workspace } from './test/changes.ts';
import {
  pendingChange,
  pendingQuestion,
  projectDecision,
  projectStep,
  projectView,
  session,
} from './test/fixtures.ts';
import { issueItem, prItem, pullRequestDetail, waitingComment } from './test/git.ts';
import { renderWithQueries } from './test/render.tsx';
import {
  concerns,
  hostComment,
  hostThread,
  reviewComment,
  reviewView,
  sentReview,
} from './test/reviews.ts';
import { findTab } from './features/settings/settingsTestSetup.tsx';
import {
  defaultConfig,
  emptyProjectDesign,
  RpcError,
  type Artifact,
  type GitView,
  type Overview,
  type ProjectAlertItem,
  type Session,
  type Terminal,
} from '@sessionhub/protocol';

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    buffer = { active: { type: 'normal' }, onBufferChange() {} };
    loadAddon() {}
    textarea: HTMLTextAreaElement | null = null;
    // Like xterm.js, the terminal takes keys through a textarea of its own, which focus() focuses.
    open(element: HTMLElement) {
      this.textarea = document.createElement('textarea');
      this.textarea.className = 'xterm-helper-textarea';
      element.append(this.textarea);
    }
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    onData() {}
    onResize() {}
    focus() {
      this.textarea?.focus();
    }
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
// jsdom cannot load a page.
vi.mock('./load-page.ts', () => ({ loadPage: vi.fn() }));
// jsdom has no microphone. No test records real audio. The fake gives one block of audio at once.
vi.mock('./features/speech/recorder.ts', () => ({
  openRecorder: vi.fn(
    async (onSamples: (samples: Float32Array) => void, onLevel: (level: number) => void) => {
      onSamples(new Float32Array(800));
      onLevel(0);
      return { close: (done?: () => void) => done?.() };
    },
  ),
}));

const setup = (
  sessions: Session[],
  handlers: Parameters<typeof installBridge>[0] = {},
  app = <App />,
) => {
  const bridge = installBridge({
    'sessions.list': () => sessions,
    'terminals.list': () => [],
    'launcher.search': () => [],
    'terminals.openShell': () => {
      throw new Error('No shell is configured');
    },
    ...handlers,
  });
  const { client, unmount } = renderWithQueries(app);
  return { ...bridge, client, unmount };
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

  it('keeps Overview open when opening a shell from its header', async () => {
    setup([session({ state: 'idle' })], { 'overview.get': () => overviewOf() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(screen.getByRole('button', { name: /^Shell/ }));
    expect(await screen.findByText(/Shell: No shell is configured/)).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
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

describe('App after a tour', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));
  const sessions = [session({ id: 's1' }), session({ id: 's2', title: 'Fix login' })];

  it('opens at the session of its address', async () => {
    setup(sessions, {}, <App openAt={{ session: 's2' }} />);
    expect(await screen.findByRole('heading', { name: 'Fix login' })).toBeInTheDocument();
  });

  it('opens Settings at the tab of its address, with the last session behind it', async () => {
    setup(sessions, { 'config.get': defaultConfig }, <App openAt={{ settings: 'autofix' }} />);
    expect(await screen.findByRole('heading', { name: 'Auto-fix', level: 2 })).toBeInTheDocument();
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Back to the session' }));
    expect(await screen.findByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
  });

  it('offers the sessions tour while no session is open', async () => {
    localStorage.removeItem('sessionhub.lastSession');
    setup([]);
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Take the sessions tour' }));
    expect(loadPage).toHaveBeenCalledExactlyOnceWith({ page: 'tour', tour: 'sessions' });
  });

  it('offers the reviews tour once the sessions list shows no review', async () => {
    let answer: (list: Session[]) => void = () => {};
    setup([], { 'sessions.list': () => new Promise<Session[]>((done) => (answer = done)) });
    const offer = { name: 'Take the reviews tour' };
    await screen.findByRole('list', { name: 'Reviews' });
    expect(screen.queryByRole('button', offer)).toBeNull();
    act(() => answer([]));
    expect(await screen.findByRole('button', offer)).toBeVisible();
  });
});

describe('App setup', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(loadPage).mockClear();
  });
  const outside = session({ id: 's1', title: 'Terminal work', outside: true });
  const firstLaunch = (
    sessions: Session[] = [],
    handlers: Parameters<typeof installBridge>[0] = {},
    app = <App />,
  ) => ({
    ...setup(
      sessions,
      {
        'projects.list': () => [],
        'config.get': defaultConfig,
        'setup.folders': () => [],
        'setup.github': () => ({ state: 'ready', detail: 'octocat' }),
        ...handlers,
      },
      app,
    ),
    user: userEvent.setup(),
  });
  const welcome = () => screen.findByRole('heading', { name: 'Welcome to sessionhub' });
  const button = (name: string) => screen.findByRole('button', { name });

  it('shows the welcome screen at the first launch, with the focus on its title', async () => {
    firstLaunch();
    expect(await welcome()).toHaveFocus();
  });

  it('decides only after the sessions and the projects loaded', async () => {
    let answer = (_projects: never[]) => {};
    firstLaunch([], {
      'projects.list': () => new Promise((resolve) => void (answer = resolve)),
    });
    await button('Settings');
    expect(screen.queryByRole('main', { name: 'Setup' })).toBeNull();
    expect(screen.queryByText('No session is open.')).toBeNull();
    act(() => answer([]));
    expect(await welcome()).toBeVisible();
  });

  it('shows no welcome screen while the projects do not load', async () => {
    firstLaunch([], {
      'projects.list': () => {
        throw new Error('disconnected');
      },
    });
    expect(await screen.findByText('No session is open.')).toBeVisible();
    expect(screen.queryByRole('main', { name: 'Setup' })).toBeNull();
  });

  it('shows the welcome screen over a session that started outside sessionhub, at each launch until setup ends', async () => {
    const first = firstLaunch([outside]);
    await welcome();
    first.unmount();
    firstLaunch([outside]);
    expect(await welcome()).toBeVisible();
  });

  it('stays open when a session appears', async () => {
    const list: Session[] = [];
    const { client } = firstLaunch([], { 'sessions.list': () => [...list] });
    await welcome();
    list.push(session({ id: 's2', title: 'Fix login' }));
    await act(() => client.invalidateQueries({ queryKey: keys.sessions }));
    await screen.findByText('Fix login');
    expect(screen.getByRole('heading', { name: 'Welcome to sessionhub' })).toBeVisible();
  });

  it('shows no session that the owner did not open while it decides', async () => {
    let answer = (_projects: never[]) => {};
    firstLaunch([outside], {
      'projects.list': () => new Promise((resolve) => void (answer = resolve)),
    });
    await screen.findByText('Terminal work');
    expect(screen.queryByRole('heading', { name: 'Terminal work' })).toBeNull();
    act(() => answer([]));
    expect(await welcome()).toBeVisible();
  });

  it('leaves a session open that the owner opened before the projects loaded', async () => {
    let answer = (_projects: never[]) => {};
    const { user } = firstLaunch([outside], {
      'projects.list': () => new Promise((resolve) => void (answer = resolve)),
    });
    await user.click(await screen.findByText('Terminal work'));
    await screen.findByRole('heading', { name: 'Terminal work' });
    await act(async () => answer([]));
    expect(screen.getByRole('heading', { name: 'Terminal work' })).toBeVisible();
    expect(screen.queryByRole('main', { name: 'Setup' })).toBeNull();
  });

  it('returns from Settings to setup when a session that the owner did not open is behind it', async () => {
    const { user } = firstLaunch([outside]);
    await welcome();
    fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true });
    await user.click(await button('Back to setup'));
    expect(await welcome()).toBeVisible();
    expect(localStorage.getItem('sessionhub.lastSession')).toBeNull();
  });

  it('stays unfinished after the back shortcut leaves Settings', async () => {
    firstLaunch([outside]);
    await welcome();
    fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true });
    await button('Back to setup');
    fireEvent.keyDown(window, { key: 'Backspace', code: 'Backspace', shiftKey: true });
    expect(await welcome()).toBeVisible();
    expect(localStorage.getItem('sessionhub.lastSession')).toBeNull();
  });

  it('stays unfinished after the back shortcut goes through the tabs of Settings', async () => {
    const { user } = firstLaunch([outside]);
    await welcome();
    fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true });
    await user.click(await button('Git'));
    fireEvent.keyDown(window, { key: 'Backspace', code: 'Backspace', shiftKey: true });
    expect(await screen.findByRole('heading', { name: 'General', level: 2 })).toBeVisible();
    fireEvent.keyDown(window, { key: 'Backspace', code: 'Backspace', shiftKey: true });
    expect(await welcome()).toBeVisible();
    expect(localStorage.getItem('sessionhub.lastSession')).toBeNull();
  });

  it('comes back from Settings that the owner opened before the projects loaded', async () => {
    let answer = (_projects: never[]) => {};
    firstLaunch([outside], {
      'projects.list': () => new Promise((resolve) => void (answer = resolve)),
    });
    await screen.findByText('Terminal work');
    fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true });
    await screen.findByRole('heading', { name: 'General', level: 2 });
    await act(async () => answer([]));
    await button('Back to setup');
    fireEvent.keyDown(window, { key: 'Backspace', code: 'Backspace', shiftKey: true });
    expect(await welcome()).toBeVisible();
    expect(localStorage.getItem('sessionhub.lastSession')).toBeNull();
  });

  it('does not come back when the projects load after the owner skipped it', async () => {
    let answer = (_projects: never[]) => {};
    const { user } = firstLaunch(
      [],
      { 'projects.list': () => new Promise((resolve) => void (answer = resolve)) },
      <App openAt={{ settings: 'general' }} />,
    );
    await user.click(await button('Run setup again'));
    await user.click(await button('Skip setup'));
    await act(async () => answer([]));
    expect(await screen.findByText('No session is open.')).toBeVisible();
    expect(screen.queryByRole('main', { name: 'Setup' })).toBeNull();
  });

  it('goes on at the same step after the owner opened Settings', async () => {
    const { user } = firstLaunch();
    await user.click(await button('Set up sessionhub'));
    await user.click(await button('Continue'));
    await screen.findByRole('heading', { name: 'Find your repositories' });
    fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true });
    await user.click(await button('Back'));
    await user.click(await button('Continue setup'));
    expect(await screen.findByRole('heading', { name: 'Find your repositories' })).toBeVisible();
  });

  it('shows the same step again after the owner closes the launcher without a choice', async () => {
    const { user } = firstLaunch();
    await user.click(await button('Set up sessionhub'));
    await user.click(await button('Continue'));
    await user.click(screen.getByRole('button', { name: /^Open a repo/ }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('heading', { name: 'Find your repositories' })).toBeVisible();
  });

  it('opens a session from the sidebar, which ends the first launch', async () => {
    const { user, unmount } = firstLaunch([outside]);
    await welcome();
    await user.click(screen.getByText('Terminal work'));
    expect(await screen.findByRole('heading', { name: 'Terminal work' })).toBeVisible();
    unmount();
    firstLaunch([outside]);
    expect(await screen.findByRole('heading', { name: 'Terminal work' })).toBeVisible();
  });

  it('does not come back after Skip setup', async () => {
    const { user, unmount } = firstLaunch();
    await user.click(await button('Skip setup'));
    expect(await screen.findByText('No session is open.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Continue setup' })).toBeNull();
    unmount();
    firstLaunch();
    expect(await screen.findByText('No session is open.')).toBeVisible();
  });

  it('ends on its last screen, which opens the launcher or the sessions tour', async () => {
    const { user, unmount } = firstLaunch();
    await user.click(await button('Set up sessionhub'));
    for (let step = 0; step < 3; step++) await user.click(await button('Continue'));
    await user.click(await button('Take the sessions tour'));
    expect(loadPage).toHaveBeenCalledExactlyOnceWith({
      page: 'tour',
      tour: 'sessions',
      defaultAgent: 'claude',
    });
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Open a repo' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
    unmount();
    firstLaunch();
    expect(await screen.findByText('No session is open.')).toBeVisible();
  });

  it('hides the cards that connect an agent and the offer of a tour while setup shows', async () => {
    const { user } = firstLaunch([], {
      'install.status': () => [
        {
          agent: 'codex',
          available: true,
          configDir: '/home/owner/.codex',
          hooks: false,
          mcp: false,
        },
      ],
    });
    await welcome();
    expect(screen.queryByText(/Codex/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Take the reviews tour' })).toBeNull();
    await user.click(await button('Skip setup'));
    expect(await screen.findByText(/Codex/)).toBeVisible();
    expect(await button('Take the reviews tour')).toBeVisible();
  });

  it('opens from Settings at the first step', async () => {
    localStorage.setItem('walkthrough.setup', 'done');
    const { user } = firstLaunch([], {}, <App openAt={{ settings: 'general' }} />);
    await user.click(await button('Run setup again'));
    expect(await screen.findByRole('heading', { name: 'Connect your agents' })).toBeVisible();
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
    const dialog = screen.getByRole('dialog', { name: 'Archive Add retries?' });
    expect(callsOf(request, 'sessions.archive')).toHaveLength(0);
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Archive' }));
    expect(request).toHaveBeenCalledWith('sessions.archive', {
      sessionId: 's1',
      running: 'archive',
    });
  });

  it('asks what to do with a session that still runs below an ended child', async () => {
    setup([
      session({ state: 'idle' }),
      session({ id: 's2', title: 'Child', parentId: 's1', state: 'ended' }),
      session({ id: 's3', title: 'Below', parentId: 's2', state: 'working' }),
    ]);
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'KeyA', key: 'a', altKey: true });
    const dialog = screen.getByRole('dialog', { name: 'Archive Add retries?' });
    expect(await within(dialog).findAllByRole('radio')).toHaveLength(2);
    expect(dialog).toHaveTextContent('1 session that this session started still runs.');
  });

  it('asks before it clears the ended sessions, and clears only the ones it asked about', async () => {
    const { request } = setup(
      [
        session({ state: 'idle' }),
        session({ id: 's2', title: 'Old fix', state: 'ended', endedAt: 2 }),
        session({ id: 's3', title: 'Older fix', state: 'ended', endedAt: 1 }),
      ],
      { 'sessions.archiveEnded': () => 2 },
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Clear the ended sessions' }));
    const dialog = screen.getByRole('dialog', { name: 'Clear 2 ended sessions?' });
    expect(callsOf(request, 'sessions.archiveEnded')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Clear' }));
    expect(request).toHaveBeenCalledWith('sessions.archiveEnded', { sessionIds: ['s2', 's3'] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('moves the done sessions to Ended on Clear in the Done group, without asking', async () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const { request } = setup(
      [
        session({ state: 'idle' }),
        session({ id: 's2', title: 'Old fix', state: 'ended', endedAt: 2, done }),
        session({ id: 's3', title: 'Stopped fix', state: 'ended', endedAt: 1 }),
      ],
      { 'sessions.clearDone': () => 1 },
    );
    const user = userEvent.setup();
    expect(await screen.findByRole('button', { name: /^Done/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await user.click(screen.getByRole('button', { name: 'Clear the done sessions' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(request).toHaveBeenCalledWith('sessions.clearDone', { sessionIds: ['s2'] });
  });

  it('gives the focus to the Ended group after Clear in the Done group removed the button', async () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const sessions = [
      session({ state: 'idle' }),
      session({ id: 's2', title: 'Old fix', state: 'ended', endedAt: 2, done }),
    ];
    const { client } = setup([], {
      'sessions.list': () => [...sessions],
      'sessions.clearDone': () => {
        sessions[1] = { ...sessions[1]!, done: { ...done, clearedAt: 3 } };
        return 1;
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Clear the done sessions' }));
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(screen.getByRole('button', { name: /^Ended/ })).toHaveFocus());
  });

  it('stops an open done session from its row in the Done group', async () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const { request } = setup(
      [session({ state: 'idle' }), session({ id: 's2', title: 'Finished fix', done })],
      { 'sessions.stop': () => null },
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Done/ }));
    await user.click(screen.getByRole('button', { name: 'Stop Finished fix' }));
    expect(request).toHaveBeenCalledWith('sessions.stop', { sessionId: 's2' });
  });

  it('offers no Stop on a done row for an open session that started outside sessionhub', async () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    setup([
      session({ state: 'idle' }),
      session({ id: 's2', title: 'Terminal fix', outside: true, done }),
    ]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Done/ }));
    expect(screen.getByRole('button', { name: /Terminal fix/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop Terminal fix' })).toBeNull();
  });

  it('gives the focus to the folded Done group when the focused row becomes done', async () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const sessions = [
      session({ state: 'idle' }),
      session({ id: 's2', title: 'Fix', state: 'working' }),
    ];
    const { client } = setup([], { 'sessions.list': () => [...sessions] });
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-session-id="s2"]');
      expect(found).not.toBeNull();
      return found!;
    });
    act(() => row.focus());
    sessions[1] = { ...sessions[1]!, state: 'idle', done };
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(screen.getByRole('button', { name: /^Done/ })).toHaveFocus());
    expect(screen.getByRole('button', { name: /^Done/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the focus in Reviews when the focused review becomes done, and when Clear stops it', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' };
    const sessions = [session({ state: 'idle' }), session({ id: 's2', review })];
    const { client } = setup([], {
      'sessions.list': () => [...sessions],
      'sessions.clearDone': () => {
        sessions[1] = { ...sessions[1]!, state: 'ended' };
        return 1;
      },
    });
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-session-id="s2"]');
      expect(found).not.toBeNull();
      return found!;
    });
    act(() => row.focus());
    sessions[1] = { ...sessions[1]!, review: { ...review, ended: 'merged' } };
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Done 1' })).toHaveFocus());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Clear the done reviews' }));
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stopped 1' })).toHaveFocus());
  });

  it('gives the focus to the Done heading of Reviews when a reopened review is done at once', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' };
    const merged = { ...review, ended: 'merged' as const };
    const stopped = session({ id: 's2', state: 'ended', review: merged });
    const sessions = [session({ state: 'idle' }), stopped];
    const { client } = setup([], {
      'sessions.list': () => [...sessions],
      'sessions.reopen': () => (sessions[1] = { ...stopped, state: 'idle' }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Stopped 1' }));
    await user.click(screen.getByRole('button', { name: 'Reopen #7 Renew the lease' }));
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Done 1' })).toHaveFocus());
  });

  it('gives the focus to Start a review after Clear archived the stopped reviews', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' };
    const sessions = [session({ state: 'idle' }), session({ id: 's2', state: 'ended', review })];
    const { client } = setup([], {
      'sessions.list': () => [...sessions],
      'sessions.archiveEnded': () => {
        sessions.pop();
        return 1;
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Clear the stopped reviews' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(() => client.invalidateQueries());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start a review' })).toHaveFocus(),
    );
  });

  it('keeps the focus on a child row when its parent becomes done', async () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const sessions = [
      session({ state: 'idle' }),
      session({ id: 's2', title: 'Parent', state: 'working', createdAt: 1 }),
      session({ id: 's3', title: 'Child', state: 'working', parentId: 's2', createdAt: 2 }),
    ];
    const { client } = setup([], { 'sessions.list': () => [...sessions] });
    const child = () => document.querySelector<HTMLElement>('[data-session-id="s3"]');
    const row = await waitFor(() => {
      expect(child()).not.toBeNull();
      return child()!;
    });
    act(() => row.focus());
    sessions[1] = { ...sessions[1]!, state: 'idle', done };
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(child()).not.toBe(row));
    await waitFor(() => expect(child()).toHaveFocus());
  });

  it('reopens a stopped session from its row in the Ended group', async () => {
    const { request } = setup(
      [session({ state: 'idle' }), session({ id: 's2', title: 'Stopped fix', state: 'ended' })],
      { 'sessions.reopen': () => session({ id: 's2', state: 'idle' }) },
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Ended/ }));
    await user.click(screen.getByRole('button', { name: 'Reopen Stopped fix' }));
    expect(request).toHaveBeenCalledWith('sessions.reopen', { sessionId: 's2' });
  });

  it('gives the focus to the reopened row after its Reopen button went away', async () => {
    const sessions = [
      session({ state: 'idle' }),
      session({ id: 's2', title: 'Stopped fix', state: 'ended' }),
    ];
    const { client } = setup([], {
      'sessions.list': () => [...sessions],
      'sessions.reopen': () => (sessions[1] = { ...sessions[1]!, state: 'idle' }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Ended/ }));
    await user.click(screen.getByRole('button', { name: 'Reopen Stopped fix' }));
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(document.querySelector('[data-session-id="s2"]')).toHaveFocus());
  });

  it('clears nothing when the owner cancels', async () => {
    const { request } = setup([session({ state: 'idle' }), session({ id: 's2', state: 'ended' })]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Clear the ended sessions' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(callsOf(request, 'sessions.archiveEnded')).toHaveLength(0);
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

  it('stops a live session on Alt+S', async () => {
    const live = setup([session({ state: 'idle' })], { 'sessions.stop': () => null });
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'KeyS', key: 's', altKey: true });
    expect(live.request).toHaveBeenCalledWith('sessions.stop', { sessionId: 's1' });
  });

  it('reopens an ended session on Alt+S', async () => {
    const ended = setup([session({ state: 'ended' })], {
      'sessions.reopen': () => session({ state: 'idle' }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'KeyS', key: 's', altKey: true });
    expect(ended.request).toHaveBeenCalledWith('sessions.reopen', { sessionId: 's1' });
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
      screen.getByRole('dialog', { name: 'Archive Add retries?' }),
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

  it('moves between the sessions list and Settings with Shift Right and Shift Left', async () => {
    setup([session()]);
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'Comma', key: ',', ctrlKey: true });
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    const row = within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
      name: /Add retries/,
    });
    expect(row).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(screen.getByRole('heading', { name: 'Settings' })).toHaveFocus();
  });

  it('moves from the sessions list into the empty view with Shift Right', async () => {
    localStorage.removeItem('sessionhub.lastSession');
    setup([]);
    const user = userEvent.setup();
    act(() => screen.getByRole('button', { name: 'Settings' }).focus());
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(screen.getByRole('button', { name: 'Open Settings' })).toHaveFocus();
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
    expect(screen.getByRole('dialog', { name: 'Archive Add retries?' })).toBeInTheDocument();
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
    expect(screen.queryByRole('dialog', { name: 'Archive Add retries?' })).not.toBeInTheDocument();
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
    expect(item(/Stop/)).toHaveTextContent('Alt S');
    expect(item(/Archive/)).toHaveTextContent('Alt A');
    expect(item(/Settings/)).toHaveTextContent('Ctrl ,');
  });

  it('keeps the More menu open and the session running on plain S by default', async () => {
    const { request } = setup([session({ state: 'idle' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: /Stop/ })).toHaveTextContent(/^Stop\s*Alt S$/);
    await user.keyboard('s');
    expect(screen.getByRole('menu')).toBeVisible();
    expect(callsOf(request, 'sessions.stop')).toHaveLength(0);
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
    expect(screen.queryByRole('dialog', { name: 'Archive Add retries?' })).not.toBeInTheDocument();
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

  it('opens Settings from the gear button and from the empty screen with no session open', async () => {
    localStorage.removeItem('sessionhub.lastSession');
    setup([]);
    const user = userEvent.setup();
    const gear = await screen.findByRole('button', { name: 'Settings' });
    expect(gear).toHaveAttribute('title', 'Settings (Ctrl ,)');
    await user.click(gear);
    expect(screen.getByRole('heading', { name: 'Settings' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(screen.getByRole('heading', { name: 'Settings' })).toHaveFocus();
  });

  it('opens a live review session at the start when it is the only live session', async () => {
    localStorage.removeItem('sessionhub.lastSession');
    setup([
      session({
        id: 'r1',
        title: 'Review the lease fix',
        review: { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' },
      }),
    ]);
    expect(
      await screen.findByRole('heading', { name: 'Review the lease fix' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  });

  it('keeps Settings open when Escape closes a dialog over it', async () => {
    setup([session()]);
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'Comma', key: ',', ctrlKey: true });
    press({ code: 'Space', key: ' ', ctrlKey: true });
    const user = userEvent.setup();
    expect(await screen.findByRole('dialog', { name: 'Open a repo' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Open a repo' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  });

  it('ends the sessions list at the gear button', async () => {
    setup([session({ id: 's1', title: 'Add retries' })], {
      'restart.status': () => ({
        safe: true,
        midTurn: [],
        background: [],
        live: [],
        needsReopen: [],
      }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    await screen.findByText('Safe to restart daemon');
    const sessions = screen.getByRole('navigation', { name: 'Sessions' });
    act(() =>
      within(sessions)
        .getByRole('button', { name: /Add retries/ })
        .focus(),
    );
    press({ code: 'ArrowDown', key: 'ArrowDown' });
    expect(screen.getByRole('button', { name: 'Start a review' })).toHaveFocus();
    for (const name of ['Take the reviews tour', 'Dismiss the reviews tour']) {
      press({ code: 'ArrowDown', key: 'ArrowDown' });
      expect(screen.getByRole('button', { name })).toHaveFocus();
    }
    press({ code: 'ArrowDown', key: 'ArrowDown' });
    press({ code: 'ArrowDown', key: 'ArrowDown' });
    const gear = screen.getByRole('button', { name: 'Settings' });
    expect(gear).toHaveFocus();
    press({ code: 'ArrowDown', key: 'ArrowDown' });
    expect(gear).toHaveFocus();
  });

  it('gives the keys pressed while Settings records a shortcut to the recording only', async () => {
    const { saveConfig } = setup(
      [session({ id: 's1', title: 'Add retries' }), session({ id: 's2', title: 'Fix login' })],
      { 'config.get': () => defaultConfig() },
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    press({ code: 'Comma', key: ',', ctrlKey: true });
    const user = userEvent.setup();
    await user.click(await findTab('Shortcuts'));
    const table = screen.getByRole('table', { name: /terminal does not get/ });
    const rename = within(table).getByRole('row', { name: /^Rename the session/ });
    await user.click(within(rename).getByRole('button', { name: 'Change' }));
    press({ code: 'ArrowDown', key: 'ArrowDown', altKey: true });
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(rename).toHaveTextContent('is the key of Next session');
    expect(saveConfig).not.toHaveBeenCalled();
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

const configWithSingleKeys = () => ({
  ...defaultConfig(),
  shortcuts: {
    letterTerminal: 'T',
    letterRename: 'R',
    letterStop: 'S',
    letterArchive: 'A',
    letterEditor: 'E',
    letterExternal: 'X',
  },
});

const liveTerminals = (shells = 0): Parameters<typeof installBridge>[0] => ({
  'terminals.list': () => [
    terminal({ id: 'agent' }),
    ...Array.from({ length: shells }, (_, index) =>
      terminal({ id: `sh${index + 1}`, kind: 'shell', title: 'shell' }),
    ),
  ],
  'terminals.attach': () => ({ buffer: '' }),
  'terminals.detach': () => null,
  'terminals.resize': () => null,
});
const agentTextarea = async () =>
  waitForTextarea(await screen.findByRole('region', { name: 'Agent terminal' }));
const zoneRing = () => [...document.querySelectorAll('[data-zone-focused]')];
const overviewOf = (patch: Partial<Overview> = {}): Overview => ({
  session: session(),
  status: null,
  lastMessage: null,
  children: [],
  artifacts: [pr],
  activity: [],
  ...patch,
});

const selectText = (element: HTMLElement) =>
  act(() => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });

describe('App focus zones', () => {
  beforeEach(() => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  const twoSessions = [
    session({ id: 's1', state: 'idle' }),
    session({ id: 's2', title: 'Fix login', state: 'idle' }),
  ];

  it.each(['{Alt>}{ArrowDown}{/Alt}', '{Control>}{Tab}{/Control}'])(
    'focuses the new terminal after switching sessions from the sidebar with %s',
    async (keys) => {
      setup(twoSessions, liveTerminals());
      expect(await agentTextarea()).toHaveFocus();
      const user = userEvent.setup();
      await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
      expect(document.querySelector('[data-session-id="s1"]')).toHaveFocus();
      await user.keyboard(keys);
      await screen.findByRole('heading', { name: 'Fix login' });
      expect(await agentTextarea()).toHaveFocus();
      await user.keyboard('{Shift>}{ArrowLeft}{Backspace}{/Shift}');
      await screen.findByRole('heading', { name: 'Add retries' });
      await waitFor(() => expect(document.querySelector('[data-session-id="s1"]')).toHaveFocus());
    },
  );

  it('keeps focus on the only session row when there is no other session to switch to', async () => {
    setup([session({ id: 's1', state: 'idle' })], liveTerminals());
    expect(await agentTextarea()).toHaveFocus();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}{Alt>}{ArrowDown}{/Alt}');
    expect(document.querySelector('[data-session-id="s1"]')).toHaveFocus();
  });

  it('keeps sidebar navigation active when switching sessions in Overview', async () => {
    setup(twoSessions, {
      ...liveTerminals(),
      'overview.get': ({ sessionId }) => overviewOf({ session: session({ id: sessionId }) }),
      'worktrees.list': () => [],
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}2{/Control}');
    await screen.findByRole('region', { name: 'Summary' });
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(document.querySelector('[data-session-id="s1"]')).toHaveFocus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await screen.findByRole('heading', { name: 'Fix login' });
    expect(document.querySelector('[data-session-id="s1"]')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(document.querySelector('[data-session-id="s2"]')).toHaveFocus();
  });

  it('opens another session from the agent terminal with Shift Left, Down and Enter', async () => {
    setup(twoSessions, liveTerminals());
    expect(await agentTextarea()).toHaveFocus();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(
      within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
        name: /Add retries/,
      }),
    ).toHaveFocus();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(await screen.findByRole('heading', { name: 'Fix login' })).toBeInTheDocument();
  });

  it('reaches the buttons at the top of the sidebar with Up from the session rows', async () => {
    setup(twoSessions, liveTerminals());
    expect(await agentTextarea()).toHaveFocus();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(screen.getByRole('button', { name: 'Notifications, 0 unread' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Open the floating panel' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: /Open a repo/ })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(await agentTextarea()).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(
      within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
        name: /Add retries/,
      }),
    ).toHaveFocus();
  });

  it('reaches the sessions list with Shift Left from the session name and the tab row', async () => {
    setup(twoSessions, liveTerminals());
    expect(await agentTextarea()).toHaveFocus();
    const user = userEvent.setup();
    const sessionsList = within(screen.getByRole('navigation', { name: 'Sessions' }));
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{ArrowUp}{ArrowLeft}{/Shift}');
    expect(sessionsList.getByRole('button', { name: /Add retries/ })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowRight}{ArrowUp}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(sessionsList.getByRole('button', { name: /Add retries/ })).toHaveFocus();
  });

  it('reaches the sessions list with Shift Left from the Overview summary', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'overview.get': () => overviewOf(),
      'worktrees.list': () => [],
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}2{/Control}');
    await screen.findByRole('region', { name: 'Summary' });
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(
      within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
        name: /Add retries/,
      }),
    ).toHaveFocus();
  });

  it('opens the Overview tab from the agent terminal with Shift Up twice, Shift Right and Enter', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'overview.get': () => overviewOf(),
    });
    expect(await agentTextarea()).toHaveFocus();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps Activity message links in Overview and opens Terminal when following one', async () => {
    const history = { toEnd: 'END', pageUp: 'PAGE', up: 'UP', down: 'DOWN', messageMark: '❯ ' };
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'terminals.list': () => [terminal({ id: 'agent', history })],
      'overview.get': () =>
        overviewOf({
          activity: [
            { id: 1, sessionId: 's1', at: 1, kind: 'message', tone: 'info', text: 'Retry this' },
          ],
        }),
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Activity' }));
    const message = await screen.findByRole('button', { name: /Retry this/ });
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('button', { name: /Retry this/ })).toBe(message);
    await user.click(message);
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeVisible();
  });

  it('moves from the Overview summary to the tabs of its side panel with Shift Right', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'overview.get': () => overviewOf(),
      'worktrees.list': () => [],
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}2{/Control}');
    await screen.findByRole('region', { name: 'Summary' });
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(screen.getByRole('tab', { name: /Repositories/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /Activity/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('starts a rename from the agent terminal with Shift Up three times and Enter', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    expect(await agentTextarea()).toHaveFocus();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{ArrowUp}{/Shift}');
    expect(screen.getByRole('button', { name: 'Rename Add retries' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveFocus();
  });

  it('walks the header buttons to More and back to the session name, without wrapping', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{ArrowUp}{ArrowRight}{/Shift}');
    expect(screen.getByRole('button', { name: /^Shell/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(screen.getByRole('button', { name: 'Rename Add retries' })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(await agentTextarea()).toHaveFocus();
  });

  it('moves the focus along the tab row with the arrows, without opening a tab or wrapping', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    await agentTextarea();
    const tab = (name: string) => screen.getByRole('tab', { name });
    act(() => tab('Terminal').focus());
    const user = userEvent.setup();
    await user.keyboard('{ArrowLeft}');
    expect(tab('Terminal')).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}');
    expect(tab('Git')).toHaveFocus();
    expect(tab('Git')).toHaveAttribute('tabindex', '0');
    expect(tab('Terminal')).toHaveAttribute('tabindex', '-1');
    expect(tab('Terminal')).toHaveAttribute('aria-selected', 'true');
  });

  it('moves down the shell rows, stops at the bottom one, and goes up through the headers to the tab row', async () => {
    setup([session({ state: 'idle' })], liveTerminals(2));
    const [top, bottom] = await screen.findAllByRole('region', { name: 'Shell' });
    const textareaOf = (region: HTMLElement) =>
      region.querySelector<HTMLElement>('.xterm-helper-textarea')!;
    act(() => textareaOf(top!).focus());
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
    expect(textareaOf(bottom!)).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{/Shift}');
    expect(textareaOf(top!)).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveFocus();
  });

  it('goes from any shell row to the agent terminal, and back to the row that had the focus', async () => {
    setup([session({ state: 'idle' })], liveTerminals(2));
    const [, bottom] = await screen.findAllByRole('region', { name: 'Shell' });
    const agent = await agentTextarea();
    const textareaOf = (region: HTMLElement) =>
      region.querySelector<HTMLElement>('.xterm-helper-textarea')!;
    act(() => textareaOf(bottom!).focus());
    expect(textareaOf(bottom!)).toHaveFocus();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(agent).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(textareaOf(bottom!)).toHaveFocus();
  });

  it('goes back to the lower shell row after a visit to the agent terminal from its header', async () => {
    setup([session({ state: 'idle' })], liveTerminals(2));
    const [top, bottom] = await screen.findAllByRole('region', { name: 'Shell' });
    const shell = await waitForTextarea(bottom!);
    act(() => visibleTextareaOf(top!).focus());
    act(() => within(bottom!).getByRole('button', { name: 'Close shell' }).focus());
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(await agentTextarea()).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(shell).toHaveFocus();
  });

  const numberedShells = (open: number[]) => () => [
    terminal({ id: 'agent' }),
    ...open.map((number) =>
      terminal({ id: `sh${number}`, kind: 'shell', title: `Shell ${number}` }),
    ),
  ];
  const visibleTextareaOf = (region: HTMLElement) =>
    [...region.querySelectorAll<HTMLElement>('.xterm-helper-textarea')].find(
      (textarea) => !textarea.closest('[hidden]'),
    )!;

  it('moves between the shell rows, not between the shells in tabs', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'terminals.list': numberedShells([1, 2, 3]),
    });
    await screen.findByRole('tab', { name: 'Shell 3' });
    const [top, bottom] = screen.getAllByRole('region', { name: 'Shell' });
    act(() => visibleTextareaOf(top!).focus());
    act(() => visibleTextareaOf(screen.getByRole('region', { name: 'Agent terminal' })).focus());
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(visibleTextareaOf(top!)).toHaveFocus();
    expect(within(top!).getByRole('tab', { name: 'Shell 3' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
    expect(visibleTextareaOf(bottom!)).toHaveFocus();
  });

  const pressCloseShell = (init: { repeat?: boolean } = {}) =>
    fireEvent.keyDown(document.activeElement ?? window, {
      code: 'KeyW',
      key: 'W',
      ctrlKey: true,
      shiftKey: true,
      ...init,
    });
  // Shells that leave the list when they close, with the ids that the app closed.
  const closingShells = (...numbers: number[]) => {
    let open = numbers;
    const closed: string[] = [];
    const remove = (id: string) => {
      open = open.filter((number) => `sh${number}` !== id);
    };
    const handlers: Parameters<typeof installBridge>[0] = {
      ...liveTerminals(),
      'terminals.list': () => numberedShells(open)(),
      'terminals.close': ({ terminalId }) => {
        closed.push(terminalId);
        remove(terminalId);
        return null;
      },
    };
    return { handlers, closed, remove };
  };

  it('closes the shell that has the focus on Ctrl+Shift+W, and no other', async () => {
    const { handlers, closed } = closingShells(1, 2);
    setup([session({ state: 'idle' })], handlers);
    const [, bottom] = await screen.findAllByRole('region', { name: 'Shell' });
    act(() => visibleTextareaOf(bottom!).focus());
    pressCloseShell();
    expect(closed).toEqual(['sh2']);
  });

  it('closes the shell whose header has the focus on Ctrl+Shift+W, not the last used one', async () => {
    const { handlers, closed } = closingShells(1, 2);
    setup([session({ state: 'idle' })], handlers);
    const [top, bottom] = await screen.findAllByRole('region', { name: 'Shell' });
    act(() => visibleTextareaOf(top!).focus());
    act(() => within(bottom!).getByRole('button', { name: 'Close shell' }).focus());
    pressCloseShell();
    expect(closed).toEqual(['sh2']);
  });

  it('closes the only shell on Ctrl+Shift+W from the agent terminal, which keeps the focus', async () => {
    const { handlers, closed } = closingShells(1);
    const { client } = setup([session({ state: 'idle' })], handlers);
    await screen.findByRole('region', { name: 'Shell' });
    const agent = await agentTextarea();
    act(() => agent.focus());
    pressCloseShell();
    expect(closed).toEqual(['sh1']);
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Shell' })).toBeNull());
    expect(agent).toHaveFocus();
  });

  it('closes the shell that last had the focus on Ctrl+Shift+W from outside the shells', async () => {
    const { handlers, closed } = closingShells(1, 2);
    setup([session({ state: 'idle' })], handlers);
    const [, bottom] = await screen.findAllByRole('region', { name: 'Shell' });
    act(() => visibleTextareaOf(bottom!).focus());
    act(() => screen.getByRole('tab', { name: 'Terminal' }).focus());
    pressCloseShell();
    expect(closed).toEqual(['sh2']);
  });

  it('closes the shell that last had the focus also after a row above it went away', async () => {
    const { handlers, closed, remove } = closingShells(1, 2, 3);
    const { client } = setup([session({ state: 'idle' })], {
      ...handlers,
      'config.get': () => ({
        ...defaultConfig(),
        terminal: { ...defaultConfig().terminal, shellRows: 3 },
      }),
    });
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Shell' })).toHaveLength(3));
    const middle = screen.getAllByRole('region', { name: 'Shell' })[1]!;
    act(() => visibleTextareaOf(middle).focus());
    const agent = await agentTextarea();
    act(() => agent.focus());
    remove('sh1');
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Shell' })).toHaveLength(2));
    pressCloseShell();
    expect(closed).toEqual(['sh2']);
  });

  it('closes one shell while Ctrl+Shift+W is held', async () => {
    const { handlers, closed } = closingShells(1, 2);
    const { client } = setup([session({ state: 'idle' })], handlers);
    await screen.findAllByRole('region', { name: 'Shell' });
    const agent = await agentTextarea();
    act(() => agent.focus());
    pressCloseShell();
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Shell' })).toHaveLength(1));
    pressCloseShell({ repeat: true });
    expect(closed).toHaveLength(1);
  });

  it('closes no shell on Ctrl+Shift+W while another tab or the phases hide the shells', async () => {
    const { handlers, closed } = closingShells(1);
    setup([session({ state: 'idle' })], {
      ...handlers,
      'overview.get': () =>
        overviewOf({
          status: {
            summary: 'Work',
            phases: [{ title: 'Build', state: 'doing' }],
          } as Overview['status'],
        }),
    });
    await screen.findByRole('region', { name: 'Shell' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Changes' }));
    pressCloseShell();
    expect(closed).toEqual([]);
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    await user.click(await screen.findByRole('tab', { name: 'Phases' }));
    pressCloseShell();
    expect(closed).toEqual([]);
    await user.click(screen.getByRole('tab', { name: /^Shells/ }));
    pressCloseShell();
    expect(closed).toEqual(['sh1']);
  });

  it('restores on the shell command and respects a later minimize when the shell arrives', async () => {
    let open: number[] = [];
    const { client } = setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'terminals.list': () => numberedShells(open)(),
      'terminals.openShell': () => new Promise(() => {}),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Activity/ }));
    const minimize = () =>
      user.click(screen.getByRole('button', { name: 'Minimize session panel' }));
    await minimize();
    openShell();
    expect(screen.getByRole('tab', { name: /Activity/ })).toBeVisible();
    await minimize();
    open = [1];
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await user.click(screen.getByRole('button', { name: 'Show session panel' }));
    expect(await screen.findByRole('tab', { name: /Shells 1/ })).toBeVisible();
    expect(screen.getByRole('tab', { name: /Activity/, selected: true })).toBeVisible();
  });

  it('closes the open shell of the focused row on Ctrl+Shift+W, and focuses the next tab', async () => {
    let open = [1, 2, 3];
    const { request, client } = setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'terminals.list': () => numberedShells(open)(),
      'terminals.close': ({ terminalId }) => {
        open = open.filter((number) => `sh${number}` !== terminalId);
        return null;
      },
    });
    await screen.findByRole('tab', { name: 'Shell 3' });
    const [top] = screen.getAllByRole('region', { name: 'Shell' });
    act(() => visibleTextareaOf(top!).focus());
    press({ code: 'KeyW', key: 'W', ctrlKey: true, shiftKey: true });
    expect(callsOf(request, 'terminals.close')).toEqual([
      ['terminals.close', { terminalId: 'sh3' }],
    ]);
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await waitFor(() => expect(within(top!).queryByRole('tab')).toBeNull());
    expect(within(top!).getByText('Shell 1')).toBeInTheDocument();
    expect(visibleTextareaOf(top!)).toHaveFocus();
  });

  it('keeps the open shell tab of a session across a visit to another session', async () => {
    setup(twoSessions, { ...liveTerminals(), 'terminals.list': numberedShells([1, 2, 3]) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Shell 1' }));
    const sessions = screen.getByRole('navigation', { name: 'Sessions' });
    await user.click(within(sessions).getByRole('button', { name: /Fix login/ }));
    await screen.findByRole('heading', { name: 'Fix login' });
    await user.click(within(sessions).getByRole('button', { name: /Add retries/ }));
    expect(await screen.findByRole('tab', { name: 'Shell 1' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('keeps Shift and an arrow from the terminal also when the move goes nowhere', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    const textarea = await agentTextarea();
    expect(
      fireEvent.keyDown(textarea, { key: 'ArrowDown', code: 'ArrowDown', shiftKey: true }),
    ).toBe(false);
    expect(textarea).toHaveFocus();
  });

  it('goes from the tab row to the first control of the open Overview tab, and back up', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'overview.get': () =>
        overviewOf({ children: [session({ id: 's3', title: 'Write docs', parentId: 's1' })] }),
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}2{/Control}');
    await screen.findByRole('button', { name: '1 unresolved thread' });
    act(() => screen.getByRole('tab', { name: 'Overview' }).focus());
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    // The child session comes before the selected Repositories tab in the page.
    expect(screen.getByRole('button', { name: /Write docs/ })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
  });

  it('moves the focus with the tab shortcuts to the main scroller of the tab, so a letter acts there', async () => {
    setup([session({ state: 'idle' })], {
      'config.get': configWithSingleKeys,
      ...liveTerminals(),
      'overview.get': () => overviewOf(),
      'changes.get': () => changesView({ workspaces: [] }),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
    });
    const textarea = await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}2{/Control}');
    await waitFor(() =>
      expect(document.activeElement).toContainElement(
        screen.getByRole('region', { name: 'Summary' }),
      ),
    );
    expect(document.activeElement).not.toBe(screen.getByRole('tabpanel', { name: 'Overview' }));
    await user.keyboard('{Control>}3{/Control}');
    await waitFor(() =>
      expect(document.activeElement).toContainElement(
        screen.getByText('The session has no changes to show right now.'),
      ),
    );
    expect(document.activeElement).not.toBe(screen.getByRole('tabpanel', { name: 'Changes' }));
    await user.keyboard('{Control>}4{/Control}');
    expect(await screen.findByRole('tab', { name: 'Git' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await waitFor(() =>
      expect(screen.getByRole('tabpanel', { name: 'Git' })).toContainElement(
        document.activeElement as HTMLElement,
      ),
    );
    await user.keyboard('{Control>}1{/Control}');
    expect(textarea).toHaveFocus();
    await user.keyboard('{Control>}2{/Control}r');
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveFocus();
  });

  it('gives the focus to the scroller that a click lands in, and Shift Up still goes to the tab row', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'overview.get': () => overviewOf(),
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}2{/Control}');
    const text = await screen.findByText('The session reports a summary here when a turn ends.');
    const panel = screen.getByRole('tabpanel', { name: 'Overview' });
    expect(panel).not.toHaveAttribute('tabindex');
    await user.click(text);
    const focused = document.activeElement as HTMLElement;
    expect(focused).toContainElement(text);
    expect(focused).not.toBe(panel);
    expect(panel).toContainElement(focused);
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
  });

  it('goes to the main scroller of an open tab that has no control to focus', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'changes.get': () => changesView({ workspaces: [] }),
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}3{/Control}');
    const empty = await screen.findByText('The session has no changes to show right now.');
    act(() => screen.getByRole('tab', { name: 'Changes' }).focus());
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(document.activeElement).toContainElement(empty);
    expect(document.activeElement).not.toBe(screen.getByRole('tabpanel', { name: 'Changes' }));
  });

  it('moves from the sessions list while a selection in the session header stays', async () => {
    setup(
      [
        session({ id: 's1', state: 'idle' }),
        session({ id: 's2', title: 'Fix login', state: 'idle' }),
      ],
      liveTerminals(),
    );
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    selectText(screen.getByRole('heading', { name: 'Add retries' }));
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(
      within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
        name: /Fix login/,
      }),
    ).toHaveFocus();
    act(() => window.getSelection()!.removeAllRanges());
  });

  it('moves from a terminal while a selection exists, and keeps the key from the program', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    const textarea = await agentTextarea();
    selectText(screen.getByRole('heading', { name: 'Add retries' }));
    act(() => textarea.focus());
    expect(fireEvent.keyDown(textarea, { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true })).toBe(
      false,
    );
    expect(document.activeElement?.closest('header')?.closest('section')).toHaveAccessibleName(
      'Agent terminal',
    );
    act(() => window.getSelection()!.removeAllRanges());
  });

  it('starts a move with no focused control from the open Overview tab, not the hidden terminal', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'overview.get': () => overviewOf(),
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}2{/Control}');
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  });

  it('leaves Shift and an arrow to a text selection outside a terminal', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    const textarea = await agentTextarea();
    act(() => textarea.blur());
    selectText(screen.getByRole('heading', { name: 'Add retries' }));
    expect(
      fireEvent.keyDown(document.body, { key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true }),
    ).toBe(true);
    expect(document.activeElement).toBe(document.body);
    act(() => window.getSelection()!.removeAllRanges());
  });

  it('leaves the single letters alone when no session is open', async () => {
    localStorage.removeItem('sessionhub.lastSession');
    setup([], { 'config.get': configWithSingleKeys });
    await screen.findByText('No session is open.');
    for (const [key, code] of [
      ['r', 'KeyR'],
      ['a', 'KeyA'],
      ['e', 'KeyE'],
      ['x', 'KeyX'],
    ])
      expect(fireEvent.keyDown(document.body, { key, code })).toBe(true);
  });

  it('runs the tab shortcuts from a comment field', async () => {
    setup([session({ id: 's1', state: 'idle' })], {
      ...liveTerminals(),
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    const textarea = await agentTextarea();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Changes/ }));
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.click(screen.getByRole('textbox', { name: /on line 5/ }));
    await user.keyboard('draft');
    await user.keyboard('{Control>}1{/Control}');
    expect(textarea).toHaveFocus();
  });

  it('runs the tab shortcuts from the reply field of a thread', async () => {
    setup([session({ id: 's1', state: 'idle' })], {
      ...liveTerminals(),
      'changes.get': () => changesView({ threads: [thread({ fromLine: 5, toLine: 5 })] }),
      'files.read': () => ({ content: fileContent }),
    });
    const textarea = await agentTextarea();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Changes/ }));
    await user.click(await screen.findByRole('textbox', { name: /Reply/ }));
    await user.keyboard('draft');
    await user.keyboard('{Control>}1{/Control}');
    expect(textarea).toHaveFocus();
  });

  it('leaves the reply field of a thread on Escape and keeps the draft, so the letters act again', async () => {
    setup([session({ id: 's1', state: 'idle' })], {
      'config.get': configWithSingleKeys,
      ...liveTerminals(),
      'changes.get': () => changesView({ threads: [thread({ fromLine: 5, toLine: 5 })] }),
      'files.read': () => ({ content: fileContent }),
    });
    const textarea = await agentTextarea();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Changes/ }));
    const reply = await screen.findByRole('textbox', { name: /Reply/ });
    await user.click(reply);
    await user.keyboard('draft{Escape}');
    expect(reply).not.toHaveFocus();
    expect(reply).toHaveValue('draft');
    await user.keyboard('t');
    expect(textarea).toHaveFocus();
    expect(reply).toHaveValue('draft');
  });

  it('keeps a new comment with a draft on Escape, and closes an empty one', async () => {
    setup([session({ id: 's1', state: 'idle' })], {
      ...liveTerminals(),
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Changes/ }));
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    const comment = screen.getByRole('textbox', { name: /on line 5/ });
    await user.click(comment);
    await user.keyboard('draft{Escape}');
    expect(comment).not.toHaveFocus();
    expect(comment).toHaveValue('draft');
    await user.click(comment);
    await user.clear(comment);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: /on line 5/ })).not.toBeInTheDocument();
  });

  it('returns to the agent terminal on Escape outside a terminal', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    const textarea = await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(textarea).not.toHaveFocus();
    await user.keyboard('{Escape}');
    expect(textarea).toHaveFocus();
  });

  it('returns to the agent terminal on Escape from the Overview tab', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'overview.get': () => overviewOf(),
    });
    const textarea = await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}2{/Control}');
    await screen.findByRole('button', { name: '1 unresolved thread' });
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    act(() => screen.getByRole('tab', { name: 'Overview' }).focus());
    await user.keyboard('{Escape}');
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(textarea).toHaveFocus();
  });

  it('leaves Shift and the horizontal arrows to the Codex question menu in the agent terminal', async () => {
    const codex = session({
      agent: 'codex',
      state: 'working',
      pendingQuestions: [pendingQuestion({ status: 'terminal', options: [] })],
    });
    setup([codex], {
      ...liveTerminals(1),
      'overview.get': () => overviewOf({ session: codex }),
    });
    const agent = await agentTextarea();
    act(() => agent.focus());
    for (const key of ['ArrowLeft', 'ArrowRight']) {
      expect(fireEvent.keyDown(agent, { key, code: key, shiftKey: true })).toBe(true);
      expect(agent).toHaveFocus();
    }
    const [shell] = await screen.findAllByRole('region', { name: 'Shell' });
    const input = shell!.querySelector<HTMLElement>('.xterm-helper-textarea')!;
    act(() => input.focus());
    expect(fireEvent.keyDown(input, { key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true })).toBe(
      false,
    );
  });

  it('lets Escape in a terminal reach the program', async () => {
    setup([session({ state: 'idle' })], liveTerminals(1));
    const agent = await agentTextarea();
    act(() => agent.focus());
    expect(fireEvent.keyDown(agent, { key: 'Escape', code: 'Escape' })).toBe(true);
    const [shell] = await screen.findAllByRole('region', { name: 'Shell' });
    const shellTextarea = shell!.querySelector<HTMLElement>('.xterm-helper-textarea')!;
    act(() => shellTextarea.focus());
    expect(fireEvent.keyDown(shellTextarea, { key: 'Escape', code: 'Escape' })).toBe(true);
    expect(shellTextarea).toHaveFocus();
  });

  it('leaves single letters alone by default even when a session tab has focus', async () => {
    const { request } = setup([session({ state: 'idle' })], liveTerminals());
    await agentTextarea();
    const tab = screen.getByRole('tab', { name: 'Terminal' });
    act(() => tab.focus());
    for (const key of 'sarext') {
      expect(press({ key, code: `Key${key.toUpperCase()}` })).toBe(true);
    }
    expect(tab).toHaveFocus();
    expect(callsOf(request, 'sessions.stop')).toHaveLength(0);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('runs the single letters outside the terminal and outside a text field', async () => {
    const { request } = setup([session({ state: 'idle' })], {
      'config.get': configWithSingleKeys,
      ...liveTerminals(),
      'sessions.openInEditor': () => null,
      'terminals.openExternal': () => null,
    });
    const textarea = await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    await user.keyboard('e');
    expect(request).toHaveBeenCalledWith('sessions.openInEditor', { sessionId: 's1' });
    await user.keyboard('x');
    expect(request).toHaveBeenCalledWith('terminals.openExternal', { sessionId: 's1' });
    await user.keyboard('t');
    expect(textarea).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}r');
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveFocus();
  });

  it('asks before it archives on the letter A', async () => {
    const { request } = setup([session({ state: 'ended' })], {
      'config.get': configWithSingleKeys,
      'sessions.archive': () => null,
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => screen.getByRole('tab', { name: 'Terminal' }).focus());
    await userEvent.setup().keyboard('a');
    expect(screen.getByRole('dialog', { name: 'Archive Add retries?' })).toBeInTheDocument();
    expect(callsOf(request, 'sessions.archive')).toHaveLength(0);
  });

  it('leaves the single letters to the program in the terminal', async () => {
    const { request } = setup([session({ state: 'idle' })], {
      'config.get': configWithSingleKeys,
      ...liveTerminals(),
      'sessions.openInEditor': () => null,
    });
    const textarea = await agentTextarea();
    for (const [key, code] of [
      ['t', 'KeyT'],
      ['r', 'KeyR'],
      ['a', 'KeyA'],
      ['e', 'KeyE'],
      ['x', 'KeyX'],
    ])
      expect(fireEvent.keyDown(textarea, { key, code })).toBe(true);
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(0);
    expect(screen.queryByRole('textbox', { name: 'Session title' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('types the letters and the arrows into the rename field', async () => {
    setup([session({ state: 'idle' })], { ...liveTerminals(), 'config.get': configWithSingleKeys });
    await agentTextarea();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Rename Add retries' }));
    const input = screen.getByRole('textbox', { name: 'Session title' });
    await user.clear(input);
    await user.keyboard('tarex{Shift>}{ArrowLeft}{ArrowUp}{/Shift}');
    expect(input).toHaveValue('tarex');
    expect(input).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('runs no single letter and no move while a dialog is open', async () => {
    const { request } = setup([session({ state: 'idle' })], {
      'config.get': configWithSingleKeys,
      ...liveTerminals(),
      'sessions.openInEditor': () => null,
    });
    await agentTextarea();
    press({ code: 'KeyA', key: 'a', altKey: true });
    const dialog = screen.getByRole('dialog', { name: 'Archive Add retries?' });
    const user = userEvent.setup();
    await user.keyboard('e{Shift>}{ArrowLeft}{ArrowUp}{/Shift}t');
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(0);
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it('runs a More menu item on its letter, and shows each letter in the menu', async () => {
    const { request } = setup([session({ state: 'idle' })], {
      'config.get': configWithSingleKeys,
      ...liveTerminals(),
      'sessions.openInEditor': () => null,
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    const item = (name: RegExp) => screen.getByRole('menuitem', { name });
    expect(item(/Open in editor/)).toHaveTextContent(/E\s*Ctrl Shift E/);
    expect(item(/External terminal/)).toHaveTextContent(/X\s*Ctrl Shift X/);
    expect(item(/Rename/)).toHaveTextContent(/R\s*Alt R/);
    expect(item(/Stop/)).toHaveTextContent(/S\s*Alt S/);
    expect(item(/Archive/)).toHaveTextContent(/A\s*Alt A/);
    await user.keyboard('e');
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('uses the single letters that the configuration gives', async () => {
    const { request } = setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'config.get': () => ({
        ...defaultConfig(),
        shortcuts: { letterEditor: 'O', letterRename: null },
      }),
      'sessions.openInEditor': () => null,
    });
    await agentTextarea();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    act(() => screen.getByRole('tab', { name: 'Terminal' }).focus());
    const user = userEvent.setup();
    await user.keyboard('er');
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(0);
    expect(screen.queryByRole('textbox', { name: 'Session title' })).not.toBeInTheDocument();
    await user.keyboard('o');
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(1);
  });

  it('asks before it archives on the letter A in the open More menu, also for an ended session', async () => {
    const { request } = setup([session({ state: 'ended' })], {
      'config.get': configWithSingleKeys,
      'sessions.archive': () => null,
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.keyboard('a');
    expect(screen.getByRole('dialog', { name: 'Archive Add retries?' })).toBeInTheDocument();
    expect(callsOf(request, 'sessions.archive')).toHaveLength(0);
  });

  it('runs only T from a row of the sessions list that is not the open session', async () => {
    const { request } = setup(twoSessions, {
      'config.get': configWithSingleKeys,
      ...liveTerminals(),
      'sessions.openInEditor': () => null,
      'terminals.openExternal': () => null,
    });
    const textarea = await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}{ArrowDown}');
    const row = within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
      name: /Fix login/,
    });
    expect(row).toHaveFocus();
    await user.keyboard('raex');
    expect(screen.queryByRole('textbox', { name: 'Session title' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(0);
    expect(callsOf(request, 'terminals.openExternal')).toHaveLength(0);
    expect(row).toHaveFocus();
    await user.keyboard('t');
    expect(textarea).toHaveFocus();
  });

  it('runs the single letters from the row of the open session', async () => {
    const { request } = setup(twoSessions, {
      'config.get': configWithSingleKeys,
      ...liveTerminals(),
      'sessions.openInEditor': () => null,
    });
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}e');
    expect(callsOf(request, 'sessions.openInEditor')).toHaveLength(1);
  });

  it('goes to the agent terminal on a move when no part of the window has the focus', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    const textarea = await agentTextarea();
    act(() => textarea.blur());
    expect(document.activeElement).toBe(document.body);
    await userEvent.setup().keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(textarea).toHaveFocus();
  });

  it('puts the focus on the shell row above when a shell closes, then on the agent terminal', async () => {
    let open = ['sh1', 'sh2'];
    const { client } = setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'terminals.list': () => [
        terminal({ id: 'agent' }),
        ...open.map((id) => terminal({ id, kind: 'shell', title: 'shell' })),
      ],
      'terminals.close': ({ terminalId }) => {
        open = open.filter((id) => id !== terminalId);
        return null;
      },
    });
    const [first, second] = await screen.findAllByRole('region', { name: 'Shell' });
    const textareaOf = (region: HTMLElement) =>
      region.querySelector<HTMLElement>('.xterm-helper-textarea')!;
    const firstTextarea = textareaOf(first!);
    act(() => textareaOf(second!).focus());
    const closeFocused = async () => {
      press({ code: 'KeyW', key: 'W', ctrlKey: true, shiftKey: true });
      await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    };
    await closeFocused();
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Shell' })).toHaveLength(1));
    expect(firstTextarea).toHaveFocus();
    await closeFocused();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Shell' })).toBeNull());
    expect(await agentTextarea()).toHaveFocus();
  });

  it('goes to Reopen when the session has no agent terminal, on Escape, T and the moves', async () => {
    setup([session({ state: 'ended' })], { 'config.get': configWithSingleKeys });
    const reopen = await screen.findByRole('button', { name: 'Reopen' });
    const terminalTab = screen.getByRole('tab', { name: 'Terminal' });
    const user = userEvent.setup();
    act(() => terminalTab.focus());
    await user.keyboard('{Escape}');
    expect(reopen).toHaveFocus();
    act(() => terminalTab.focus());
    await user.keyboard('t');
    expect(reopen).toHaveFocus();
    act(() => terminalTab.focus());
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(reopen).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(screen.getByRole('button', { name: /^Ended/ })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(reopen).toHaveFocus();
  });

  it('goes to Take over on Escape in a session that runs outside sessionhub', async () => {
    setup([session({ state: 'idle', outside: true })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => screen.getByRole('tab', { name: 'Terminal' }).focus());
    await userEvent.setup().keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Take over' })).toHaveFocus();
  });

  it('leaves Escape alone when there is no terminal to go back to', async () => {
    localStorage.removeItem('sessionhub.lastSession');
    setup([]);
    await screen.findByText('No session is open.');
    expect(fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })).toBe(true);
  });

  it('gives Tab back the open tab when the focus leaves the tab row', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    await agentTextarea();
    const tab = (name: string) => screen.getByRole('tab', { name });
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{/Shift}{ArrowRight}');
    expect(tab('Overview')).toHaveAttribute('tabindex', '0');
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(tab('Terminal')).toHaveAttribute('tabindex', '0');
    expect(tab('Overview')).toHaveAttribute('tabindex', '-1');
  });

  it('gives Tab back the open session when the focus leaves the sessions list', async () => {
    setup(twoSessions, liveTerminals());
    await agentTextarea();
    const row = (name: RegExp) =>
      within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', { name });
    const user = userEvent.setup();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}{ArrowDown}');
    expect(row(/Fix login/)).toHaveAttribute('tabindex', '0');
    await user.keyboard('{Escape}');
    expect(row(/Add retries/)).toHaveAttribute('tabindex', '0');
    expect(row(/Fix login/)).toHaveAttribute('tabindex', '-1');
  });

  it('focuses the handle next to the focused pane on Ctrl+Shift+R, and Escape goes back', async () => {
    setup(twoSessions, liveTerminals(2));
    const agent = await agentTextarea();
    act(() => agent.focus());
    const user = userEvent.setup();
    await user.keyboard('{Control>}{Shift>}R{/Shift}{/Control}');
    expect(screen.getByRole('separator', { name: 'Agent terminal width' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(agent).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowRight}{ArrowDown}{/Shift}');
    await user.keyboard('{Control>}{Shift>}R{/Shift}{/Control}');
    expect(screen.getByRole('separator', { name: 'Shell row 1 height' })).toHaveFocus();
  });

  it.each(['Terminal', 'Overview'])(
    'reaches the header of a shell with Shift Up in %s, and goes back with Shift Down',
    async (tab) => {
      setup(twoSessions, { ...liveTerminals(1), 'overview.get': () => overviewOf() });
      await userEvent.click(await screen.findByRole('tab', { name: tab }));
      const row = await screen.findByRole('region', { name: 'Shell' });
      const shell = await waitForTextarea(row);
      act(() => shell.focus());
      const user = userEvent.setup();
      await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
      expect(within(row).getByRole('button', { name: 'Close shell' })).toHaveFocus();
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
      expect(shell).toHaveFocus();
    },
  );

  it('moves the focus to the agent terminal on Ctrl+Shift+P from a shell header', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(1),
      'config.get': () => defaultConfig(),
      'overview.get': () =>
        overviewOf({
          status: {
            summary: 'Working',
            phases: [{ title: 'Build the column', state: 'doing' }],
            diagram: null,
            at: Date.now(),
          },
        }),
      'changes.get': () => changesView({ workspaces: [] }),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
    });
    const row = await screen.findByRole('region', { name: 'Shell' });
    act(() => within(row).getByRole('button', { name: 'Close shell' }).focus());
    fireEvent.keyDown(document.activeElement!, {
      key: 'P',
      code: 'KeyP',
      ctrlKey: true,
      shiftKey: true,
    });
    await screen.findByRole('region', { name: 'Phases' });
    expect(await agentTextarea()).toHaveFocus();
  });

  it('focuses the handle above a lower shell on Ctrl+Shift+R from its header', async () => {
    setup(twoSessions, liveTerminals(2));
    const rows = await screen.findAllByRole('region', { name: 'Shell' });
    act(() => within(rows[1]!).getByRole('button', { name: 'Close shell' }).focus());
    await userEvent.setup().keyboard('{Control>}{Shift>}R{/Shift}{/Control}');
    expect(screen.getByRole('separator', { name: 'Shell row 1 height' })).toHaveFocus();
  });

  it('steps from the shell tabs to Close with Right, opening each tab on the way', async () => {
    setup(twoSessions, {
      ...liveTerminals(3),
      'config.get': () => ({
        ...defaultConfig(),
        terminal: { ...defaultConfig().terminal, shellRows: 1 },
      }),
    });
    const strip = await screen.findByRole('tablist', { name: 'Shells' });
    const tabs = within(strip).getAllByRole('tab');
    act(() => tabs[0]!.focus());
    const user = userEvent.setup();
    await user.keyboard('{ArrowRight}');
    expect(tabs[1]).toHaveFocus();
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('button', { name: 'Close shell' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(tabs[2]).toHaveFocus();
  });

  it('keeps the zone ring hidden on startup and while typing in the terminal', async () => {
    setup(twoSessions, liveTerminals());
    expect(await agentTextarea()).toHaveFocus();
    expect(zoneRing()).toHaveLength(0);
    await userEvent.setup().keyboard('git status{ArrowLeft}');
    expect(zoneRing()).toHaveLength(0);
  });

  it.each(['{Enter}', '[Space]'])('shows the zone ring when %s opens Settings', async (key) => {
    setup(twoSessions, liveTerminals());
    await agentTextarea();
    const gear = screen.getByRole('button', { name: 'Settings' });
    act(() => gear.focus());
    await userEvent.setup().keyboard(key);
    const heading = await screen.findByRole('heading', { name: 'Settings' });
    expect(heading).toHaveFocus();
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(heading);
  });

  it('shows the zone ring when an arrow moves between native radio buttons', async () => {
    setup([], { 'config.get': defaultConfig }, <App openAt={{ settings: 'themes' }} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Customize Midnight' }));
    const widths = within(screen.getByRole('radiogroup', { name: 'Border width' }));
    await user.click(widths.getByRole('radio', { name: '1 px' }));
    await user.keyboard('{ArrowRight}');
    const next = widths.getByRole('radio', { name: '2 px' });
    expect(next).toHaveFocus();
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(next);
  });

  it('shows the zone ring when Shift+F10 opens the project menu', async () => {
    setup([session({ projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': () => projectView(),
    });
    const group = await screen.findByRole('group', { name: 'Session export' });
    const project = within(group).getByRole('button', { name: /^Session export/ });
    await userEvent.setup().click(project);
    expect(zoneRing()).toHaveLength(0);
    const menu = group.querySelector<HTMLElement>('[popover]')!;
    menu.showPopover = () => {
      menu.style.display = 'block';
    };
    fireEvent.keyDown(project, { key: 'F10', code: 'F10', shiftKey: true });
    fireEvent.contextMenu(project);
    const rename = screen.getByRole('menuitem', { name: 'Rename project' });
    expect(rename).toHaveFocus();
    expect(zoneRing()[0]).toContainElement(rename);
  });

  it('shows the zone ring when focus moves between native select options', async () => {
    setup([], { 'config.get': defaultConfig }, <App openAt={{ settings: 'agents' }} />);
    const select = await screen.findByRole('combobox', { name: 'Default agent' });
    const options = within(select);
    const first = options.getByRole('option', { name: 'claude' });
    const next = options.getByRole('option', { name: 'codex' });
    await userEvent.setup().click(select);
    fireEvent.focusIn(first);
    expect(zoneRing()).toHaveLength(0);
    fireEvent.keyDown(first, { key: 'ArrowDown', code: 'ArrowDown' });
    fireEvent.focusIn(next);
    expect(zoneRing()[0]).toContainElement(next);
  });

  it.each(['typing', 'zoom', 'dictation', 'custom zoom'])(
    'keeps the zone ring hidden after %s and shell exit',
    async (action) => {
      let open = true;
      const { client } = setup(
        [session({ state: 'idle' })],
        {
          ...liveTerminals(),
          'config.get': () => ({
            ...defaultConfig(),
            shortcuts: action === 'custom zoom' ? { zoomIn: 'Ctrl+Enter' } : {},
          }),
          'terminals.list': () => [
            terminal({ id: 'agent' }),
            ...(open ? [terminal({ id: 'sh1', kind: 'shell', title: 'shell' })] : []),
          ],
        },
        <>
          <ZoomKeys />
          <App />
        </>,
      );
      const shell = await screen.findByRole('region', { name: 'Shell' });
      const input = shell.querySelector<HTMLElement>('.xterm-helper-textarea')!;
      input.addEventListener('keydown', (event) => event.preventDefault());
      const user = userEvent.setup();
      if (action === 'custom zoom') {
        act(() => within(shell).getByRole('button', { name: 'Close shell' }).focus());
        await user.keyboard('{Control>}{Enter}{/Control}');
      } else {
        await user.click(input);
        if (action === 'typing') await user.keyboard('exit{Enter}');
        else await user.keyboard(action === 'zoom' ? '{Control>}={/Control}' : '{Alt>}v{/Alt}');
      }
      open = false;
      await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
      await waitFor(() => expect(input).not.toBeInTheDocument());
      expect(await agentTextarea()).toHaveFocus();
      expect(zoneRing()).toHaveLength(0);
    },
  );

  it.each(['Enter', 'Escape'])('shows the zone ring when %s ends a session rename', async (key) => {
    setup(twoSessions, liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    const name = { name: 'Rename Add retries' };
    await user.click(screen.getByRole('button', name));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Session title' }), { key, code: key });
    const title = screen.getByRole('button', name);
    fireEvent.keyUp(title, { key, code: key });
    expect(title).toHaveFocus();
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(title);
  });

  it('shows the zone ring when Enter submits a project rename and focus returns', async () => {
    setup([session({ projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': () => projectView(),
      'projects.rename': () => null,
    });
    const user = userEvent.setup();
    const group = await screen.findByRole('group', { name: 'Session export' });
    await user.click(within(group).getByRole('button', { name: /^Session export/ }));
    const more = await screen.findByRole('button', { name: 'More' });
    await user.click(more);
    await user.click(screen.getByRole('menuitem', { name: /Rename project/ }));
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveFocus();
    await user.keyboard('Backup{Enter}');
    await waitFor(() => expect(more).toHaveFocus());
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(more);
  });

  it('shows the zone ring when the Settings search shortcut moves focus', async () => {
    setup(twoSessions, liveTerminals());
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings' });
    expect(zoneRing()).toHaveLength(0);
    await user.keyboard('{Control>}f{/Control}');
    const search = screen.getByLabelText('Search settings');
    expect(search).toHaveFocus();
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(search);
  });

  it('shows the zone ring when a custom shortcut moves focus after a click', async () => {
    setup(twoSessions, { ...liveTerminals(), 'config.get': configWithSingleKeys });
    const agent = await agentTextarea();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    await user.keyboard('t');
    expect(agent).toHaveFocus();
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(agent);
  });

  it('hides the zone ring on clicks until the keyboard moves focus again', async () => {
    setup(twoSessions, liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    const terminal = screen.getByRole('tab', { name: 'Terminal' });
    const tabs = screen.getByRole('tablist', { name: 'Session views' });
    await user.click(terminal);
    expect(terminal).toHaveFocus();
    expect(zoneRing()).toHaveLength(0);

    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
    expect(zoneRing()).toEqual([tabs]);
    await user.keyboard('{ArrowLeft}');
    expect(terminal).toHaveFocus();
    await user.click(terminal);
    expect(terminal).toHaveFocus();
    expect(zoneRing()).toHaveLength(0);

    await user.tab({ shift: true });
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(document.activeElement as HTMLElement);
  });

  it('keeps the zone ring hidden when the window regains focus', async () => {
    setup(twoSessions, liveTerminals());
    const agent = await agentTextarea();
    await userEvent.setup().keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(zoneRing()).toHaveLength(1);
    fireEvent.blur(window);
    act(() => agent.focus());
    expect(agent).toHaveFocus();
    expect(zoneRing()).toHaveLength(0);
  });

  it('keeps the zone ring hidden after adjusting a terminal pane', async () => {
    setup(twoSessions, liveTerminals(1));
    const agent = await agentTextarea();
    const user = userEvent.setup();
    await user.click(screen.getByRole('separator', { name: 'Agent terminal width' }));
    await user.keyboard('{ArrowRight}');
    act(() => agent.focus());
    expect(agent).toHaveFocus();
    expect(zoneRing()).toHaveLength(0);
  });

  it('marks only the zone that the keyboard moves focus to', async () => {
    setup(twoSessions, liveTerminals(1));
    const agent = await agentTextarea();
    act(() => agent.focus());
    const user = userEvent.setup();
    const expectRingOn = (label: string) => {
      const ring = zoneRing();
      expect(ring, label).toHaveLength(1);
      expect(ring[0], label).toContainElement(document.activeElement as HTMLElement);
    };
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expectRingOn('shell');
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expectRingOn('agent terminal');
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expectRingOn('shell header');
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expectRingOn('tab row');
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expectRingOn('session name');
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expectRingOn('header buttons');
    await user.keyboard('{Escape}{Shift>}{ArrowLeft}{/Shift}');
    expectRingOn('sessions list');
    act(() => screen.getByRole('separator', { name: 'Sidebar width' }).focus());
    expect(zoneRing()).toHaveLength(0);
  });
});

describe('App session switcher', () => {
  beforeEach(() => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  const threeSessions = [
    session({ id: 's1', state: 'idle' }),
    session({ id: 's2', title: 'Fix login', state: 'idle' }),
    session({ id: 's3', title: 'Ship docs', state: 'idle' }),
  ];
  const row = (name: RegExp) =>
    within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', { name });

  it('marks a session while Ctrl is held, and opens it when Ctrl is released', async () => {
    setup(threeSessions, liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}{Tab}');
    expect(row(/Fix login/)).toHaveAttribute('data-switch-target', 'true');
    expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
    await user.keyboard('{Tab}');
    expect(row(/Ship docs/)).toHaveAttribute('data-switch-target', 'true');
    expect(row(/Fix login/)).not.toHaveAttribute('data-switch-target');
    await user.keyboard('{/Control}');
    expect(await screen.findByRole('heading', { name: 'Ship docs' })).toBeInTheDocument();
    expect(row(/Ship docs/)).not.toHaveAttribute('data-switch-target');
  });

  it('steps down the sidebar from the open session, and wraps at the end', async () => {
    setup(threeSessions, liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}{Tab}{/Control}');
    expect(await screen.findByRole('heading', { name: 'Fix login' })).toBeInTheDocument();
    await user.keyboard('{Control>}{Tab}{/Control}');
    expect(await screen.findByRole('heading', { name: 'Ship docs' })).toBeInTheDocument();
    await user.keyboard('{Control>}{Tab}{/Control}');
    expect(await screen.findByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
  });

  it('steps back with Ctrl+Shift+Tab', async () => {
    setup(threeSessions, liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}{Shift>}{Tab}{/Shift}');
    expect(row(/Ship docs/)).toHaveAttribute('data-switch-target', 'true');
    await user.keyboard('{/Control}');
    expect(await screen.findByRole('heading', { name: 'Ship docs' })).toBeInTheDocument();
  });

  it('opens nothing after Escape', async () => {
    setup(threeSessions, liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}{Tab}{Escape}{/Control}');
    expect(row(/Fix login/)).not.toHaveAttribute('data-switch-target');
    expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
  });

  it.each(['{Tab>}{Shift>}{/Tab}{/Shift}', '{Tab}='])(
    'keeps the zone ring when other keys overlap a session switch with Ctrl and %s',
    async (keys) => {
      setup(
        threeSessions,
        { ...liveTerminals(), 'config.get': defaultConfig },
        <>
          <ZoomKeys />
          <App />
        </>,
      );
      await agentTextarea();
      const user = userEvent.setup();
      await user.click(screen.getByRole('tab', { name: 'Terminal' }));
      await user.keyboard('{Control>}' + keys + '{/Control}');
      expect(await screen.findByRole('heading', { name: 'Fix login' })).toBeInTheDocument();
      const agent = await agentTextarea();
      expect(agent).toHaveFocus();
      expect(zoneRing()).toHaveLength(1);
      expect(zoneRing()[0]).toContainElement(agent);
    },
  );

  it('goes back to the first session after a click on another one during the switch', async () => {
    setup(threeSessions, liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}{Tab}');
    await user.click(row(/Ship docs/));
    expect(await screen.findByRole('heading', { name: 'Ship docs' })).toBeInTheDocument();
    expect(zoneRing()).toHaveLength(0);
    await user.keyboard('{Tab}{Tab}');
    expect(row(/Add retries/)).toHaveAttribute('data-switch-target', 'true');
    await user.keyboard('{/Control}');
    expect(await screen.findByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
    const agent = await agentTextarea();
    expect(agent).toHaveFocus();
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(agent);
  });

  it.each([
    { name: 'Ctrl+Tab', hold: '{Control>}{Tab}', release: '{/Control}' },
    { name: 'Ctrl+Alt+J', hold: '{Control>}{Alt>}j', release: '{/Alt}{/Control}' },
  ])(
    'keeps the session when a dialog opens during a switch with $name',
    async ({ hold, release }) => {
      setup(
        [
          session({ id: 's1', state: 'idle' }),
          session({ id: 's2', title: 'Fix login', state: 'needs_you' }),
        ],
        liveTerminals(),
      );
      await agentTextarea();
      const user = userEvent.setup();
      await user.keyboard(hold);
      expect(row(/Fix login/)).toHaveAttribute('data-switch-target', 'true');
      await user.click(screen.getByRole('button', { name: /^Open a repo/ }));
      expect(await screen.findByRole('dialog', { name: /repo|session/i })).toBeInTheDocument();
      await user.keyboard(release);
      expect(row(/Fix login/)).not.toHaveAttribute('data-switch-target');
      expect(row(/Fix login/)).not.toHaveAttribute('aria-current');
      expect(row(/Add retries/)).toHaveAttribute('aria-current', 'true');
    },
  );

  it('does nothing with one active session', async () => {
    setup([session({ id: 's1', state: 'idle' })], liveTerminals());
    await agentTextarea();
    const user = userEvent.setup();
    await user.keyboard('{Control>}{Tab}');
    expect(row(/Add retries/)).not.toHaveAttribute('data-switch-target');
    await user.keyboard('{/Control}');
  });

  describe('for sessions that need the owner', () => {
    const asks = { state: 'needs_you', attention: 'Merge it?' } as const;
    const mixed = [
      session({ id: 's0', title: 'Update deps', createdAt: 0, ...asks }),
      session({ id: 's1', state: 'idle', createdAt: 1 }),
      session({ id: 's2', title: 'Fix login', state: 'working', createdAt: 2 }),
      session({ id: 's3', title: 'Ship docs', createdAt: 3, ...asks }),
    ];
    const target = () =>
      document.querySelector('[data-switch-target]')?.getAttribute('data-session-id') ?? null;

    it('opens the first one from the top on one press', async () => {
      setup(mixed, liveTerminals());
      await agentTextarea();
      const user = userEvent.setup();
      await user.keyboard('{Control>}{Alt>}j');
      expect(target()).toBe('s0');
      expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
      await user.keyboard('{/Alt}{/Control}');
      expect(await screen.findByRole('heading', { name: 'Update deps' })).toBeInTheDocument();
      expect(target()).toBeNull();
    });

    it('shows the zone ring when reversing a custom session switch after a click', async () => {
      setup(mixed, {
        ...liveTerminals(),
        'config.get': () => ({ ...defaultConfig(), shortcuts: { nextNeedsYou: 'Ctrl+Shift+N' } }),
      });
      await agentTextarea();
      const user = userEvent.setup();
      await user.keyboard('{Control>}{Shift>}N{/Shift}');
      expect(target()).toBe('s0');
      await user.click(screen.getByRole('tab', { name: 'Terminal' }));
      await user.keyboard('n{/Control}');
      expect(await screen.findByRole('heading', { name: 'Ship docs' })).toBeInTheDocument();
      const agent = await agentTextarea();
      expect(agent).toHaveFocus();
      expect(zoneRing()).toHaveLength(1);
      expect(zoneRing()[0]).toContainElement(agent);
    });

    it('goes on to the next one, back with Shift, and wraps at the end', async () => {
      setup(mixed, liveTerminals());
      await agentTextarea();
      const user = userEvent.setup();
      await user.keyboard('{Control>}{Alt>}jj');
      expect(target()).toBe('s3');
      await user.keyboard('j');
      expect(target()).toBe('s0');
      await user.keyboard('{Shift>}j{/Shift}');
      expect(target()).toBe('s3');
      await user.keyboard('{/Control}{/Alt}');
      expect(await screen.findByRole('heading', { name: 'Ship docs' })).toBeInTheDocument();
    });

    it('starts below the open session when that one needs the owner too', async () => {
      localStorage.setItem('sessionhub.lastSession', 's0');
      setup(mixed, liveTerminals());
      await agentTextarea();
      await userEvent.setup().keyboard('{Control>}{Alt>}j{/Alt}{/Control}');
      expect(await screen.findByRole('heading', { name: 'Ship docs' })).toBeInTheDocument();
    });

    it('opens nothing after Escape', async () => {
      setup(mixed, liveTerminals());
      await agentTextarea();
      await userEvent.setup().keyboard('{Control>}{Alt>}j{Escape}{/Alt}{/Control}');
      expect(target()).toBeNull();
      expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
    });

    it('keeps the key from the terminal when no other session needs the owner', async () => {
      setup(threeSessions, liveTerminals());
      const terminal = await agentTextarea();
      const reached = vi.fn();
      terminal.addEventListener('keydown', reached);
      const press = { key: 'j', code: 'KeyJ', ctrlKey: true, altKey: true };
      expect(fireEvent.keyDown(terminal, press)).toBe(false);
      expect(reached).not.toHaveBeenCalled();
      expect(target()).toBeNull();
    });

    it('cancels a switch with Ctrl+Tab when no session needs the owner', async () => {
      setup(threeSessions, liveTerminals());
      await agentTextarea();
      const user = userEvent.setup();
      await user.keyboard('{Control>}{Tab}');
      expect(target()).toBe('s2');
      await user.keyboard('{Alt>}j');
      expect(target()).toBeNull();
      await user.keyboard('{/Alt}{/Control}');
      expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
    });

    it('cancels a switch of the session panel when no session needs the owner', async () => {
      setup(threeSessions, liveTerminals());
      await agentTextarea();
      const user = userEvent.setup();
      const marked = () =>
        screen.queryAllByRole('tab').filter((tab) => 'switchTarget' in tab.dataset);
      await user.keyboard('{Control>}p');
      expect(marked()).toHaveLength(1);
      await user.keyboard('{Alt>}j');
      expect(marked()).toHaveLength(0);
      await user.keyboard('{/Alt}{/Control}');
    });

    it('opens the session behind Settings', async () => {
      localStorage.setItem('sessionhub.lastSession', 's0');
      setup(mixed.slice(0, 3), liveTerminals());
      await agentTextarea();
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Settings' }));
      await screen.findByRole('heading', { name: 'Settings' });
      await user.keyboard('{Control>}{Alt>}j{/Alt}{/Control}');
      expect(await screen.findByRole('heading', { name: 'Update deps' })).toBeInTheDocument();
    });

    it('starts over with the other list when the key changes during a switch', async () => {
      setup(mixed, liveTerminals());
      await agentTextarea();
      const user = userEvent.setup();
      await user.keyboard('{Control>}{Tab}');
      expect(target()).toBe('s2');
      await user.keyboard('{Alt>}j');
      expect(target()).toBe('s0');
      await user.keyboard('{/Alt}{/Control}');
      expect(await screen.findByRole('heading', { name: 'Update deps' })).toBeInTheDocument();
    });

    it('ends a switch of the session panel, so only the session changes', async () => {
      setup(mixed, liveTerminals());
      await agentTextarea();
      const user = userEvent.setup();
      const marked = () =>
        screen.queryAllByRole('tab').filter((tab) => 'switchTarget' in tab.dataset);
      await user.keyboard('{Control>}p');
      expect(marked()).toHaveLength(1);
      await user.keyboard('{Alt>}j');
      expect(marked()).toHaveLength(0);
      expect(target()).toBe('s0');
      await user.keyboard('{/Alt}{/Control}');
      expect(await screen.findByRole('heading', { name: 'Update deps' })).toBeInTheDocument();
    });

    it('marks the row of a folded project that holds the session', async () => {
      localStorage.setItem('sidebar.project.p1', 'folded');
      onTestFinished(() => localStorage.removeItem('sidebar.project.p1'));
      setup(
        [
          session({ id: 's1' }),
          session({ id: 's2', title: 'Export API', projectId: 'p1', ...asks }),
        ],
        {
          ...liveTerminals(),
          'projects.list': () => [
            {
              id: 'p1',
              name: 'Session export',
              summary: '',
              ownerId: 'owner',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      );
      await agentTextarea();
      const user = userEvent.setup();
      await user.keyboard('{Control>}{Alt>}j');
      expect(row(/^Session export/)).toHaveAttribute('data-switch-target', 'true');
      await user.keyboard('{/Alt}{/Control}');
      expect(await screen.findByRole('heading', { name: 'Export API' })).toBeInTheDocument();
      expect(row(/^Session export/)).not.toHaveAttribute('data-switch-target');
    });

    it('goes by the key of the configuration, and leaves it to a recording in Settings', async () => {
      setup(mixed, {
        ...liveTerminals(),
        'config.get': () => ({ ...defaultConfig(), shortcuts: { nextNeedsYou: 'Alt+N' } }),
      });
      await agentTextarea();
      const user = userEvent.setup();
      await user.keyboard('{Control>}{Alt>}j{/Alt}{/Control}');
      expect(target()).toBeNull();
      await user.keyboard('{Alt>}n');
      expect(target()).toBe('s0');
      await user.keyboard('{Escape}{/Alt}');
      await user.click(screen.getByRole('button', { name: 'Settings' }));
      await user.click(await findTab('Shortcuts'));
      const setting = await screen.findByRole('row', { name: /^Next session that needs you/ });
      await user.click(within(setting).getByRole('button', { name: 'Change' }));
      await user.keyboard('{Alt>}n{/Alt}');
      expect(within(setting).queryByText(/Press the new keys/)).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    });
  });
});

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
      host: { host: 'github', hostName: 'GitHub', prUrl, threadId: 'T9', outdated: false },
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

  it('moves between the review groups of the Changes tab with Shift and an arrow, and to the tab row and back through the totals', async () => {
    const two = changesView({
      workspaces: [
        workspace({
          changes: [
            change([changeFile()]),
            { ...change([changeFile({ path: 'backoff.go' })]), id: 'c2', title: 'Backoff' },
          ],
        }),
      ],
    });
    setup([session({ id: 's1' })], {
      'changes.get': () => two,
      'files.read': () => ({ content: fileContent }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Changes/ }));
    act(() => screen.getByRole('button', { name: 'Retry restores' }).focus());
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(screen.getByRole('button', { name: 'Backoff' })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Navigation' })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    const totals = within(screen.getByRole('group', { name: 'Total changes' })).getByRole('button');
    expect(totals).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(screen.getByRole('button', { name: 'Retry restores' })).toHaveFocus();
  });

  it('goes from the tab row to the totals of a review session and back', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' };
    setup([session({ id: 's1', title: 'Review Renew', review })], {
      'reviews.get': ({ sessionId }) => reviewView({ sessionId }),
      'files.read': () => ({ content: fileContent }),
    });
    await screen.findByRole('heading', { name: 'Review Renew' });
    const user = userEvent.setup();
    const tab = screen.getByRole('tab', { name: /Changes/ });
    await user.click(tab);
    const totals = within(await screen.findByRole('group', { name: 'Total changes' }));
    act(() => tab.focus());
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(totals.getByRole('button')).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(tab).toHaveFocus();
    for (const name of ['Files', /Your review/]) {
      await user.click(screen.getByRole('tab', { name }));
      await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
      expect(tab).toHaveFocus();
    }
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

describe('App push to talk', () => {
  beforeEach(() => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  const altV = { key: 'v', code: 'KeyV', altKey: true };

  const listening = async () => {
    const bridge = setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'config.get': () => defaultConfig(),
    });
    const textarea = await agentTextarea();
    const reached = vi.fn();
    textarea.addEventListener('keydown', reached);
    textarea.addEventListener('keyup', reached);
    const kept = !fireEvent.keyDown(textarea, altV);
    await waitFor(() => expect(bridge.speech.speech.start).toHaveBeenCalled());
    await act(async () => bridge.speech.ready());
    await screen.findByText('Listening');
    return { ...bridge, textarea, reached, kept };
  };

  it('keeps Alt+V from the terminal and starts listening', async () => {
    const { reached, kept, speech } = await listening();
    expect(kept).toBe(true);
    expect(reached).not.toHaveBeenCalled();
    expect(speech.speech.start).toHaveBeenCalledWith('moonshine-base');
  });

  it('keeps the repeats of a held Alt+V from the terminal and starts once', async () => {
    const { textarea, reached, speech } = await listening();
    expect(fireEvent.keyDown(textarea, { ...altV, repeat: true })).toBe(false);
    expect(reached).not.toHaveBeenCalled();
    expect(speech.speech.start).toHaveBeenCalledTimes(1);
  });

  it('stops listening on the keyup of Alt, and keeps that keyup from the terminal', async () => {
    const { textarea, reached, speech } = await listening();
    expect(fireEvent.keyUp(textarea, { key: 'Alt', code: 'AltLeft' })).toBe(false);
    expect(reached).not.toHaveBeenCalled();
    expect(speech.speech.stop).toHaveBeenCalled();
    expect(screen.getByText('Transcribing')).toBeInTheDocument();
  });

  it('stops listening when the window loses the focus', async () => {
    const { speech } = await listening();
    fireEvent.blur(window);
    expect(speech.speech.stop).toHaveBeenCalled();
  });

  it('lets a keyup reach the terminal when nothing listens', async () => {
    setup([session({ state: 'idle' })], liveTerminals());
    const textarea = await agentTextarea();
    expect(fireEvent.keyUp(textarea, { key: 'Alt', code: 'AltLeft' })).toBe(true);
  });

  it('types the final text into the agent terminal without Enter', async () => {
    const { textarea, speech, request } = await listening();
    fireEvent.keyUp(textarea, { key: 'v', code: 'KeyV' });
    act(() => speech.emit({ type: 'final', text: 'run the tests' }));
    await waitFor(() =>
      expect(callsOf(request, 'terminals.write')).toEqual([
        ['terminals.write', { terminalId: 'agent', data: 'run the tests ' }],
      ]),
    );
  });

  it('opens the Terminal tab when listening starts from another tab', async () => {
    const { speech } = setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'overview.get': () => overviewOf(),
      'config.get': () => defaultConfig(),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Overview/ }));
    fireEvent.keyDown(document.body, altV);
    expect(screen.getByRole('tab', { name: /Terminal/ })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(speech.speech.start).toHaveBeenCalled());
  });

  it('does not listen while Settings shows', async () => {
    const { speech } = setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'config.get': () => defaultConfig(),
    });
    await agentTextarea();
    fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true });
    await screen.findByRole('heading', { name: 'Settings' });
    fireEvent.keyDown(document.activeElement!, altV);
    await act(async () => {});
    expect(speech.speech.requestMicrophone).not.toHaveBeenCalled();
  });

  it('dictates into the focused draft while Alt+V is held, and leaves the terminal alone', async () => {
    const { speech, request } = setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'config.get': () => defaultConfig(),
      'git.get': () => ({ items: [prItem(5)], hosts: [], threads: [] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    await user.click(await screen.findByRole('button', { name: 'Comment on GitHub' }));
    const draft = screen.getByRole('textbox', { name: 'Comment on GitHub' });
    await user.type(draft, 'First');
    expect(fireEvent.keyDown(draft, altV)).toBe(false);
    await waitFor(() => expect(speech.speech.start).toHaveBeenCalled());
    await act(async () => speech.ready());
    await screen.findByText('Listening');
    expect(fireEvent.keyDown(draft, { ...altV, repeat: true })).toBe(false);
    expect(speech.speech.start).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(draft, { key: 'v', code: 'KeyV' });
    expect(speech.speech.stop).toHaveBeenCalled();
    act(() => speech.emit({ type: 'final', text: 'rename it' }));
    expect(draft).toHaveValue('First rename it');
    const git = screen.getByRole('tab', { name: 'Git' });
    expect(git).toHaveAttribute('aria-selected', 'true');
    act(() => git.focus());
    expect(git).toHaveFocus();
    expect(zoneRing()).toHaveLength(0);
    expect(callsOf(request, 'terminals.write')).toEqual([]);
    expect(callsOf(request, 'git.reply')).toEqual([]);
  });
});

describe('App alerts', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  it('opens the question in its session overview and marks the alert read', async () => {
    const waiting = session({
      id: 's2',
      title: 'Fix login',
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Which branch?',
    });
    const { alerts } = setup([session({ id: 's1' }), waiting], {
      'overview.get': () => overviewOf({ session: waiting }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open({ kind: 'session', sessionId: 's2' }, 'question'));
    expect(await screen.findByRole('region', { name: 'Needs you' })).toHaveTextContent(
      'Which branch?',
    );
    expect(screen.getByRole('heading', { name: 'Fix login' })).toBeVisible();
    expect(alerts.mark).toHaveBeenCalledWith(['question'], true);
    const prompt = screen.getByRole('region', { name: 'Needs you' });
    prompt.scrollIntoView = vi.fn();
    act(() => alerts.open({ kind: 'session', sessionId: 's2' }, 'question'));
    await waitFor(() => expect(prompt.scrollIntoView).toHaveBeenCalled());
  });

  it('scrolls to the question group that raised the alert', async () => {
    const working = session({
      id: 's1',
      agent: 'codex',
      state: 'working',
      pendingQuestions: [
        pendingQuestion(),
        pendingQuestion({ id: 'b', groupId: 'second', title: 'What next?' }),
      ],
    });
    const { alerts } = setup([working], { 'overview.get': () => overviewOf({ session: working }) });
    const source = { kind: 'session' as const, sessionId: 's1', questionGroupId: 'second' };
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'first-open'));
    const card = await screen.findByRole('group', { name: 'What next?' });
    card.scrollIntoView = vi.fn();
    act(() => alerts.open(source, 'second-open'));
    await waitFor(() => expect(alerts.mark).toHaveBeenCalledWith(['second-open'], true));
    expect(card.scrollIntoView).toHaveBeenCalled();
  });

  it('leaves a session alert unread when the overview fails to load', async () => {
    const pending = Promise.withResolvers<Overview>();
    const { alerts } = setup([session({ id: 's1' })], {
      'overview.get': () => pending.promise,
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open({ kind: 'session', sessionId: 's1' }, 'question'));
    await act(async () => pending.reject(new Error('Cannot load overview')));
    await screen.findByText('Cannot load overview');
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('tells the main process which session it shows', async () => {
    const { alerts } = setup([session({ id: 's1' }), session({ id: 's2', title: 'Fix login' })]);
    await screen.findByRole('heading', { name: 'Add retries' });
    await waitFor(() => expect(alerts.setShownSession).toHaveBeenLastCalledWith('s1'));
  });

  const reply = {
    id: 'reply',
    author: { login: 'sam', bot: false },
    body: 'Use a queue.',
    createdAt: 2,
    editedAt: null,
  };
  const source = {
    kind: 'git',
    sessionId: 's1',
    key: prItem(5).key,
    entry: { kind: 'comment', id: reply.id, threadId: null },
  } as const;
  const withReply = prItem(5, { pullRequest: pullRequestDetail({ comments: [reply] }) });

  it('reveals a clicked notification while reading a delivered saved copy', async () => {
    const file: Artifact = {
      ...pr,
      title: 'Plan.md',
      path: '/saved/Plan.md',
      savedCopy: true,
      kind: 'file',
      url: null,
      pr: null,
    };
    const owner = session({
      id: 's1',
      done: {
        delivered: [
          { item: 'Plan', delivered: 'Ready', links: [{ kind: 'artifact', artifactId: file.id }] },
        ],
        leftOut: [],
        summary: 'Complete',
        at: 1,
        clearedAt: null,
      },
    });
    const { alerts } = setup([owner], {
      'overview.get': () => overviewOf({ session: owner, artifacts: [file] }),
      'artifacts.readCopy': () => ({ content: '# Saved plan' }),
      'git.get': () => ({ items: [withReply], hosts: [], threads: [] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(
      within(await screen.findByRole('region', { name: 'Done' })).getByRole('link', {
        name: 'Plan.md',
      }),
    );
    await screen.findByRole('heading', { name: 'Saved plan' });
    expect(screen.getByRole('main', { name: 'File reader' })).toHaveAttribute(
      'data-section',
      'overview',
    );
    act(() => alerts.open(source, 'reading'));
    await waitFor(() => expect(screen.getByText(reply.body)).toBeVisible());
    expect(screen.queryByRole('main', { name: 'File reader' })).toBeNull();
    expect(alerts.mark).toHaveBeenCalledWith(['reading'], true);
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    expect(await screen.findByRole('region', { name: 'Done' })).toBeVisible();
  });

  it('opens a notification clicked before the session list arrives', async () => {
    const sessions = Promise.withResolvers<Session[]>();
    const { alerts } = setup([], {
      'sessions.list': () => sessions.promise,
      'git.get': () => ({ items: [withReply], hosts: [], threads: [] }),
    });
    act(() => alerts.open(source, 'early'));
    await act(async () => sessions.resolve([session({ id: 's1' })]));
    expect(await screen.findByText(reply.body)).toBeVisible();
    expect(alerts.mark).toHaveBeenCalledWith(['early'], true);
  });

  it('waits for a refreshed session list before rejecting a new session', async () => {
    const first = session({ id: 's1' });
    const refresh = Promise.withResolvers<Session[]>();
    let initial = true;
    const { alerts, client } = setup([first], {
      'sessions.list': () => (initial ? [first] : refresh.promise),
      'git.get': () => ({ items: [withReply], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    initial = false;
    const loading = client.invalidateQueries({ queryKey: keys.sessions });
    await waitFor(() => expect(client.isFetching({ queryKey: keys.sessions })).toBe(1));
    act(() => alerts.open({ ...source, sessionId: 's2' }, 'refresh'));
    await act(async () => {
      refresh.resolve([first, session({ id: 's2', title: 'New work' })]);
      await loading;
    });
    expect(await screen.findByText(reply.body)).toBeVisible();
    expect(alerts.mark).toHaveBeenCalledWith(['refresh'], true);
  });

  it('respects manual navigation while a notification waits for session data', async () => {
    const sessions = [session({ id: 's1' }), session({ id: 's2', title: 'Other work' })];
    const refresh = Promise.withResolvers<Session[]>();
    let initial = true;
    const { alerts, client } = setup(sessions, {
      'sessions.list': () => (initial ? sessions : refresh.promise),
      'git.get': () => ({ items: [withReply], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    initial = false;
    const loading = client.invalidateQueries({ queryKey: keys.sessions });
    act(() => alerts.open(source, 'pending'));
    await userEvent.click(screen.getByRole('button', { name: /Other work/ }));
    await act(async () => {
      refresh.resolve(sessions);
      await loading;
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByRole('heading', { name: 'Other work' })).toBeVisible();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('respects a later PR selection in the same session while the session list refreshes', async () => {
    const sessions = [session({ id: 's1' })];
    const refresh = Promise.withResolvers<Session[]>();
    let initial = true;
    const { alerts, client } = setup(sessions, {
      'sessions.list': () => (initial ? sessions : refresh.promise),
      'git.get': () => ({ items: [withReply, prItem(7)], hosts: [], threads: [] }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Git' }));
    const other = await screen.findByRole('button', { name: /#7.*Add widget export/ });
    initial = false;
    const loading = client.invalidateQueries({ queryKey: keys.sessions });
    act(() => alerts.open(source, 'pending'));
    await userEvent.click(other);
    await act(async () => {
      refresh.resolve(sessions);
      await loading;
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(other).toHaveAttribute('aria-current', 'true');
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('keeps the chosen Git tab when a notification is waiting for Git data', async () => {
    const git = { items: [withReply], hosts: [], threads: [] };
    const refresh = Promise.withResolvers<GitView>();
    let initial = true;
    const { alerts, client } = setup([session({ id: 's1' })], {
      'git.get': () => (initial ? git : refresh.promise),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Git' }));
    const commits = await screen.findByRole('tab', { name: 'Commits' });
    initial = false;
    const loading = client.invalidateQueries({ queryKey: keys.git('s1') });
    act(() => alerts.open(source, 'pending'));
    await userEvent.click(commits);
    await act(async () => {
      refresh.resolve(git);
      await loading;
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(commits).toHaveAttribute('aria-selected', 'true');
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('cancels the first Git jump while the next alert waits for sessions', async () => {
    const sessions = [session({ id: 's1' })];
    const refresh = Promise.withResolvers<Session[]>();
    const git = Promise.withResolvers<GitView>();
    let initial = true;
    const { alerts, client } = setup(sessions, {
      'sessions.list': () => (initial ? sessions : refresh.promise),
      'git.get': () => git.promise,
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'first'));
    await waitFor(() => expect(client.isFetching({ queryKey: keys.git('s1') })).toBe(1));
    initial = false;
    const loading = client.invalidateQueries({ queryKey: keys.sessions });
    await waitFor(() => expect(client.isFetching({ queryKey: keys.sessions })).toBe(1));
    act(() => alerts.open({ ...source, sessionId: 'gone' }, 'second'));
    await act(async () => git.resolve({ items: [withReply], hosts: [], threads: [] }));
    await waitFor(() => expect(client.isFetching({ queryKey: keys.git('s1') })).toBe(0));
    await act(async () => {
      refresh.resolve(sessions);
      await loading;
    });
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('waits for the launcher to close before opening a desktop alert', async () => {
    const { alerts } = setup([session({ id: 's1' })], {
      'git.get': () => ({ items: [withReply], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    await screen.findByRole('dialog');
    act(() => alerts.open(source, 'popup'));
    expect(screen.getByRole('tab', { name: 'Git' })).toHaveAttribute('aria-selected', 'false');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(alerts.mark).toHaveBeenCalledWith(['popup'], true));
  });

  it('keeps focus in the launcher if Git finishes loading behind it', async () => {
    const git = Promise.withResolvers<GitView>();
    const { alerts, client } = setup([session({ id: 's1' })], {
      'git.get': () => git.promise,
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'loading'));
    await waitFor(() => expect(client.isFetching({ queryKey: keys.git('s1') })).toBe(1));
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    const launcher = await screen.findByRole('dialog');
    await act(async () => git.resolve({ items: [withReply], hosts: [], threads: [] }));
    await screen.findByText(reply.body);
    expect(alerts.mark).not.toHaveBeenCalled();
    expect(launcher.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(alerts.mark).toHaveBeenCalledWith(['loading'], true));
  });

  it('keeps focus in the inbox while a previous alert loads', async () => {
    const git = Promise.withResolvers<GitView>();
    const { alerts, client } = setup([session({ id: 's1' })], {
      'git.get': () => git.promise,
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'loading'));
    await waitFor(() => expect(client.isFetching({ queryKey: keys.git('s1') })).toBe(1));
    const inbox = document.querySelector<HTMLElement>('[popover][aria-label="Notifications"]')!;
    inbox.style.display = 'block';
    const toggle = (newState: string) =>
      fireEvent(inbox, Object.assign(new Event('beforetoggle'), { newState }));
    toggle('open');
    const close = screen.getByRole('button', { name: 'Close notifications' });
    close.focus();
    await act(async () => git.resolve({ items: [withReply], hosts: [], threads: [] }));
    await screen.findByText(reply.body);
    expect(close).toHaveFocus();
    expect(alerts.mark).not.toHaveBeenCalled();
    toggle('closed');
    await waitFor(() => expect(alerts.mark).toHaveBeenCalledWith(['loading'], true));
  });

  it('cancels the first jump when the owner picks another inbox entry', async () => {
    const git = Promise.withResolvers<GitView>();
    const { alerts, client } = setup([session({ id: 's1' })], {
      'git.get': () => git.promise,
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'loading'));
    await waitFor(() => expect(client.isFetching({ queryKey: keys.git('s1') })).toBe(1));
    const inbox = document.querySelector<HTMLElement>('[popover][aria-label="Notifications"]')!;
    inbox.style.display = 'block';
    const toggle = (newState: string) =>
      fireEvent(inbox, Object.assign(new Event('beforetoggle'), { newState }));
    inbox.hidePopover = () => {
      toggle('closed');
    };
    toggle('open');
    act(() => {
      for (const listener of alerts.inbox)
        listener([
          {
            id: 'second',
            title: 'Second alert',
            body: 'Other session',
            at: Date.now(),
            read: false,
            source: { ...source, sessionId: 'gone' },
          },
        ]);
    });
    await act(async () => git.resolve({ items: [withReply], hosts: [], threads: [] }));
    await screen.findByText(reply.body);
    await userEvent.click(screen.getByText('Second alert'));
    expect(alerts.mark).not.toHaveBeenCalled();
    await screen.findByText(/This session is unavailable/);
  });

  it('does not replay a failed notification after leaving Settings', async () => {
    const { alerts } = setup([session({ id: 's1' })], {
      'git.get': () => ({ items: [prItem(5), prItem(7)], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'removed'));
    await screen.findByText('This entry is no longer available.');
    await userEvent.click(screen.getByRole('button', { name: /#7.*Add widget export/ }));
    press({ code: 'Comma', key: ',', ctrlKey: true });
    await userEvent.click(screen.getByRole('button', { name: 'Back to the session' }));
    expect(screen.queryByText('This entry is no longer available.')).not.toBeInTheDocument();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('cancels the previous target when the next session is unavailable', async () => {
    const git = Promise.withResolvers<GitView>();
    const { alerts } = setup([session({ id: 's1' })], { 'git.get': () => git.promise });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'pending'));
    act(() => alerts.open({ ...source, sessionId: 'gone' }, 'missing'));
    await screen.findByText(/This session is unavailable/);
    await act(async () => git.resolve({ items: [withReply], hosts: [], threads: [] }));
    await screen.findByRole('button', { name: /#5.*Add widget export/ });
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('keeps a removed comment unread while a stale Git view refreshes', async () => {
    const { alerts, client } = setup(
      [session({ id: 's1' }), session({ id: 's2', title: 'Review' })],
      { 'git.get': () => ({ items: [prItem(5)], hosts: [], threads: [] }) },
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    client.setQueryData(keys.git('s2'), { items: [withReply], hosts: [], threads: [] });
    await client.invalidateQueries({ queryKey: keys.git('s2') });
    act(() => alerts.open({ ...source, sessionId: 's2' }, 'removed'));
    expect(await screen.findByText('This entry is no longer available.')).toBeVisible();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('scrolls to and focuses the Conflicts panel before marking the alert read', async ({
    onTestFinished,
  }) => {
    const original = Element.prototype.scrollIntoView;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const item = prItem(5, { pullRequest: pullRequestDetail({ mergeable: 'conflicting' }) });
    const { alerts } = setup([session({ id: 's1' })], {
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    let focusedAtRead: Element | null = null;
    alerts.mark.mockImplementation(() => {
      focusedAtRead = document.activeElement;
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() =>
      alerts.open(
        { ...source, entry: { kind: 'conflict', id: 'conflict', threadId: null } },
        'conflict',
      ),
    );
    const panel = await screen.findByRole('tabpanel', { name: 'Conflicts' });
    expect(alerts.mark).toHaveBeenCalledWith(['conflict'], true);
    expect(focusedAtRead).toBe(panel);
    expect(scroll.mock.contexts).toContain(panel);
  });

  it('focuses the specific reply in a review thread', async () => {
    const item = prItem(5, {
      pullRequest: pullRequestDetail({
        threads: [
          {
            id: 'T',
            path: 'app.ts',
            line: 4,
            startLine: null,
            resolved: false,
            outdated: false,
            reviewId: null,
            comments: [{ ...reply, id: 'first', body: 'Original comment' }, reply],
          },
        ],
      }),
    });
    const { alerts } = setup([session({ id: 's1' })], {
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() =>
      alerts.open({ ...source, entry: { kind: 'thread', threadId: 'T', id: reply.id } }, 'reply'),
    );
    await screen.findByText(reply.body);
    expect(document.activeElement).toHaveTextContent(reply.body);
    expect(document.activeElement).not.toHaveTextContent('Original comment');
    expect(alerts.mark).toHaveBeenCalledWith(['reply'], true);
  });

  it.each([
    { kind: 'comment', id: 'missing', threadId: null },
    { kind: 'thread', id: 'missing', threadId: 'thread-1' },
  ] as const)(
    'leaves a notification unread if the requested entry is gone ($kind)',
    async (entry) => {
      const item = prItem(5, {
        pullRequest: pullRequestDetail({
          threads: [
            {
              id: 'thread-1',
              path: 'app.ts',
              line: 4,
              startLine: null,
              resolved: false,
              outdated: false,
              reviewId: null,
              comments: [
                {
                  id: 'other',
                  body: 'Original comment',
                  author: { login: 'sam', bot: false },
                  createdAt: 1,
                  editedAt: null,
                },
              ],
            },
          ],
        }),
      });
      const { alerts } = setup([session({ id: 's1' })], {
        'git.get': () => ({ items: [item], hosts: [], threads: [] }),
      });
      await screen.findByRole('heading', { name: 'Add retries' });
      act(() =>
        alerts.open(
          {
            kind: 'git',
            sessionId: 's1',
            key: item.key,
            entry,
          },
          'notice-1',
        ),
      );
      expect(await screen.findByText('This entry is no longer available.')).toHaveFocus();
      expect(alerts.mark).not.toHaveBeenCalled();
    },
  );

  it('leaves other Git items unselected when the requested item is gone', async () => {
    const { alerts } = setup([session({ id: 's1' })], {
      'git.get': () => ({ items: [prItem(7)], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'removed'));
    await screen.findByText('This pull request or issue is unavailable.');
    expect(screen.getByRole('button', { name: /#7.*Add widget export/ })).not.toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('does not reopen an unavailable alert when the PR returns', async () => {
    const { alerts, client } = setup([session({ id: 's1' })], {
      'git.get': () => ({ items: [prItem(7)], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'removed'));
    await screen.findByText('This pull request or issue is unavailable.');
    client.setQueryData(keys.git('s1'), { items: [withReply], hosts: [], threads: [] });
    const row = await screen.findByRole('button', { name: /#5.*Add widget export/ });
    expect(alerts.mark).not.toHaveBeenCalled();
    await userEvent.click(row);
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('keeps focus in the item list after leaving and returning to a missing entry', async () => {
    const { alerts } = setup([session({ id: 's1' })], {
      'git.get': () => ({ items: [prItem(5), prItem(7)], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'removed'));
    await screen.findByText('This entry is no longer available.');
    const row = screen.getByRole('button', { name: /#5.*Add widget export/ });
    row.focus();
    await userEvent.keyboard('{ArrowDown}{ArrowUp}');
    expect(row).toHaveFocus();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('does not steal focus again after reporting a missing notification source', async () => {
    const { alerts } = setup([session({ id: 's1' })], {
      'git.get': () => ({ items: [prItem(5)], hosts: [], threads: [] }),
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() => alerts.open(source, 'removed'));
    expect(await screen.findByText('This entry is no longer available.')).toHaveFocus();
    await userEvent.click(screen.getByRole('tab', { name: 'Summary' }));
    const conversation = screen.getByRole('tab', { name: 'Conversation' });
    await userEvent.click(conversation);
    expect(conversation).toHaveFocus();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('opens the entry of a clicked notification in the Git tab of its session', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const item = prItem(5, {
      pullRequest: pullRequestDetail({
        comments: [
          {
            id: 'IC_1',
            author: { login: 'erin', bot: false },
            body: 'Rename it.',
            createdAt: 10,
            editedAt: null,
          },
        ],
      }),
    });
    const { alerts } = setup([session({ id: 's1' }), session({ id: 's2', title: 'Fix login' })], {
      'git.get': ({ sessionId }) =>
        sessionId === 's2'
          ? { items: [item], hosts: [], threads: [] }
          : { items: [], hosts: [], threads: [] },
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() =>
      alerts.open(
        {
          kind: 'git',
          sessionId: 's2',
          key: item.key,
          entry: { kind: 'comment', id: 'IC_1', threadId: null },
        },
        'notice-1',
      ),
    );
    expect(await screen.findByRole('heading', { name: 'Fix login' })).toBeInTheDocument();
    const entry = await screen.findByRole('article', { name: 'erin commented' });
    await waitFor(() => expect(entry).toHaveFocus());
    expect(alerts.mark).toHaveBeenCalledWith(['notice-1'], true);
    expect(screen.getByRole('tab', { name: 'Conversation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.click(screen.getByRole('tab', { name: 'Summary' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Git' }));
    expect(await screen.findByRole('tab', { name: 'Summary' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
  it('opens the review of a clicked notification once, and leaves the notice to the daemon', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' };
    const { alerts } = setup(
      [session({ id: 's1' }), session({ id: 's2', title: 'Review Renew', review })],
      {
        'reviews.get': ({ sessionId }) =>
          reviewView({
            sessionId,
            host: { viewer: 'owner', reviews: [], comments: [], sentReviews: [sentReview()] },
          }),
      },
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    act(() =>
      alerts.open(
        {
          kind: 'review',
          sessionId: 's2',
          comments: [
            { id: 'a', entry: { kind: 'sent', id: 'PRR_1' } },
            { id: 'b', entry: { kind: 'others' } },
          ],
        },
        'notice-1',
      ),
    );
    expect(await screen.findByText('The loop has no limit.')).toBeVisible();
    expect(alerts.mark).not.toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Everyone else' }));
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    await user.click(screen.getByRole('tab', { name: 'Reviews' }));
    expect(await screen.findByRole('tab', { name: 'Everyone else' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
  it('opens the concern that a notification is about, also without a new comment', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' };
    const own = { author: { login: 'owner', bot: false } };
    const threads = ['T1', 'T2'].map((id) =>
      hostThread({
        id,
        comments: [hostComment({ ...own, id: `${id}-1`, body: `Concern ${id}.` })],
      }),
    );
    const { alerts } = setup([session({ id: 's2', title: 'Review Renew', review })], {
      'reviews.get': ({ sessionId }) =>
        reviewView({
          sessionId,
          ...concerns([threads[0]!, 'needs_you'], [threads[1]!, 'needs_you']),
        }),
      'reviews.newComments': () => [{ sessionId: 's2', ids: [], concerns: ['T1', 'T2'] }],
    });
    await screen.findByRole('heading', { name: 'Review Renew' });
    act(() =>
      alerts.open({ kind: 'review', sessionId: 's2', comments: [], concerns: ['T2'] }, 'notice-1'),
    );
    const list = await screen.findByRole('list', { name: 'Your concerns' });
    const open = within(list)
      .getAllByRole('article')
      .map((row) => row.querySelector('[aria-expanded]')!.getAttribute('aria-expanded'));
    expect(open).toEqual(['false', 'true']);
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['notice-1'], true]]));
  });
  it('opens the tab that a session notification names, and reads the notice', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' };
    const { alerts } = setup([session({ id: 's2', title: 'Review Renew', review })], {
      'reviews.get': ({ sessionId }) => reviewView({ sessionId }),
    });
    await screen.findByRole('heading', { name: 'Review Renew' });
    act(() => alerts.open({ kind: 'session', sessionId: 's2', tab: 'changes' }, 'notice-1'));
    expect(await screen.findByRole('tab', { name: 'Changes' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['notice-1'], true]]));
  });
  it('opens the thread of the comment that a review notice names', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' };
    const thread = hostThread({
      reviewId: 'PRR_old',
      comments: [
        hostComment({ id: 'q', author: { login: 'owner', bot: false }, body: 'Why?' }),
        hostComment({ id: 'a', body: 'It is the default.' }),
      ],
    });
    const { alerts } = setup([session({ id: 's2', title: 'Review Renew', review })], {
      'reviews.get': ({ sessionId }) =>
        reviewView({
          sessionId,
          newComments: ['a', 'IC_1'],
          ...concerns([thread, 'needs_you']),
          host: { viewer: 'owner', reviews: [], comments: [hostComment()], sentReviews: [] },
        }),
    });
    await screen.findByRole('heading', { name: 'Review Renew' });
    const comments = [{ id: 'a', entry: { kind: 'others' as const } }];
    act(() => alerts.open({ kind: 'review', sessionId: 's2', comments }, 'notice-1'));
    expect(await screen.findByText('It is the default.')).toBeVisible();
  });
  it.each([
    ['reads', ['other'], true],
    ['leaves unread', ['b'], false],
  ])('%s a review notice that opens while %j is new', async (_, ids, read) => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' };
    const { alerts, request } = setup([session({ id: 's2', title: 'Review Renew', review })], {
      'reviews.get': ({ sessionId }) => reviewView({ sessionId }),
      'reviews.newComments': () => [{ sessionId: 's2', ids }],
    });
    await screen.findByRole('heading', { name: 'Review Renew' });
    const others = { kind: 'others' as const };
    const comments = [
      { id: 'a', entry: others },
      { id: 'b', entry: others },
    ];
    act(() => alerts.open({ kind: 'review', sessionId: 's2', comments }, 'notice-1'));
    await waitFor(() => expect(callsOf(request, 'reviews.newComments')).toHaveLength(1));
    await act(async () => {});
    expect(alerts.mark.mock.calls).toEqual(read ? [[['notice-1'], true]] : []);
  });
});

/** Chooses the All chip of the Repositories panel, which opens on the pull requests. */
const showAllRepositories = async () =>
  userEvent.click(
    within(await screen.findByRole('region', { name: 'Repositories' })).getByRole('button', {
      name: 'All',
    }),
  );

describe('session repositories', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  it('opens on the pull requests when one exists', async () => {
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => ({ items: [prItem(7), issueItem(8)], hosts: [], threads: [] }),
    });
    const panel = within(await screen.findByRole('region', { name: 'Repositories' }));
    expect(await panel.findByRole('link', { name: /PR #7/ })).toBeVisible();
    expect(panel.getByRole('button', { name: 'Pull requests', pressed: true })).toBeVisible();
    expect(panel.queryByRole('link', { name: /Issue #8/ })).toBeNull();
  });

  it('shows all while no pull request exists', async () => {
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => ({ items: [issueItem(8)], hosts: [], threads: [] }),
    });
    const panel = within(await screen.findByRole('region', { name: 'Repositories' }));
    expect(await panel.findByRole('link', { name: /Issue #8/ })).toBeVisible();
    expect(panel.getByRole('button', { name: 'All', pressed: true })).toBeVisible();
    expect(panel.getByRole('button', { name: 'Pull requests', pressed: false })).toBeVisible();
  });

  it('keeps the chip that the owner clicks when no pull request exists', async () => {
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => ({ items: [issueItem(8)], hosts: [], threads: [] }),
    });
    const panel = within(await screen.findByRole('region', { name: 'Repositories' }));
    await panel.findByRole('link', { name: /Issue #8/ });
    await userEvent.click(panel.getByRole('button', { name: 'Pull requests' }));
    expect(panel.getByRole('button', { name: 'Pull requests', pressed: true })).toBeVisible();
    expect(panel.queryByRole('link', { name: /Issue #8/ })).toBeNull();
    expect(panel.getByText('Nothing here for this filter.')).toBeVisible();
  });

  it('keeps focus when the overview arrives after Git', async () => {
    const pending = Promise.withResolvers<Overview>();
    setup([session()], {
      'overview.get': () => pending.promise,
      'git.get': () => ({
        items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' }), issueItem(8)],
        hosts: [],
        threads: [],
      }),
    });
    const row = await screen.findByRole('link', { name: /PR #7/ });
    act(() => row.focus());
    await act(async () => pending.resolve(overviewOf()));
    await screen.findByRole('button', { name: '1 unresolved thread' });
    expect(row).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: '1 unresolved thread' })).toHaveFocus();
  });

  it('opens the file of a path-only issue from Repositories', async () => {
    const path = '/tmp/issue.pdf';
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          artifacts: [
            { ...pr, kind: 'issue', url: null, path, pr: null, title: 'Issue attachment' },
          ],
        }),
      'files.locate': () => [],
    });
    const external = vi.spyOn(window.sessionhub!, 'openPath');
    await userEvent.click(await screen.findByRole('link', { name: /Issue attachment/ }));
    await waitFor(() => expect(external).toHaveBeenCalledWith('s1', path));
  });

  it.each([[false], [true]])(
    'links a shared PR once and marks requested records (both %s)',
    async (both) => {
      const child = {
        ...pr,
        id: 32,
        sessionId: 'c',
        url: 'https://github.com/Acme/widgets-api/pull/7',
      };
      setup([session()], {
        'overview.get': () =>
          overviewOf({
            artifacts: [pr, child],
            artifactRequest: {
              id: both ? 22 : 21,
              sessionId: 's1',
              artifactIds: both ? [pr.id, 32] : [32],
              note: 'Check this',
              at: 10,
            },
          }),
        'git.get': () => ({
          items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' })],
          hosts: [],
          threads: [],
        }),
      });
      const user = userEvent.setup();
      const row = await screen.findByRole('link', { name: /PR #7/ });
      await screen.findByText('Check this');
      expect(screen.getAllByRole('link', { name: /PR #7/ })).toHaveLength(1);
      expect(screen.getByText('The agent asks you to look at this artifact')).toBeVisible();
      await user.click(row);
      await screen.findByRole('heading', { name: /#7/ });
      await user.click(screen.getByRole('tab', { name: 'Overview' }));
      expect(await screen.findByText('Opened')).toBeVisible();
      expect(localStorage.getItem('sessionhub.openedArtifacts.s1')).toBe(
        both ? '22,1,32' : '21,32',
      );
    },
  );

  it('keeps the focused local comment when Git later matches the plain issue', async () => {
    const pending = Promise.withResolvers<GitView>();
    const url = 'https://github.com/acme/widgets/issues/8';
    const issue: Artifact = { ...pr, kind: 'issue', url, pr: null };
    const comment = { ...issue, id: 9, url: url + '#issuecomment-1', title: 'Review comment' };
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [issue, comment] }),
      'git.get': () => pending.promise,
    });
    const row = await screen.findByRole('link', { name: /Review comment/ });
    act(() => row.focus());
    await act(async () =>
      pending.resolve({
        items: [issueItem(8, { url, title: 'Plain issue' })],
        hosts: [],
        threads: [],
      }),
    );
    await screen.findByRole('link', { name: /Plain issue/ });
    expect(document.activeElement).toHaveAttribute('href', comment.url);
  });

  it('keeps a focused Git link separate from older local comments during loading', async () => {
    const pending = Promise.withResolvers<Overview>();
    const url = 'https://github.com/acme/widgets/issues/8';
    const issue: Artifact = { ...pr, kind: 'issue', url, pr: null };
    setup([session()], {
      'overview.get': () => pending.promise,
      'git.get': () => ({ items: [issueItem(8, { url })], hosts: [], threads: [] }),
    });
    const row = await screen.findByRole('link', { name: /Issue #8/ });
    act(() => row.focus());
    await act(async () =>
      pending.resolve(
        overviewOf({ artifacts: [issue, { ...issue, id: 9, url: url + '#issuecomment-1' }] }),
      ),
    );
    await waitFor(() => expect(screen.getAllByRole('link', { name: /Issue #8/ })).toHaveLength(2));
    expect(document.activeElement).toHaveAttribute('href', url);
  });

  it('keeps focus when Overview supplies the local comment URL after Git', async () => {
    const pending = Promise.withResolvers<Overview>();
    const url = 'https://github.com/acme/widgets/issues/8#issuecomment-22';
    setup([session()], {
      'overview.get': () => pending.promise,
      'git.get': () => ({
        items: [issueItem(8, { url: 'https://github.com/acme/widgets/issues/8#issuecomment-99' })],
        hosts: [],
        threads: [],
      }),
    });
    const row = await screen.findByRole('link', { name: /Issue #8/ });
    act(() => row.focus());
    await act(async () =>
      pending.resolve(overviewOf({ artifacts: [{ ...pr, kind: 'issue', url, pr: null }] })),
    );
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Issue #8/ })).toHaveAttribute('href', url),
    );
    expect(screen.getByRole('link', { name: /Issue #8/ })).toHaveFocus();
  });

  it('opens the requested comment without marking another link on the same issue', async () => {
    const issue: Artifact = {
      ...pr,
      kind: 'issue',
      url: 'https://github.com/acme/widgets/issues/8#issuecomment-1',
      title: 'Review first',
      pr: null,
    };
    const other = {
      ...issue,
      id: 9,
      title: 'Review second',
      url: 'https://github.com/acme/widgets/issues/8#issuecomment-2',
    };
    setup([session()], {
      'git.get': () => ({
        items: [issueItem(8, { url: 'https://github.com/acme/widgets/issues/8#issuecomment-99' })],
        hosts: [],
        threads: [],
      }),
      'overview.get': () =>
        overviewOf({
          artifacts: [other, issue],
          artifactRequest: { id: 99, artifactIds: [issue.id], sessionId: 's1', note: null, at: 1 },
        }),
    });
    const external = vi.spyOn(window.sessionhub!, 'openUrl');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: /Review second/ }));
    expect(screen.getAllByRole('link', { name: /Issue #8/ })).toHaveLength(2);
    expect(screen.queryByText('Opened')).toBeNull();
    await user.click(screen.getByRole('link', { name: /Review first/ }));
    expect(external).toHaveBeenLastCalledWith(issue.url);
    expect(screen.getByText('Opened')).toBeVisible();
  });

  it.each(['/files', '#issuecomment-1'])(
    'keeps the in-app PR alongside a %s link',
    async (suffix) => {
      const url = prUrl + suffix;
      setup([session()], {
        'overview.get': () => overviewOf({ artifacts: [{ ...pr, url, title: 'Review target' }] }),
        'git.get': () => ({
          items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' })],
          hosts: [],
          threads: [],
        }),
      });
      const external = vi.spyOn(window.sessionhub!, 'openUrl');
      const deep = await screen.findByRole('link', { name: /Review target/ });
      const canonical = screen.getByRole('link', { name: /Add widget export/ });
      expect(canonical).toHaveAttribute('href', prUrl);
      await userEvent.click(deep);
      expect(external).toHaveBeenCalledWith(url);
      await userEvent.click(canonical);
      expect(await screen.findByRole('heading', { name: /#7/ })).toBeVisible();
    },
  );

  it.each([true, false])(
    'uses cached PR state from a later matching artifact (tracked %s)',
    async (tracked) => {
      const unread = prItem(7, { url: prUrl, repo: 'acme/widgets-api', pullRequest: null });
      setup([session()], {
        'overview.get': () => overviewOf({ artifacts: [{ ...pr, id: 9, pr: null }, pr] }),
        'git.get': () => ({ items: tracked ? [unread] : [], hosts: [], threads: [] }),
      });
      await screen.findByRole('button', { name: '1 unresolved thread' });
      expect(screen.getByRole('link', { name: /PR #7.*Open/ })).toBeVisible();
      expect(screen.getByRole('button', { name: /^widgets-api/ })).toHaveAttribute(
        'title',
        expect.stringContaining('Base branch main'),
      );
    },
  );

  it('opens the original files tab of a tracked PR', async () => {
    const url = prUrl + '/files';
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [{ ...pr, url }] }),
      'git.get': () => ({ items: [prItem(7, { url })], hosts: [], threads: [] }),
    });
    const external = vi.spyOn(window.sessionhub!, 'openUrl');
    await userEvent.click(await screen.findByRole('link', { name: /PR #7/ }));
    expect(external).toHaveBeenCalledWith(url);
  });

  it('opens a closed repository for a request, and closes it again after the request', async () => {
    const { client } = setup([session()], {
      'overview.get': () => overviewOf(),
      'git.get': () => ({
        items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' })],
        hosts: [],
        threads: [],
      }),
    });
    const heading = await screen.findByRole('button', { name: /^widgets-api/ });
    await userEvent.click(heading);
    expect(screen.queryByRole('link', { name: /PR #7/ })).toBeNull();
    act(() =>
      client.setQueryData(
        ['overview', 's1'],
        overviewOf({
          artifactRequest: {
            id: 99,
            artifactIds: [pr.id],
            sessionId: 's1',
            note: 'Review PR',
            at: 10,
          },
        }),
      ),
    );
    expect(await screen.findByRole('link', { name: /PR #7/ })).toBeVisible();
    act(() => client.setQueryData(['overview', 's1'], overviewOf()));
    await waitFor(() => expect(screen.queryByText('Review PR')).toBeNull());
    expect(heading).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the focus on a pull request that merges', async () => {
    const git = { items: [prItem(7), prItem(8)], hosts: [], threads: [] };
    const { client } = setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => git,
    });
    const row = await screen.findByRole('link', { name: /PR #7/ });
    act(() => row.focus());
    act(() =>
      client.setQueryData(keys.git('s1'), {
        ...git,
        items: [prItem(7, { pullRequest: pullRequestDetail({ state: 'merged' }) }), prItem(8)],
      }),
    );
    await screen.findByRole('button', { name: '1 merged' });
    expect(await screen.findByRole('link', { name: /PR #7.*Merged/ })).toHaveFocus();
  });

  it('keeps the focus on the line of a repository that a request opens', async () => {
    const { client } = setup([session()], {
      'overview.get': () => overviewOf(),
      'git.get': () => ({
        items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' })],
        hosts: [],
        threads: [],
      }),
    });
    const heading = await screen.findByRole('button', { name: /^widgets-api/ });
    await userEvent.click(heading);
    act(() =>
      client.setQueryData(
        ['overview', 's1'],
        overviewOf({
          artifactRequest: {
            id: 99,
            artifactIds: [pr.id],
            sessionId: 's1',
            note: 'Review PR',
            at: 10,
          },
        }),
      ),
    );
    const link = await screen.findByRole('link', { name: /PR #7/ });
    expect(heading).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(link).toHaveFocus();
  });

  it('keeps focus on unresolved threads when a request reveals issues', async () => {
    const issue: Artifact = {
      ...pr,
      id: 8,
      kind: 'issue',
      url: 'https://github.com/acme/widgets/issues/8',
      pr: null,
    };
    const artifacts = [pr, issue];
    const { client } = setup([session()], {
      'overview.get': () => overviewOf({ artifacts }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Pull requests' }));
    const button = await screen.findByRole('button', { name: '1 unresolved thread' });
    act(() => button.focus());
    act(() =>
      client.setQueryData(
        ['overview', 's1'],
        overviewOf({
          artifacts,
          artifactRequest: {
            id: 99,
            artifactIds: [issue.id],
            sessionId: 's1',
            note: 'Review issue',
            at: 10,
          },
        }),
      ),
    );
    await screen.findByRole('link', { name: /Issue #8/ });
    expect(screen.getByRole('button', { name: '1 unresolved thread' })).toHaveFocus();
  });

  it.each([true, false])(
    'reveals a requested PR registered as an issue (Git first %s)',
    async (gitFirst) => {
      const git = Promise.withResolvers<GitView>();
      const data = {
        items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' }), issueItem(8)],
        hosts: [],
        threads: [],
      };
      if (gitFirst) git.resolve(data);
      const artifacts: Artifact[] = [{ ...pr, kind: 'issue', pr: null }];
      const { client } = setup([session()], {
        'overview.get': () => overviewOf({ artifacts }),
        'git.get': () => git.promise,
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Issues' }));
      act(() =>
        client.setQueryData(
          ['overview', 's1'],
          overviewOf({
            artifacts,
            artifactRequest: {
              id: 99,
              artifactIds: [pr.id],
              sessionId: 's1',
              note: 'Review PR',
              at: 10,
            },
          }),
        ),
      );
      await screen.findByText('Review PR');
      if (!gitFirst) await act(async () => git.resolve(data));
      expect(await screen.findByRole('link', { name: /PR #7/ })).toBeVisible();
    },
  );

  it('keeps keyboard focus when a PR request resets the Issues filter', async () => {
    const { client } = setup([session()], {
      'overview.get': () => overviewOf(),
      'git.get': () => ({ items: [issueItem(8)], hosts: [], threads: [] }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Issues' }));
    const row = await screen.findByRole('link', { name: /Issue #8/ });
    act(() => row.focus());
    act(() =>
      client.setQueryData(
        ['overview', 's1'],
        overviewOf({
          artifactRequest: {
            id: 99,
            artifactIds: [pr.id],
            sessionId: 's1',
            note: 'Review PR',
            at: 10,
          },
        }),
      ),
    );
    await screen.findByRole('link', { name: /PR #7/ });
    expect(screen.getByRole('link', { name: /Issue #8/ })).toHaveFocus();
  });

  it('keeps focus when a child takes ownership of a tracked PR', async () => {
    const child = { ownerSessionId: 'c', sessionIds: ['c'] };
    const git = { items: [prItem(7), prItem(8, child)], hosts: [], threads: [] };
    const { client } = setup([session(), session({ id: 'c', parentId: 's1', title: 'Child' })], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => git,
    });
    await showAllRepositories();
    const row = await screen.findByRole('link', { name: /PR #7/ });
    act(() => row.focus());
    act(() =>
      client.setQueryData(keys.git('s1'), { ...git, items: [prItem(7, child), prItem(8, child)] }),
    );
    expect(await screen.findAllByText('Child')).not.toHaveLength(0);
    expect(screen.getByRole('link', { name: /PR #7/ })).toHaveFocus();
  });

  it('returns from Changes to the thread button when a PR moves into a child group', async () => {
    const child = { ownerSessionId: 'c', sessionIds: ['c'] };
    const item = prItem(7, { url: prUrl, repo: 'acme/widgets-api' });
    const other = prItem(8, { ...child, repo: item.repo });
    let git = { items: [item, other], hosts: [], threads: [] };
    const { client } = setup([session(), session({ id: 'c', parentId: 's1' })], {
      'overview.get': () => overviewOf(),
      'git.get': () => git,
      'changes.get': () => changesView(),
    });
    const button = () => screen.getByRole('button', { name: '1 unresolved thread' });
    await userEvent.click(await screen.findByRole('button', { name: '1 unresolved thread' }));
    await screen.findByRole('tab', { name: 'Changes', selected: true });
    git = { ...git, items: [{ ...item, ...child }, other] };
    act(() => client.setQueryData(keys.git('s1'), git));
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() => expect(button()).toHaveFocus());
  });

  it('returns from another session to the button of that session', async () => {
    const child = session({ id: 'c', parentId: 's1', title: 'Child' });
    setup([session(), child], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => ({
        items: [prItem(7, { ownerSessionId: 'c', sessionIds: ['c'] })],
        hosts: [],
        threads: [],
      }),
    });
    const button = () => screen.findByRole('button', { name: 'Open session Child' });
    await userEvent.click(await button());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Open session Child' })).toBeNull(),
    );
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(async () => expect(await button()).toHaveFocus());
  });

  it('returns to a PR that merged while Git was open', async ({ onTestFinished }) => {
    const original = Element.prototype.scrollIntoView;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    let git = { items: [prItem(7), prItem(8)], hosts: [], threads: [] };
    const { client } = setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => git,
    });
    await userEvent.click(await screen.findByRole('link', { name: /PR #7/ }));
    await screen.findByRole('heading', { name: /#7/ });
    const merged = pullRequestDetail({ state: 'merged' });
    git = { ...git, items: [prItem(7, { pullRequest: merged }), prItem(8)] };
    act(() => client.setQueryData(keys.git('s1'), git));
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() => expect(screen.getByRole('link', { name: /PR #7/ })).toHaveFocus());
    expect(scroll.mock.contexts).toContain(document.activeElement);
  });

  it('restores focus to a repository link after its title and status load', async () => {
    let item = prItem(7, { title: '', pullRequest: null });
    const { client } = setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await userEvent.click(await screen.findByRole('link', { name: /PR #7/ }));
    await screen.findByRole('heading', { name: /#7/ });
    item = prItem(7);
    act(() => client.setQueryData(keys.git('s1'), { items: [item], hosts: [], threads: [] }));
    await screen.findByRole('heading', { name: /Add widget export/ });
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Add widget export/ })).toHaveFocus(),
    );
  });

  it('moves PRs and issues before Git loads and splits a mixed request between panels', async () => {
    const user = userEvent.setup();
    const issue: Artifact = {
      ...pr,
      id: 2,
      kind: 'issue',
      url: 'https://github.com/acme/docs/issues/3',
      title: 'Review docs',
      pr: null,
    };
    const note: Artifact = {
      ...pr,
      id: 3,
      kind: 'other',
      url: 'https://example.com',
      title: 'Preview',
      pr: null,
    };
    const file: Artifact = {
      ...note,
      id: 4,
      kind: 'file',
      url: null,
      path: '/work/readme',
      title: 'Notes',
    };
    const git = Promise.withResolvers<GitView>();
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          artifacts: [pr, issue, note, file],
          artifactRequest: {
            id: 123,
            artifactIds: [1, 2, 3],
            sessionId: 's1',
            note: 'Check all three',
            at: 10,
          },
        }),
      'git.get': () => git.promise,
    });
    const repo = await screen.findByRole('region', { name: 'Repositories' });
    expect(within(repo).getByRole('link', { name: /PR #7/ })).toHaveAttribute('href', prUrl);
    expect(within(repo).getByRole('link', { name: /Issue #3/ })).toHaveAttribute('href', issue.url);
    expect(within(repo).getByRole('button', { name: '1 unresolved thread' })).toBeVisible();
    expect(screen.getByRole('tab', { name: /Artifacts 2/ })).toContainElement(
      screen.getByRole('img', { name: 'The agent asks you to look' }),
    );
    await user.click(within(repo).getByRole('button', { name: 'Issues' }));
    await user.click(within(repo).getByRole('button', { name: '1 in Artifacts' }));
    const ordinary = within(screen.getByRole('region', { name: 'Artifacts' }));
    expect(ordinary.getByRole('link', { name: 'Preview' })).toBeVisible();
    expect(ordinary.queryByRole('button', { name: 'Pull requests' })).toBeNull();
    expect(ordinary.queryByRole('button', { name: 'Issues' })).toBeNull();
    expect(ordinary.getAllByRole('link')).toHaveLength(2);
    await user.click(ordinary.getByRole('button', { name: '2 in Repositories' }));
    await act(async () =>
      git.resolve({
        items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' })],
        threads: [],
        hosts: [],
      }),
    );
    await waitFor(() => expect(screen.getByText('Add widget export')).toBeVisible());
    expect(screen.getAllByRole('link', { name: /PR #7/ })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Issues' }));
    expect(screen.getByRole('link', { name: /Issue #3/ })).toBeVisible();
    expect(screen.queryByRole('link', { name: /PR #7/ })).toBeNull();
  });

  it('keeps the repository filter across Overview and Terminal and opens Git with review badges', async () => {
    const user = userEvent.setup();
    const item = prItem(7, { waiting: [waitingComment('a'), waitingComment('b')] });
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [{ ...pr, url: item.url, pr: null }] }),
      'git.get': () => ({
        items: [issueItem(4, { repo: 'acme/docs' }), item],
        hosts: [],
        threads: [],
      }),
    });
    const docs = () => screen.queryByRole('button', { name: /^docs/ });
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await screen.findByRole('tab', { name: 'Repositories' }));
    expect(screen.queryByRole('tab', { name: /Artifacts/ })).toBeNull();
    // The panel opens on the pull requests, so All is the choice that a lost filter would undo.
    expect(docs()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(docs()).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(docs()).toBeVisible();
    await user.click(screen.getByRole('link', { name: /PR #7/ }));
    expect(await screen.findByRole('heading', { name: /#7/ })).toBeVisible();
    expect(screen.getByLabelText('2 things wait for you')).toBeVisible();
    expect(
      within(screen.getByRole('navigation', { name: 'Pull requests and issues' })).getByLabelText(
        '2 wait for you',
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('button', { name: 'All', pressed: true })).toBeVisible();
    expect(docs()).toBeVisible();
  });

  it('shows the items of every session in one list and keeps unknown sources reachable', async () => {
    const user = userEvent.setup();
    setup([session(), session({ id: 'c', parentId: 's1', title: 'Child' })], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => ({
        items: [
          prItem(1),
          prItem(2),
          issueItem(3, { ownerSessionId: 'c', sessionIds: ['c'] }),
          issueItem(4, { ownerSessionId: 'gone', sessionIds: ['gone'] }),
        ],
        hosts: [],
        threads: [],
      }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Repositories' }));
    await showAllRepositories();
    act(() => screen.getByRole('button', { name: /^widgets/ }).focus());
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('link', { name: /Issue #4/ })).toHaveFocus();
    expect(screen.getByText('No linked session')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open session Child' })).toBeVisible();
    await user.click(screen.getByRole('link', { name: /Issue #4/ }));
    expect(await screen.findByRole('heading', { name: /#4/ })).toBeVisible();
  });

  it('keeps requested Git artifacts in the review list', async () => {
    const item = issueItem(7);
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          artifacts: [{ ...pr, kind: 'issue', url: item.url, pr: null }],
          artifactRequest: {
            id: 3,
            sessionId: 's1',
            artifactIds: [pr.id],
            note: 'Read this issue',
            at: 10,
          },
        }),
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await screen.findByRole('tab', { name: 'Repositories' });
    expect(await screen.findByText(/Read this issue/)).toBeVisible();
    expect(screen.queryByRole('tab', { name: /Artifacts/ })).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: /Issue #7/ }));
    expect(await screen.findByRole('heading', { name: /#7/ })).toBeVisible();
  });

  it('keeps a focused parent item visible when the first child item arrives', async () => {
    const items = [prItem(1), prItem(2)];
    const { client } = setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => ({ items, hosts: [], threads: [] }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Repositories' }));
    await showAllRepositories();
    const row = screen.getByRole('link', { name: /PR #2/ });
    act(() => row.focus());
    act(() =>
      client.setQueryData(keys.git('s1'), {
        items: [...items, issueItem(3, { ownerSessionId: 'child', sessionIds: ['child'] })],
        hosts: [],
        threads: [],
      }),
    );
    await screen.findByRole('link', { name: /Issue #3/ });
    expect(row).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('link', { name: /PR #1/ })).toHaveFocus();
  });

  it('shows only the Git state when a draft becomes ready before Overview refreshes', async () => {
    const item = prItem(7);
    setup([session()], {
      'overview.get': () =>
        overviewOf({ artifacts: [{ ...pr, url: item.url, pr: { ...pr.pr!, state: 'draft' } }] }),
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await screen.findByRole('link', { name: /PR #7.*Open/ });
    expect(screen.getByRole('button', { name: '1 unresolved thread' })).toBeVisible();
    expect(screen.queryByText('Draft')).toBeNull();
  });

  it('retains the review required badge even without unresolved threads', async () => {
    const item = prItem(7);
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          artifacts: [
            {
              ...pr,
              url: item.url,
              pr: { ...pr.pr!, unresolvedThreads: 0, reviewDecision: 'review_required' },
            },
          ],
        }),
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await screen.findByRole('tab', { name: 'Repositories' });
    await userEvent.click(screen.getByRole('tab', { name: /Repositories/ }));
    expect(screen.getByText('Review required')).toBeVisible();
  });

  it('keeps a tracked PR with failed checks available in Repositories', async () => {
    const item = prItem(7);
    const status = {
      ...pr.pr!,
      unresolvedThreads: 0,
      checks: { ...pr.pr!.checks, failed: 1, total: 1, failing: ['Desktop'] },
    };
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [{ ...pr, url: item.url, pr: status }] }),
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await screen.findByRole('tab', { name: 'Repositories' });
    await userEvent.click(screen.getByRole('tab', { name: /Repositories/ }));
    expect(screen.getByText('Desktop failed')).toBeVisible();
  });
});

describe('shared session panel', () => {
  beforeEach(() => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    setup([session({ id: 's1' })], {
      'overview.get': () => overviewOf(),
      'worktrees.list': () => [],
      'changes.get': () => changesView({ workspaces: [] }),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
    });
  });

  it('keeps the same Activity list, width and selection between Terminal and Overview', async () => {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Activity/ }));
    const list = screen.getByRole('region', { name: 'Activity' });
    list.scrollTop = 90;
    const divider = screen.getByRole('separator', { name: 'Agent terminal width' });
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('region', { name: 'Activity' })).toBe(list);
    expect(list.scrollTop).toBe(90);
    expect(divider).toBeVisible();
    await user.click(screen.getByRole('tab', { name: /Worktrees/ }));
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(screen.getByRole('tab', { name: /Worktrees/, selected: true })).toBeVisible();
  });

  it('restores a minimized panel after visiting Changes and Git', async () => {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Activity/ }));
    const toggle = screen.getByRole('button', { name: 'Minimize session panel' });
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Show session panel' })).toBe(toggle);
    for (const name of ['Changes', 'Git']) {
      await user.click(screen.getByRole('tab', { name }));
      expect(screen.getByRole('button', { name: 'Minimize session panel' })).toBeVisible();
      expect(await screen.findByRole('tab', { name: 'Navigation', selected: true })).toBeVisible();
    }
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.queryByRole('tab', { name: /Activity/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show session panel' }));
    expect(screen.getByRole('tab', { name: /Activity/, selected: true })).toBeVisible();
  });
});

describe('App requests of the agent', () => {
  it.each(['Terminal', 'Overview'])(
    'reads a shared file from %s and returns focus',
    async (tab) => {
      localStorage.setItem('sessionhub.lastSession', 's1');
      const file: Artifact = {
        ...pr,
        kind: 'file',
        title: 'Design',
        path: '/work/widgets-api/design.md',
        url: null,
        pr: null,
      };
      setup([session({ id: 's1' })], {
        'overview.get': () => overviewOf({ artifacts: [file] }),
        'files.locate': () => [{ root: '/work/widgets-api', path: 'design.md' }],
        'files.read': () => ({
          content:
            '# Shared design\n## Layout\n<details><summary>More</summary><h2>Notes</h2></details>',
        }),
      });
      const external = vi.spyOn(window.sessionhub!, 'openPath');
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: tab }));
      await user.click(await screen.findByRole('link', { name: 'Design' }));
      expect(external).not.toHaveBeenCalled();
      expect(await screen.findByRole('heading', { name: 'Shared design' })).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Notes' }));
      expect(screen.getByRole('heading', { name: 'Notes' }).closest('details')).toHaveAttribute(
        'open',
      );
      expect(screen.getByRole('heading', { name: 'Notes' })).toHaveFocus();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.getByRole('link', { name: 'Design' })).toHaveFocus());
    },
  );

  it.each([
    ['binary', 'a\0b', /UTF-8/],
    ['oversized', 'x'.repeat(512001), /too large/],
  ] as const)('offers the editor for a %s file', async (_, content, message) => {
    const editor = vi.fn(() => null);
    const file: Artifact = {
      ...pr,
      kind: 'file',
      title: 'Report',
      path: '/work/widgets-api/report.txt',
      url: null,
      pr: null,
    };
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [file] }),
      'files.locate': () => [{ root: '/work/widgets-api', path: 'report.txt' }],
      'files.read': () => ({ content }),
      'files.openInEditor': editor,
    });
    await userEvent.click(await screen.findByRole('link', { name: 'Report' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    await userEvent.click(await screen.findByRole('button', { name: 'Open in editor' }));
    expect(editor).toHaveBeenCalledOnce();
  });

  it('reads a text file here through a link with the name of a picture', async () => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    const file: Artifact = {
      ...pr,
      kind: 'file',
      title: 'Latest',
      path: '/work/widgets-api/latest.png',
      url: null,
      pr: null,
    };
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [file] }),
      'files.locate': () => [{ root: '/work/widgets-api', path: 'notes.txt' }],
      'files.read': () => ({ content: 'The notes' }),
    });
    const viewer = vi.spyOn(window.sessionhub!, 'openPath');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Artifacts/ }));
    const link = await screen.findByRole('link', { name: 'Latest' });
    await user.keyboard('{Control>}');
    await user.click(link);
    await user.keyboard('{/Control}');
    await user.click(await screen.findByRole('menuitem', { name: 'Read here' }));
    expect(await screen.findByText('The notes')).toBeVisible();
    expect(viewer).not.toHaveBeenCalled();
  });

  it('never hands a picture that the daemon does not find to the desktop on Ctrl and a click', async () => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    const file: Artifact = {
      ...pr,
      kind: 'file',
      title: 'Chart',
      path: '//other-server/share/chart.png',
      url: null,
      pr: null,
    };
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [file] }),
      'files.locate': () => [null],
    });
    const viewer = vi.spyOn(window.sessionhub!, 'openPath');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Artifacts/ }));
    const link = await screen.findByRole('link', { name: 'Chart' });
    await user.keyboard('{Control>}');
    await user.click(link);
    await user.keyboard('{/Control}');
    expect(await screen.findByRole('alert')).toHaveTextContent('File unavailable');
    expect(viewer).not.toHaveBeenCalled();
  });

  describe('with a changed Markdown file', () => {
    beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));
    const file: Artifact = {
      ...pr,
      kind: 'file',
      title: 'Notes',
      path: '/work/widgets-api/docs/notes.md',
      url: null,
      pr: null,
    };
    const open = () =>
      setup([session()], {
        'overview.get': () => overviewOf({ artifacts: [file] }),
        'files.locate': () => [{ root: '/work/widgets-api', path: 'docs/notes.md' }],
        'files.read': () => ({ content: '# Rendered notes' }),
        'changes.get': () =>
          changesView({
            workspaces: [workspace({ changes: [change([changeFile({ path: 'docs/notes.md' })])] })],
          }),
      });

    it('goes from the reader to its changes, and back to the rendered file', async () => {
      open();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: /Artifacts/ }));
      await user.click(await screen.findByRole('link', { name: 'Notes' }));
      expect(await screen.findByRole('heading', { name: 'Rendered notes' })).toBeVisible();
      await user.click(await screen.findByRole('button', { name: 'See in Changes' }));
      expect(screen.queryByRole('main', { name: 'File reader' })).toBeNull();
      expect(await screen.findByRole('tab', { name: /Changes/, selected: true })).toBeVisible();
      await user.click(await screen.findByRole('button', { name: 'Read rendered' }));
      expect(await screen.findByRole('heading', { name: 'Rendered notes' })).toBeVisible();
    });

    it('asks where to open it on Ctrl and a click', async () => {
      open();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: /Artifacts/ }));
      const link = await screen.findByRole('link', { name: 'Notes' });
      await user.keyboard('{Control>}');
      await user.click(link);
      await user.keyboard('{/Control}');
      await user.click(await screen.findByRole('menuitem', { name: 'See in Changes' }));
      expect(await screen.findByRole('tab', { name: /Changes/, selected: true })).toBeVisible();
    });
  });

  it('keeps the session accessible when Markdown nesting exceeds the parser limit', async () => {
    const file: Artifact = {
      ...pr,
      kind: 'file',
      path: '/work/widgets-api/deep.md',
      title: 'Deep notes',
      pr: null,
      url: null,
    };
    const content = '<div>'.repeat(5000) + 'Notes' + '</div>'.repeat(5000);
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [file] }),
      'files.locate': () => [{ root: '/work/widgets-api', path: 'deep.md' }],
      'files.read': () => ({ content }),
    });
    const user = userEvent.setup();
    const link = await screen.findByRole('link', { name: 'Deep notes' });
    await user.click(link);
    await screen.findByText(/Notes/, { selector: 'pre' });
    await user.click(screen.getByRole('button', { name: /Close file/ }));
    await waitFor(() => expect(link).toHaveFocus());
  });

  it('reads an unchanged artifact from a child worktree', async () => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    const file: Artifact = {
      ...pr,
      sessionId: 'child',
      kind: 'file',
      title: 'Read me',
      path: '/work/child/README',
      url: null,
      pr: null,
    };
    setup([session({ id: 's1' })], {
      'overview.get': () => overviewOf({ artifacts: [file] }),
      'files.locate': () => [{ root: '/work/child', path: 'README' }],
      'files.read': ({ root, path }) => ({ content: root + '/' + path + ' contents �' }),
    });
    const external = vi.spyOn(window.sessionhub!, 'openPath');
    await userEvent.click(await screen.findByRole('link', { name: 'Read me' }));
    expect(await screen.findByText('/work/child/README contents �')).toBeVisible();
    expect(external).not.toHaveBeenCalled();
  });

  it.each(['/work/widgets-api/reports/gone.md', '//other-server/share/design.md'])(
    'never offers to open %s when the daemon does not find it',
    async (path) => {
      localStorage.setItem('sessionhub.lastSession', 's1');
      const file: Artifact = { ...pr, kind: 'file', title: 'Design', path, url: null, pr: null };
      const locate = vi.fn(() => [null]);
      setup([session({ id: 's1' })], {
        'files.locate': locate,
        'overview.get': () => overviewOf({ artifacts: [file] }),
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: 'Overview' }));
      await user.click(await screen.findByRole('link', { name: 'Design' }));
      expect(await screen.findByText(/unavailable/i)).toBeVisible();
      // The text and the buttons of the reader each look for the file.
      await waitFor(() => expect(locate).toHaveBeenCalledTimes(2));
      await act(async () => {});
      const reader = within(screen.getByRole('main', { name: 'File reader' }));
      expect(reader.getAllByRole('button').map((button) => button.textContent)).toEqual([
        expect.stringContaining('Close file'),
      ]);
    },
  );

  it('returns focus to the selected filter when dismissing a review with no matches', async () => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          artifactRequest: { id: 4, sessionId: 's1', artifactIds: [pr.id], note: null, at: 1 },
        }),
      'artifacts.dismissRequest': () => true,
    });
    const issues = await screen.findByRole('button', { name: 'Issues' });
    await userEvent.click(issues);
    await userEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    expect(issues).toHaveFocus();
  });

  it('keeps the repository filter when revisiting a pending review request', async () => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          artifactRequest: {
            id: 4,
            sessionId: 's1',
            artifactIds: [pr.id],
            note: 'Please review',
            at: 10,
          },
        }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Pull requests' }));
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await user.click(screen.getByRole('tab', { name: /Repositories/ }));
    expect(screen.getByRole('button', { name: 'Pull requests', pressed: true })).toBeVisible();
    expect(screen.getByText('Please review')).toBeVisible();
  });

  it('opens requested repositories in Overview once, also after a switch to another tab', async () => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    const artifactRequest = { id: 1, sessionId: 's1', artifactIds: [pr.id], note: 'Look.', at: 1 };
    setup([session({ id: 's1' })], { 'overview.get': () => overviewOf({ artifactRequest }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    const side = () => within(screen.getByRole('tablist', { name: 'Side column' }));
    await waitFor(() =>
      expect(side().getByRole('tab', { name: /Repositories/, selected: true })).toBeInTheDocument(),
    );
    await user.click(side().getByRole('tab', { name: /Activity/ }));
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(side().getByRole('tab', { name: /Activity/, selected: true })).toBeInTheDocument();
  });
});

function stubScrollIntoView() {
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = vi.fn();
  onTestFinished(() => {
    Element.prototype.scrollIntoView = original;
  });
}

describe('App phase links', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  const overviewLink = async (name: string | RegExp) => {
    const heading = await screen.findByRole('heading', { name: 'Phases' });
    return within(heading.closest('section')!).findByRole('link', { name });
  };

  const withLinks = (links: NonNullable<Overview['status']>['phases'][number]['links']) =>
    overviewOf({
      status: {
        summary: 'Working on it.',
        phases: [{ title: 'Release', state: 'doing', links }],
        diagram: null,
        at: 1,
      },
    });

  it('waits to reveal a linked file until both Changes and Navigation are visible', async () => {
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'file', path: 'backoff.go' }]),
      'changes.get': () =>
        changesView({
          workspaces: [
            workspace({ changes: [change([changeFile(), changeFile({ path: 'backoff.go' })])] }),
          ],
        }),
      'files.read': () => ({ content: fileContent }),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
    });
    const user = userEvent.setup();
    const changes = await screen.findByRole('tab', { name: 'Changes' });
    await user.click(changes);
    const row = await screen.findByRole('button', { name: /backoff.go/ });
    const scroll = vi.fn();
    row.scrollIntoView = scroll;
    await user.click(screen.getByRole('tab', { name: /Phases/ }));
    await user.click(await screen.findByRole('link', { name: 'backoff.go' }));
    await waitFor(() => expect(row).toHaveAttribute('aria-current', 'true'));
    await user.click(screen.getByRole('tab', { name: 'Git' }));
    expect(scroll).not.toHaveBeenCalled();
    await user.click(changes);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it.each(['loading', 'ready', 'refreshing'])(
    'reveals the linked file on the first visit to Changes when the review is %s',
    async (state) => {
      const current = session({
        review: { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' },
      });
      const view = reviewView({
        sessionId: current.id,
        workspace: workspace({
          changes: [change([changeFile(), changeFile({ path: 'backoff.go' })])],
        }),
      });
      const result = Promise.withResolvers<typeof view>();
      const height = vi
        .spyOn(Element.prototype, 'scrollHeight', 'get')
        .mockImplementation(function (this: Element) {
          return this.hasAttribute('data-list-scroller') ? 1400 : 0;
        });
      onTestFinished(() => {
        height.mockRestore();
      });
      let loading = state === 'loading';
      const { client } = setup([current], {
        'overview.get': () => ({
          ...withLinks([{ kind: 'file', path: 'backoff.go' }]),
          session: current,
        }),
        'reviews.get': () => {
          if (loading) return result.promise;
          return state === 'refreshing' ? reviewView({ sessionId: current.id }) : view;
        },
        'files.locate': () => [{ root: '/work/widgets-api', path: 'backoff.go' }],
        'files.read': () => ({ content: 'working copy' }),
      });
      const scroll = vi.fn();
      const before = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = scroll;
      onTestFinished(() => {
        Element.prototype.scrollIntoView = before;
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: 'Reviews' }));
      await user.click(await screen.findByRole('tab', { name: /Phases/ }));
      if (state === 'refreshing') {
        loading = true;
        void client.invalidateQueries({ queryKey: keys.review(current.id) });
      }
      await user.click(await screen.findByRole('link', { name: 'backoff.go' }));
      await act(async () => result.resolve(view));
      const row = await screen.findByRole('button', { name: /backoff.go/, current: true });
      await waitFor(() => expect(scroll.mock.contexts).toContain(row));
      expect(screen.queryByRole('main', { name: 'File reader' })).not.toBeInTheDocument();
    },
  );

  it('returns to the overall comment after a phase link opens the file behind it', async () => {
    const current = session({
      review: { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' },
    });
    setup([current], {
      'overview.get': () => ({
        ...withLinks([{ kind: 'file', path: 'retry.go' }]),
        session: current,
      }),
      'reviews.get': () => reviewView({ sessionId: current.id }),
      'files.locate': () => [{ root: '/work/widgets-api', path: 'retry.go' }],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await user.click(await screen.findByRole('tab', { name: /Your review/ }));
    await user.click(await screen.findByRole('button', { name: /^Overall comment/ }));
    const overall = await screen.findByRole('textbox', { name: 'Overall comment' });
    await user.click(screen.getByRole('tab', { name: /Phases/ }));
    const link = await screen.findByRole('link', { name: 'retry.go' });
    await user.click(link);
    await waitFor(() => expect(overall).not.toBeVisible());
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() => expect(overall).toBeVisible());
    expect(await screen.findByRole('link', { name: 'retry.go' })).toHaveFocus();
  });

  const reviewWithConcern = async () => {
    stubScrollIntoView();
    const current = session({
      review: { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' },
    });
    const thread = hostThread();
    setup([current], {
      'overview.get': () => ({
        ...withLinks([{ kind: 'file', path: thread.path }]),
        session: current,
      }),
      'reviews.get': () => reviewView(concerns([thread, 'needs_you'])),
      'files.locate': () => [{ root: '/work/widgets-api', path: thread.path }],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    const reopenFile = async (tab: string) => {
      await user.click(await screen.findByRole('tab', { name: tab }));
      const target =
        tab === 'Files'
          ? await screen.findByRole('button', { name: /retry\.go/, current: true })
          : await screen.findByRole('link', { name: thread.path });
      await user.click(target);
      return target;
    };
    return { user, reopenFile };
  };

  it.each(['Phases', 'Files'])(
    'restores the selected concern on Back after reopening the same file from %s',
    async (tab) => {
      const { user, reopenFile } = await reviewWithConcern();
      await user.click(await screen.findByRole('tab', { name: /Your review/ }));
      const concern = await screen.findByRole('button', { name: /retry\.go · line 20/ });
      await user.click(concern);
      expect(concern).toHaveAttribute('aria-current', 'true');
      const target = await reopenFile(tab);
      await waitFor(() => expect(concern).not.toHaveAttribute('aria-current', 'true'));
      press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
      await waitFor(() => expect(concern).toHaveAttribute('aria-current', 'true'));
      await waitFor(() => expect(target).toHaveFocus());
      await user.click(screen.getByRole('tab', { name: /Your review/ }));
      expect(concern).toBeVisible();
    },
  );

  it.each(['Phases', 'Files'])(
    'skips the same file on Back when reopening it from %s with no concern selected',
    async (tab) => {
      const { reopenFile } = await reviewWithConcern();
      await reopenFile(tab);
      press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
      expect(await screen.findByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
    },
  );

  it('resumes Next to decide at the saved suggestion after Back from a phase link', async () => {
    stubScrollIntoView();
    const current = session({
      review: { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' },
    });
    setup([current], {
      'overview.get': () => ({
        ...withLinks([{ kind: 'file', path: 'backoff.go' }]),
        session: current,
      }),
      'reviews.get': () =>
        reviewView({
          sessionId: current.id,
          workspace: workspace({
            changes: [change([changeFile(), changeFile({ path: 'backoff.go' })])],
          }),
          comments: [4, 5, 20].map((toLine) =>
            reviewComment({ id: toLine, toLine, state: 'proposed', origin: 'agent' }),
          ),
        }),
      'files.locate': () => [{ root: '/work/widgets-api', path: 'backoff.go' }],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    const row = await screen.findByRole('button', { name: /backoff.go/ });
    await user.click(screen.getByRole('tab', { name: /Your review/ }));
    await user.click(screen.getByRole('button', { name: /retry\.go · line 5/ }));
    await user.click(screen.getByRole('tab', { name: /Phases/ }));
    const link = await screen.findByRole('link', { name: 'backoff.go' });
    await user.click(link);
    await waitFor(() => expect(row).toHaveAttribute('aria-current', 'true'));
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() => expect(row).not.toHaveAttribute('aria-current', 'true'));
    await user.click(screen.getByRole('button', { name: 'Next to decide' }));
    expect(screen.getByRole('button', { name: /retry\.go · line 20/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('reads a file outside the pull request from review Phases and keeps PR files in Changes', async () => {
    const current = session({
      review: { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' },
    });
    let state: 'doing' | 'done' = 'doing';
    const { client } = setup([current], {
      'overview.get': () =>
        overviewOf({
          status: {
            summary: 'Working',
            at: 1,
            diagram: null,
            phases: [
              {
                title: 'Build',
                state,
                items: [
                  {
                    title: 'Check',
                    state,
                    links: [
                      { kind: 'file', path: 'plan.md' },
                      { kind: 'file', path: 'backoff.go' },
                    ],
                  },
                ],
              },
            ],
          },
          session: current,
        }),
      'reviews.get': () =>
        reviewView({
          sessionId: current.id,
          workspace: workspace({
            changes: [change([changeFile(), changeFile({ path: 'backoff.go' })])],
          }),
        }),
      'files.locate': ({ paths }) => [{ root: '/work/widgets-api', path: paths[0]! }],
      'files.read': () => ({ content: '# Release checklist' }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    const row = await screen.findByRole('button', { name: /backoff.go/ });
    row.scrollIntoView = vi.fn();
    await user.click(await screen.findByRole('tab', { name: /Phases/ }));
    const link = await screen.findByRole('link', { name: 'plan.md' });
    await user.click(link);
    await screen.findByRole('heading', { name: 'Release checklist' });
    state = 'done';
    await act(() => client.invalidateQueries({ queryKey: ['overview'] }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(link).toHaveFocus());
    await user.click(await screen.findByRole('link', { name: 'backoff.go' }));
    await user.click(await screen.findByRole('tab', { name: 'Files' }));
    await waitFor(() => expect(row).toHaveAttribute('aria-current', 'true'));
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('reveals a PR opened from Phases when Git navigation shows again', async () => {
    const item = prItem(7, { title: 'Retry restores' });
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'pr', url: item.url, number: 7 }]),
      'git.get': () => ({ items: [prItem(5), item], hosts: [], threads: [] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    const row = await screen.findByRole('button', { name: /Retry restores/ });
    const scroll = vi.fn();
    row.scrollIntoView = scroll;
    const phases = screen.getByRole('tab', { name: /Phases/ });
    const navigation = screen.getByRole('tab', { name: 'Navigation' });
    await user.click(phases);
    await user.click(await screen.findByRole('link', { name: /#7$/ }));
    await screen.findByRole('heading', { name: /Retry restores/ });
    expect(row).not.toBeVisible();
    expect(scroll).not.toHaveBeenCalled();
    await user.click(navigation);
    expect(scroll).toHaveBeenCalledTimes(1);
    await user.click(phases);
    await user.click(navigation);
    expect(scroll).toHaveBeenCalledTimes(1);
    await user.click(phases);
    await user.click(await screen.findByRole('link', { name: /#7$/ }));
    await user.click(navigation);
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it('reopens a folded row of phase links on Back within Changes', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: Element,
    ) {
      return this.querySelector(':scope > [data-link-item]') ? 200 : 0;
    });
    const bounds = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
        return new DOMRect(0, 0, this.hasAttribute('data-link-item') ? 200 : 0, 20);
      });
    onTestFinished(() => {
      width.mockRestore();
      bounds.mockRestore();
      vi.unstubAllGlobals();
    });
    const files = [changeFile(), changeFile({ path: 'backoff.go' })];
    setup([session()], {
      'overview.get': () => withLinks(files.map(({ path }) => ({ kind: 'file', path }))),
      'changes.get': () => changesView({ workspaces: [workspace({ changes: [change(files)] })] }),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    const row = await screen.findByRole('button', { name: /backoff.go/ });
    await user.click(await screen.findByRole('tab', { name: /Phases/ }));
    await user.click(await screen.findByRole('button', { name: /Show more/ }));
    const link = screen.getByRole('link', { name: 'backoff.go' });
    await user.click(link);
    await waitFor(() => expect(row).toHaveAttribute('aria-current', 'true'));
    await user.click(screen.getByRole('button', { name: 'Show less' }));
    expect(link).not.toBeVisible();
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() => expect(link).toHaveFocus());
  });

  it.each(['done', 'doing'] as const)(
    'restores a file link in an expanded Git phase on Back from Changes (initially %s)',
    async (initial) => {
      let state: 'done' | 'doing' = initial;
      const { client } = setup([session()], {
        'overview.get': () =>
          overviewOf({
            status: {
              summary: 'Ready',
              diagram: null,
              at: 1,
              phases: [
                {
                  title: 'Build',
                  state,
                  items: [
                    {
                      title: 'Compile',
                      state: 'done',
                      links: [{ kind: 'file', path: 'retry.go' }],
                    },
                  ],
                },
              ],
            },
          }),
        'git.get': () => ({ items: [prItem(7)], hosts: [], threads: [] }),
        'changes.get': () => changesView(),
        'files.read': () => ({ content: fileContent }),
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: 'Git' }));
      await user.click(await screen.findByRole('tab', { name: /Phases/ }));
      if (initial === 'done')
        await user.click(await screen.findByRole('button', { name: /Build/ }));
      const list = () =>
        screen
          .getByRole('link', { name: 'retry.go' })
          .closest<HTMLElement>('[data-list-scroller]')!;
      list().scrollTop = 320;
      await user.click(await screen.findByRole('link', { name: 'retry.go' }));
      await screen.findByRole('tab', { name: 'Changes', selected: true });
      state = 'done';
      await act(() => client.invalidateQueries({ queryKey: ['overview'] }));
      press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
      await screen.findByRole('tab', { name: 'Git', selected: true });
      await screen.findByRole('tab', { name: /Phases/, selected: true });
      await waitFor(() => expect(screen.getByRole('link', { name: 'retry.go' })).toHaveFocus());
      expect(list().scrollTop).toBe(320);
    },
  );

  it('opens a tracked issue from Phases in the browser in a review session', async () => {
    const item = issueItem(8, { url: 'https://github.com/acme/api/issues/8' });
    const current = session({
      review: { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' },
    });
    setup([current], {
      'overview.get': () => ({
        ...withLinks([{ kind: 'issue', url: item.url, number: 8 }]),
        session: current,
      }),
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
      'reviews.get': () => reviewView({ sessionId: current.id }),
    });
    const open = vi.spyOn(window.sessionhub!, 'openUrl');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await user.click(await screen.findByRole('tab', { name: /Phases/ }));
    await user.click(await screen.findByRole('link', { name: /#8$/ }));
    expect(open).toHaveBeenCalledWith(item.url);
    expect(screen.getByRole('tab', { name: 'Changes', selected: true })).toBeVisible();
  });

  it.each(['backoff.go', '/work/widgets-api/backoff.go'])(
    'opens a linked file in the Changes tab, by the path %s',
    async (path) => {
      setup([session({ id: 's1' })], {
        'overview.get': () => withLinks([{ kind: 'file', path }]),
        'changes.get': () =>
          changesView({
            workspaces: [
              workspace({ changes: [change([changeFile(), changeFile({ path: 'backoff.go' })])] }),
            ],
          }),
        'files.read': () => ({ content: fileContent }),
        'git.get': () => ({ items: [], hosts: [], threads: [] }),
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: 'Overview' }));
      await user.click(await overviewLink('backoff.go'));
      expect(screen.getByRole('tab', { name: /Changes/ })).toHaveAttribute('aria-selected', 'true');
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: /backoff\.go/, current: true }),
        ).toBeInTheDocument(),
      );
    },
  );

  it.each([
    ['/work/repo', 'docs/../design.md', '/work/repo/design.md'],
    ['/work/repo', '../reports/design.md', '/work/reports/design.md'],
    ['/work/widgets-api', 'docs//draft/.././design.md', '/work/widgets-api/docs/design.md'],
    ['C:\\work\\widgets', 'c:/WORK/widgets/DOCS/./Design.md', 'C:\\work\\widgets\\docs\\design.md'],
    ['C:\\work\\widgets', '.\\docs\\draft\\..\\Design.md', 'C:\\work\\widgets\\docs\\design.md'],
  ])(
    'prefers the requested parent over a newer child for an equivalent shared path in %s from %s and records Opened',
    async (cwd, path, stored) => {
      const file: Artifact = {
        ...pr,
        kind: 'file',
        path: stored,
        title: 'Design',
        pr: null,
        url: null,
      };
      const sibling = path.startsWith('../');
      const root = sibling ? '/work/reports' : cwd;
      const owner = session({ cwd, workspaces: [root] });
      setup([owner], {
        'overview.get': () => ({
          ...withLinks([{ kind: 'file', path }]),
          session: owner,
          artifacts: [
            { ...file, id: 2, sessionId: 's2', createdAt: 2, title: 'Child design' },
            file,
          ],
          artifactRequest: {
            id: 123,
            sessionId: 's1',
            artifactIds: [file.id],
            note: 'Read.',
            at: 1,
          },
        }),
        'files.locate': ({ paths }) =>
          paths[0] === stored
            ? [{ root, path: stored.slice(root.length + 1).replaceAll('\\', '/') }]
            : [null],
        'files.read': () => ({ content: '# Design notes' }),
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: /Phases/ }));
      await user.click(await screen.findByRole('link', { name: /design\.md/i }));
      await screen.findByRole('heading', { name: 'Design notes' });
      await user.keyboard('{Escape}');
      await user.click(screen.getByRole('tab', { name: /Artifacts/ }));
      expect(screen.getByText('Opened')).toBeVisible();
    },
  );

  it('follows local fragments within the shared document', async () => {
    const file: Artifact = {
      ...pr,
      kind: 'file',
      path: '/work/widgets-api/docs/design.md',
      title: 'Design',
      pr: null,
      url: null,
    };
    setup([session()], {
      'overview.get': () => overviewOf({ artifacts: [file] }),
      'files.locate': () => [{ root: '/work/widgets-api', path: 'docs/design.md' }],
      'files.read': () => ({
        content: [
          '[Jump](#caf%C3%A9-notes-1) [Details](#inside) [Missing](#missing) [Web](https://example.com/#test)',
          '[By ID](#recovery) [By name](#setup)',
          '## Café notes',
          '## Café notes',
          '<details><summary>More</summary><h2 id="inside">Details here</h2></details>',
          '<a id="recovery" href="https://example.com">Recovery target</a> <a name="setup">Setup target</a>',
        ].join('\n\n'),
      }),
    });
    const open = vi.spyOn(window.sessionhub!, 'openUrl');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: 'Design' }));
    await user.click(await screen.findByRole('link', { name: 'Jump' }));
    const headings = screen.getAllByRole('heading', { name: 'Café notes' });
    expect(headings[0]).toHaveAttribute('id', 'user-content-café-notes');
    expect(headings[1]).toHaveAttribute('id', 'user-content-café-notes-1');
    expect(headings[1]).toHaveFocus();
    await user.click(screen.getByRole('link', { name: 'Details' }));
    expect(screen.getByRole('heading', { name: 'Details here' })).toHaveFocus();
    await user.click(screen.getByRole('link', { name: 'By ID' }));
    expect(screen.getByText('Recovery target')).toHaveFocus();
    expect(screen.getByText('Recovery target').tabIndex).toBe(0);
    await user.click(screen.getByRole('link', { name: 'By name' }));
    expect(screen.getByText('Setup target')).toHaveFocus();
    await user.click(screen.getByRole('link', { name: 'Missing' }));
    expect(open).not.toHaveBeenCalled();
    await user.click(screen.getByRole('link', { name: 'Web' }));
    expect(open).toHaveBeenCalledWith('https://example.com/#test');
  });

  it('returns to the step when its phase finishes while reading', async () => {
    const file: Artifact = {
      ...pr,
      kind: 'file',
      path: '/work/widgets-api/design.md',
      title: 'Design',
      pr: null,
      url: null,
    };
    const report = (state: 'doing' | 'done') =>
      overviewOf({
        artifacts: [file],
        status: {
          summary: 'Working.',
          at: 1,
          diagram: null,
          phases: [
            {
              title: 'Publish',
              state,
              items: [
                {
                  title: 'Export',
                  state,
                  links: (state === 'done' ? ['summary.md', 'design.md'] : ['design.md']).map(
                    (path) => ({ kind: 'file' as const, path }),
                  ),
                },
              ],
            },
          ],
        },
      });
    let overview = report('doing');
    const { client } = setup([session()], {
      'overview.get': () => overview,
      'files.locate': () => [{ root: '/work/widgets-api', path: 'design.md' }],
      'files.read': () => ({ content: '# Design notes' }),
    });
    const user = userEvent.setup();
    const link = await screen.findByRole('link', { name: 'design.md' });
    await user.click(link);
    await screen.findByRole('heading', { name: 'Design notes' });
    overview = report('done');
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(link).toHaveFocus());
  });

  it('reads a phase link in the session folder that leads to a file outside it', async () => {
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'file', path: 'reports/plan.md' }]),
      'files.locate': () => [{ root: '/home/me', path: 'plan.md', outside: true }],
      'files.readOutside': () => ({ content: '# Outside plan' }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Phases/ }));
    await user.click(await screen.findByRole('link', { name: 'plan.md' }));
    expect(await screen.findByRole('heading', { name: 'Outside plan' })).toBeVisible();
  });

  it('reads a phase link to a file outside the folders of the session', async () => {
    const readOutside = vi.fn(() => ({ content: '# Outside plan' }));
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'file', path: '/home/me/plan.md' }]),
      'files.locate': () => [{ root: '/home/me', path: 'plan.md', outside: true }],
      'files.readOutside': readOutside,
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Phases/ }));
    await user.click(await screen.findByRole('link', { name: 'plan.md' }));
    expect(await screen.findByRole('heading', { name: 'Outside plan' })).toBeVisible();
    expect(screen.getByText('/home/me/plan.md')).toBeVisible();
    expect(readOutside).toHaveBeenCalledWith({ sessionId: 's1', path: '/home/me/plan.md' });
  });

  it('opens a file of a child session for the session that shows it', async () => {
    const file: Artifact = {
      ...pr,
      sessionId: 'child',
      kind: 'other',
      title: 'Chart',
      path: '/shared/chart.png',
      url: null,
      pr: null,
    };
    setup([session()], {
      'files.locate': () => [null],
      'overview.get': () => ({
        ...withLinks([{ kind: 'artifact', artifactId: file.id }]),
        artifacts: [file],
      }),
    });
    const external = vi.spyOn(window.sessionhub!, 'openPath');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Artifacts/ }));
    await user.click(await screen.findByRole('link', { name: /Chart/ }));
    await waitFor(() => expect(external).toHaveBeenLastCalledWith('s1', file.path));
    external.mockClear();
    await user.click(screen.getByRole('tab', { name: /Phases/ }));
    await user.keyboard('{Shift>}');
    await user.click(await screen.findByRole('link', { name: 'Chart' }));
    await user.keyboard('{/Shift}');
    expect(external.mock.calls).toEqual([['s1', file.path]]);
  });

  it.each(['Terminal', 'Changes'])(
    'marks a requested file opened from a phase with Shift-click in %s',
    async (tab) => {
      const file: Artifact = {
        ...pr,
        kind: 'file',
        path: '/work/widgets-api/design.md',
        title: 'Design',
        pr: null,
        url: null,
      };
      setup([session()], {
        'overview.get': () => ({
          ...withLinks([{ kind: 'artifact', artifactId: file.id }]),
          artifacts: [file],
          artifactRequest: {
            id: tab === 'Terminal' ? 99 : 100,
            sessionId: 's1',
            artifactIds: [file.id],
            note: 'Read.',
            at: 1,
          },
        }),
        'changes.get': () => changesView({ workspaces: [] }),
      });
      const external = vi.spyOn(window.sessionhub!, 'openPath');
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: tab }));
      await user.click(await screen.findByRole('tab', { name: /Phases/ }));
      await user.keyboard('{Shift>}');
      await user.click(await screen.findByRole('link', { name: 'Design' }));
      await user.keyboard('{/Shift}');
      expect(external).toHaveBeenCalledWith('s1', file.path);
      await user.click(screen.getByRole('tab', { name: 'Terminal' }));
      await user.click(screen.getByRole('tab', { name: /Artifacts/ }));
      expect(screen.getByText('Opened')).toBeVisible();
    },
  );

  it('marks a requested URL opened from Changes in the Artifacts panel', async () => {
    const report: Artifact = {
      ...pr,
      kind: 'other',
      title: 'Report',
      pr: null,
      url: 'https://example.org/report',
    };
    setup([session()], {
      'overview.get': () => ({
        ...withLinks([{ kind: 'artifact', artifactId: report.id }]),
        artifacts: [report],
        artifactRequest: {
          id: 110,
          sessionId: 's1',
          artifactIds: [report.id],
          note: 'Read.',
          at: 1,
        },
      }),
      'changes.get': () => changesView({ workspaces: [] }),
    });
    const external = vi.spyOn(window.sessionhub!, 'openUrl');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await user.click(await screen.findByRole('tab', { name: /Phases/ }));
    await user.click(await screen.findByRole('link', { name: 'Report' }));
    expect(external).toHaveBeenCalledWith(report.url);
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    await user.click(screen.getByRole('tab', { name: /Artifacts/ }));
    expect(screen.getByText('Opened')).toBeVisible();
  });

  it('keeps the Phases panel when a request arrives while reading', async () => {
    const file: Artifact = {
      ...pr,
      kind: 'file',
      path: '/work/widgets-api/design.md',
      title: 'Design',
      pr: null,
      url: null,
    };
    let overview = { ...withLinks([{ kind: 'artifact', artifactId: file.id }]), artifacts: [file] };
    const { client } = setup([session()], {
      'overview.get': () => overview,
      'files.locate': () => [{ root: '/work/widgets-api', path: 'design.md' }],
      'files.read': () => ({ content: '# Design notes' }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Phases/ }));
    const link = await screen.findByRole('link', { name: 'Design' });
    await user.click(link);
    await screen.findByRole('heading', { name: 'Design notes' });
    overview = {
      ...overview,
      artifactRequest: {
        id: 1,
        sessionId: 's1',
        artifactIds: [file.id],
        note: 'Please check.',
        at: 1,
      },
    };
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(link).toHaveFocus());
    expect(screen.getByRole('tab', { name: /Phases/ })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('tab', { name: /Artifacts/ }));
    expect(await screen.findByText('Please check.')).toBeVisible();
  });

  it('replaces Activity with the artifacts when a request arrives while the owner reads a file', async () => {
    const file: Artifact = {
      ...pr,
      kind: 'file',
      path: '/work/widgets-api/design.md',
      title: 'Design',
      pr: null,
      url: null,
    };
    let overview = { ...withLinks([{ kind: 'artifact', artifactId: file.id }]), artifacts: [file] };
    const { client } = setup([session()], {
      'overview.get': () => overview,
      'files.locate': () => [{ root: '/work/widgets-api', path: 'design.md' }],
      'files.read': () => ({ content: '# Design notes' }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await screen.findByRole('tab', { name: /Activity/ }));
    await user.click(await overviewLink('Design'));
    await screen.findByRole('heading', { name: 'Design notes' });
    overview = {
      ...overview,
      artifactRequest: {
        id: 1,
        sessionId: 's1',
        artifactIds: [file.id],
        note: 'Please check.',
        at: 1,
      },
    };
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await user.click(screen.getByRole('button', { name: /Close file/ }));
    const panel = await screen.findByRole('region', { name: 'Artifacts' });
    expect(within(panel).getByText('Please check.')).toBeVisible();
  });

  it('shows the zone ring when Enter follows a phase link into Repositories', async () => {
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'artifact', artifactId: pr.id }]),
      'git.get': () => ({
        items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' })],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    const link = await overviewLink(pr.title);
    act(() => link.focus());
    fireEvent.blur(window);
    fireEvent.focus(window);
    expect(zoneRing()).toHaveLength(0);
    await user.keyboard('{Enter}');
    const target = await screen.findByRole('link', { name: /PR #7/ });
    await waitFor(() => expect(target).toHaveFocus());
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(target);
  });

  it('restores the filtered issue after visiting Repositories from a phase PR', async () => {
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'artifact', artifactId: pr.id }]),
      'git.get': () => ({
        items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' }), issueItem(8)],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await overviewLink(pr.title));
    await user.click(await screen.findByRole('button', { name: 'Issues' }));
    await user.click(screen.getByRole('link', { name: /Issue #8/ }));
    await screen.findByRole('heading', { name: /#8/ });
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() => expect(screen.getByRole('link', { name: /Issue #8/ })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Issues', pressed: true })).toBeVisible();
  });

  it('restores the search after visiting Repositories from a phase PR', async () => {
    const others = [1, 2, 3, 4, 5].map((n) =>
      prItem(n, { repo: 'acme/r' + n, url: `https://github.com/acme/r${n}/pull/${n}` }),
    );
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'artifact', artifactId: pr.id }]),
      'git.get': () => ({
        items: [prItem(7, { url: prUrl, repo: 'acme/widgets-api' }), ...others],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await overviewLink(pr.title));
    await user.type(await screen.findByRole('searchbox', { name: /Find a repository/ }), 'r3');
    await user.click(screen.getByRole('link', { name: /PR #3/ }));
    await screen.findByRole('heading', { name: /#3/ });
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() => expect(screen.getByRole('link', { name: /PR #3/ })).toHaveFocus());
    expect(screen.getByRole('searchbox', { name: /Find a repository/ })).toHaveValue('r3');
  });

  it('returns to the previous inline issue link in the same repository panel', async () => {
    const artifacts = [1, 2].map((id) => ({
      ...pr,
      id,
      kind: 'issue' as const,
      title: 'Report ' + id,
      url: 'https://github.com/acme/widgets/issues/' + id,
      pr: null,
    }));
    setup([session()], {
      'overview.get': () => ({
        ...withLinks(artifacts.map((a) => ({ kind: 'artifact', artifactId: a.id }))),
        artifacts,
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await screen.findByRole('tab', { name: 'Repositories' }));
    await user.click(screen.getByRole('button', { name: 'Issues' }));
    for (const id of [1, 2]) {
      await user.click(screen.getByRole('link', { name: 'Report ' + id }));
      await waitFor(() =>
        expect(screen.getByRole('link', { name: new RegExp('Issue #' + id) })).toHaveFocus(),
      );
    }
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Report 2' })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Issues', pressed: true })).toBeVisible();
  });

  it('returns from a linked artifact to the Phases side tab', async () => {
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'artifact', artifactId: pr.id }]),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    const side = () => document.querySelector<HTMLElement>('[data-session-side] > section')!;
    const sideLink = () => within(side()).getByRole('link', { name: pr.title });
    side().scrollTop = 123;
    await user.click(sideLink());
    await screen.findByRole('tab', { name: /Repositories/, selected: true });
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await screen.findByRole('tab', { name: /Phases/, selected: true });
    await waitFor(() => expect(sideLink()).toHaveFocus());
    expect(side().scrollTop).toBe(123);
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeInTheDocument();
  });

  it('restores a minimized panel after opening an inline artifact', async () => {
    setup([session()], {
      'overview.get': () => withLinks([{ kind: 'artifact', artifactId: pr.id }]),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(screen.getByRole('button', { name: 'Minimize session panel' }));
    await user.click(await screen.findByRole('link', { name: pr.title }));
    await screen.findByRole('tab', { name: /Repositories/, selected: true });
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await screen.findByRole('button', { name: 'Show session panel' });
    await waitFor(() => expect(screen.getByRole('link', { name: pr.title })).toHaveFocus());
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeInTheDocument();
  });

  it('restores a link after the destination reloads', async () => {
    const { client } = setup([session({ id: 's1' })], {
      'overview.get': () => withLinks([{ kind: 'pr', url: prUrl, number: 7 }]),
      'config.get': () => defaultConfig(),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    (await overviewLink(/#7$/)).focus();
    press({ code: 'Comma', key: ',', ctrlKey: true });
    await screen.findByRole('heading', { name: 'Settings' });
    client.removeQueries({ queryKey: ['overview', 's1'] });
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    const link = await overviewLink(/#7$/);
    await waitFor(() => expect(link).toHaveFocus());
  });

  it('retraces a linked item and restores the Overview link and scroll', async () => {
    setup([session({ id: 's1' })], {
      'overview.get': () => withLinks([{ kind: 'pr', url: prUrl, number: 7 }]),
      'git.get': () => ({
        items: [prItem(5), prItem(7, { url: prUrl, title: 'Retry restores' })],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    const link = await overviewLink(/#7$/);
    document.querySelector<HTMLElement>('[data-main-scroller]')!.scrollTop = 90;
    await user.click(link);
    await screen.findByRole('heading', { name: /Retry restores/ });
    await user.click(screen.getByRole('tab', { name: 'Changes' }));
    const back = { code: 'Backspace', key: 'Backspace', shiftKey: true };
    press(back);
    await screen.findByRole('heading', { name: /Retry restores/ });
    fireEvent.keyDown(window, { ...back, repeat: true });
    expect(screen.getByRole('tab', { name: 'Git' })).toHaveAttribute('aria-selected', 'true');
    press(back);
    const restored = await overviewLink(/#7$/);
    await waitFor(() => expect(restored).toHaveFocus());
    expect(document.querySelector('[data-main-scroller]')!.scrollTop).toBe(90);
    press(back);
    press(back);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  });

  it('opens a linked pull request in the Git tab', async () => {
    const item = prItem(7, { url: prUrl, title: 'Retry restores' });
    setup([session({ id: 's1' })], {
      'overview.get': () => withLinks([{ kind: 'pr', url: prUrl, number: 7 }]),
      'git.get': () => ({ items: [prItem(5), item], hosts: [], threads: [] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await overviewLink(/#7$/));
    expect(screen.getByRole('tab', { name: 'Git' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('heading', { name: /Retry restores/ })).toBeInTheDocument();
  });
});

describe('App side column of the terminal', () => {
  beforeEach(() => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
  });

  const withPhasesAndShell = () =>
    setup([session({ state: 'idle' })], {
      ...liveTerminals(1),
      'config.get': () => defaultConfig(),
      'overview.get': () =>
        overviewOf({
          status: {
            summary: 'Working',
            phases: [{ title: 'Build the column', state: 'doing' }],
            diagram: null,
            at: Date.now(),
          },
        }),
      'changes.get': () => changesView({ workspaces: [] }),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
    });
  const switchSide = () =>
    fireEvent.keyDown(document.activeElement ?? window, {
      key: 'P',
      code: 'KeyP',
      ctrlKey: true,
      shiftKey: true,
    });

  const preview = () => screen.getByRole('status', { name: 'Session panel' });

  it('keeps the Activity filter in sync between Git and Terminal', async () => {
    withPhasesAndShell();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Activity' }));
    await user.click(await screen.findByRole('button', { name: 'All' }));
    await user.click(screen.getByRole('tab', { name: 'Git' }));
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await user.click(screen.getByRole('button', { name: 'My messages' }));
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(screen.getByRole('button', { name: 'My messages' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('lets the divider use Shift and the arrows to resize Git in large steps', async () => {
    withPhasesAndShell();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    const divider = screen.getByRole('separator', { name: 'Session panel width' });
    Object.defineProperty(divider.parentElement!, 'clientWidth', { value: 1000 });
    act(() => divider.focus());
    const before = Number(divider.getAttribute('aria-valuenow'));
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(divider).toHaveFocus();
    expect(divider).toHaveAttribute('aria-valuenow', String(before + 6));
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(divider).toHaveAttribute('aria-valuenow', String(before));
  });

  it('moves down from Navigation to the active Git filter', async () => {
    withPhasesAndShell();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    const issues = screen.getByRole('radio', { name: 'Issues' });
    await user.click(issues);
    await user.click(screen.getByRole('tab', { name: 'Navigation' }));
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(issues).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Navigation' })).toHaveFocus();
  });

  it('keeps the project plan in Git before the session reports any phases', async () => {
    const project = projectView({ sessionIds: ['s1'] });
    const current = session({ projectId: project.project.id });
    setup([current], {
      'projects.list': () => [project.project],
      'projects.get': () => project,
      'overview.get': () => overviewOf({ session: current, status: null }),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    await user.click(await screen.findByRole('tab', { name: 'Phases' }));
    const panel = within(screen.getByRole('region', { name: 'Phases' }));
    expect(await panel.findByText('This session reported no phases yet.')).toBeVisible();
  });

  it('moves across the session and panel tabs without leaving Git', async () => {
    withPhasesAndShell();
    const user = userEvent.setup();
    const git = await screen.findByRole('tab', { name: 'Git' });
    await user.click(git);
    const navigation = screen.getByRole('tab', { name: 'Navigation' });
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(navigation).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(git).toHaveFocus();
    await user.keyboard('{Control>}pp');
    expect(preview()).toHaveTextContent('Activity');
    await user.keyboard('{/Control}');
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveFocus();
    expect(git).toHaveAttribute('aria-selected', 'true');
    expect(
      within(screen.getByRole('tablist', { name: 'Side column' })).getAllByRole('tab'),
    ).toEqual([
      navigation,
      screen.getByRole('tab', { name: 'Activity' }),
      screen.getByRole('tab', { name: 'Phases' }),
    ]);
  });

  it('keeps the original question order across a rename and a switch to Overview', async () => {
    const { client } = withPhasesAndShell();
    await screen.findByRole('region', { name: 'Shell' });
    const agent = await agentTextarea();
    act(() => agent.focus());
    const waiting = session({
      state: 'needs_you',
      attention: 'Continue?',
      attentionKind: 'question',
      updatedAt: 10,
    });
    act(() => {
      client.setQueryData(keys.overview('s1'), overviewOf({ session: waiting }));
      client.setQueryData(keys.git('s1'), {
        items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?', askedAt: 20 }] })],
        hosts: [],
        threads: [],
      });
    });
    await userEvent.click(await screen.findByRole('tab', { name: /Activity/ }));
    expect(await screen.findByText('Retry?')).toBeVisible();
    act(() => {
      client.setQueryData(
        keys.overview('s1'),
        overviewOf({ session: { ...waiting, title: 'Renamed', updatedAt: 30 } }),
      );
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(await screen.findByText('Retry?')).toBeVisible();
    expect(screen.queryByText('Continue?')).toBeNull();
    act(() => {
      client.setQueryData(keys.sessions, [
        session(),
        session({ id: 's2', title: 'Other session' }),
      ]);
    });
    await userEvent.click(await screen.findByRole('button', { name: /Other session/ }));
    await screen.findByRole('heading', { name: 'Other session' });
    await userEvent.click(screen.getByRole('button', { name: /Add retries/ }));
    await userEvent.click(await screen.findByRole('tab', { name: /Activity/ }));
    expect(await screen.findByText('Retry?')).toBeVisible();
  });

  it('marks the current section first and wraps through all sections before opening one', async () => {
    withPhasesAndShell();
    const shell = await screen.findByRole('region', { name: 'Shell' });
    const agent = await agentTextarea();
    act(() => agent.focus());
    const user = userEvent.setup();
    await user.keyboard('{Control>}p');
    expect(preview()).toHaveTextContent('Shells');
    await user.keyboard('p');
    expect(preview()).toHaveTextContent('Phases');
    await user.keyboard('p');
    expect(preview()).toHaveTextContent('Repositories');
    expect(shell).toBeVisible();
    expect(agent).toHaveFocus();
    await user.keyboard('{Shift>}p{/Shift}{/Control}');
    expect(screen.getByRole('region', { name: 'Phases' })).toHaveFocus();
  });

  it('returns to the selected phase link past hidden controls on Ctrl+P', async () => {
    const { client } = withPhasesAndShell();
    const user = userEvent.setup();
    const agent = await agentTextarea();
    await screen.findByRole('region', { name: 'Shell' });
    act(() => {
      client.setQueryData(
        keys.overview('s1'),
        overviewOf({
          status: {
            summary: 'Working',
            phases: ['first.ts', 'second.ts'].map((path) => ({
              title: path,
              state: 'doing' as const,
              links: [{ kind: 'file' as const, path }],
            })),
            diagram: null,
            at: Date.now(),
          },
        }),
      );
    });
    await user.click(await screen.findByRole('tab', { name: 'Phases' }));
    const panel = await screen.findByRole('region', { name: 'Phases' });
    const [first, second] = within(panel).getAllByRole('link');
    act(() => first!.focus());
    await user.keyboard('{ArrowDown}');
    expect(second).toHaveFocus();
    act(() => agent.focus());
    await user.keyboard('{Control>}p{/Control}');
    expect(second).toHaveFocus();
  });

  it('can open an overflow section without focusing its tab or the overflow menu', async () => {
    withPhasesAndShell();
    const user = userEvent.setup();
    await screen.findByRole('region', { name: 'Shell' });
    const row = screen.getByRole('tablist', { name: 'Side column' });
    Object.defineProperty(row, 'clientWidth', { value: 120 });
    for (const tab of within(row).getAllByRole('tab'))
      vi.spyOn(tab, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 34));
    const agent = await agentTextarea();
    act(() => agent.focus());
    await user.keyboard('{Control>}ppp');
    expect(screen.getByRole('button', { name: 'More tabs' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(within(row).queryByRole('tab', { name: 'Repositories' })).toBeNull();
    expect(preview()).toHaveTextContent('Repositories');
    expect(agent).toHaveFocus();
    await user.keyboard('{/Control}');
    const panel = screen.getByRole('region', { name: 'Repositories' });
    expect(within(panel).getByRole('link', { name: /PR #7/ })).toHaveFocus();
  });

  it('keeps the original tab when a question arrives during a canceled switch', async () => {
    const { client } = withPhasesAndShell();
    const shell = await screen.findByRole('region', { name: 'Shell' });
    const user = userEvent.setup();
    const agent = await agentTextarea();
    act(() => agent.focus());
    await user.keyboard('{Control>}pp');
    act(() => {
      client.setQueryData(
        keys.overview('s1'),
        overviewOf({
          session: session({ state: 'needs_you', attention: 'Allow this?' }),
        }),
      );
    });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Phases' })).toBeNull());
    await user.keyboard('{Escape}{/Control}');
    expect(shell).toBeVisible();
    expect(agent).toHaveFocus();
  });

  it.each(['Escape', 'blur'])(
    'cancels the panel switch on %s and keeps the draft',
    async (cancel) => {
      withPhasesAndShell();
      await screen.findByRole('region', { name: 'Shell' });
      const agent = await agentTextarea();
      act(() => agent.focus());
      const user = userEvent.setup();
      await user.keyboard('draft{Control>}pp');
      expect(preview()).toHaveTextContent('Phases');
      if (cancel === 'Escape') await user.keyboard('{Escape}');
      else fireEvent.blur(window);
      await user.keyboard('{/Control}');
      expect(screen.getByRole('region', { name: 'Shell' })).toBeVisible();
      expect(agent).toHaveFocus();
      expect(agent).toHaveValue('draft');
    },
  );

  it('marks a minimized panel without switching sections when it reopens', async () => {
    const { client } = withPhasesAndShell();
    const user = userEvent.setup();
    await screen.findByRole('region', { name: 'Shell' });
    await user.click(screen.getByRole('button', { name: 'Minimize session panel' }));
    act(() => {
      client.setQueryData(
        keys.overview('s1'),
        overviewOf({
          session: session({ state: 'needs_you', attention: 'Retry?', attentionKind: 'question' }),
        }),
      );
    });
    const show = screen.getByRole('button', { name: 'Show session panel' });
    expect(
      await within(show).findByRole('img', { name: 'The agent asks you to look' }),
    ).toBeVisible();
    await user.click(show);
    expect(screen.getByRole('region', { name: 'Shell' })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: /Activity/ }));
    expect(screen.getByText('Retry?')).toBeVisible();
  });

  it('restores a minimized panel on release and leaves arrow keys to the focused shell', async () => {
    withPhasesAndShell();
    const shell = await waitForTextarea(await screen.findByRole('region', { name: 'Shell' }));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Minimize session panel' }));
    await user.keyboard('{Control>}p');
    expect(preview()).toHaveTextContent('Shells');
    expect(shell).not.toBeVisible();
    await user.keyboard('{/Control}');
    expect(shell).toBeVisible();
    expect(shell).toHaveFocus();
    expect(press({ key: 'ArrowUp', code: 'ArrowUp' })).toBe(true);
  });

  it('focuses Activity messages in Overview, keeps the current item and leaves activation to Enter', async () => {
    const history = { toEnd: 'END', pageUp: 'PAGE', up: 'UP', down: 'DOWN', messageMark: '❯ ' };
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'terminals.list': () => [terminal({ id: 'agent', history })],
      'overview.get': () =>
        overviewOf({
          artifacts: [],
          activity: [
            { id: 2, sessionId: 's1', at: 2, kind: 'message', tone: 'info', text: 'Retry this' },
            { id: 1, sessionId: 's1', at: 1, kind: 'message', tone: 'info', text: 'Run tests' },
          ],
        }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    const first = await screen.findByRole('button', { name: /Retry this/ });
    const second = screen.getByRole('button', { name: /Run tests/ });
    await user.keyboard('{Control>}p{/Control}');
    expect(first).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(second).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'All' })).toHaveFocus();
    await user.keyboard('{Control>}p{/Control}');
    expect(second).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(first).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeVisible();
  });

  it('restores the Activity scroll position after visiting Worktrees', async () => {
    setup([session()], {
      ...liveTerminals(),
      'overview.get': () =>
        overviewOf({
          artifacts: [],
          activity: [
            { id: 2, sessionId: 's1', at: 2, kind: 'message', tone: 'info', text: 'Retry this' },
          ],
        }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Activity/ }));
    const messages = () =>
      within(screen.getByRole('region', { name: 'Activity' })).getByRole('list');
    await screen.findByText('Retry this');
    await user.keyboard('{Control>}p{/Control}');
    expect(messages()).toHaveFocus();
    messages().scrollTop = 90;
    await user.click(screen.getByRole('tab', { name: /Worktrees/ }));
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    await screen.findByRole('tab', { name: /Activity/, selected: true });
    await waitFor(() => expect(messages().scrollTop).toBe(90));
  });

  it('starts on a waiting answer and moves between answers and messages without sending one', async () => {
    const waiting = session({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Merge it?',
      attentionOptions: ['Merge now', 'Wait for CI'],
    });
    const history = { toEnd: 'END', pageUp: 'PAGE', up: 'UP', down: 'DOWN', messageMark: '❯ ' };
    const { request } = setup([waiting], {
      ...liveTerminals(),
      'terminals.list': () => [terminal({ id: 'agent', history })],
      'overview.get': () =>
        overviewOf({
          session: waiting,
          activity: [
            { id: 1, sessionId: 's1', at: 1, kind: 'message', tone: 'info', text: 'Run tests' },
          ],
        }),
      'sessions.choose': () => true,
    });
    const user = userEvent.setup();
    const answer = await screen.findByRole('button', { name: 'Wait for CI' });
    await user.keyboard('{Control>}p{/Control}');
    expect(screen.getByRole('button', { name: 'Merge now' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(answer).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: /Run tests/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(answer).toHaveFocus();
    expect(callsOf(request, 'sessions.choose')).toHaveLength(0);
    await user.keyboard('{Enter}');
    expect(request).toHaveBeenCalledWith('sessions.choose', { sessionId: 's1', option: 1 });
  });

  it('skips links inside collapsed details when moving to quick answers', async () => {
    const waiting = session({
      state: 'needs_you',
      attentionKind: 'question',
      attention:
        '<details><summary>Logs</summary><a href="https://example.com">Open logs</a></details>',
      attentionOptions: ['Retry'],
    });
    setup([waiting], {
      ...liveTerminals(),
      'overview.get': () => overviewOf({ session: waiting }),
    });
    const user = userEvent.setup();
    const answer = await screen.findByRole('button', { name: 'Retry' });
    await user.keyboard('{Control>}p{/Control}');
    expect(screen.getByText('Logs')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(answer).toHaveFocus();
  });

  it('leaves Ctrl+P to the terminal when the panel shortcut moves to Alt+J', async () => {
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'config.get': () => ({ ...defaultConfig(), shortcuts: { switchPanel: 'Alt+J' } }),
      'overview.get': () => overviewOf({ artifacts: [] }),
    });
    const agent = await agentTextarea();
    act(() => agent.focus());
    expect(press({ code: 'KeyP', key: 'p', ctrlKey: true })).toBe(true);
    await userEvent.keyboard('{Alt>}j{/Alt}');
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveFocus();
  });

  it('reverses an active panel switch before handling push to talk', async () => {
    const { speech } = setup([session()], {
      ...liveTerminals(),
      'config.get': () => ({ ...defaultConfig(), shortcuts: { switchPanel: 'Alt+Shift+V' } }),
      'overview.get': () => overviewOf({ artifacts: [] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await screen.findByRole('region', { name: 'Activity' });
    await user.keyboard('{Alt>}{Shift>}v{/Shift}');
    expect(preview()).toHaveTextContent('Activity');
    await user.keyboard('v{/Alt}');
    expect(speech.speech.start).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: 'Worktrees' })).toHaveFocus();
  });

  it('moves from a focused plain question to a new Git action with Down', async () => {
    const waiting = session({
      state: 'needs_you',
      attention: 'Keep going?',
      attentionKind: 'question',
    });
    const { client } = setup([waiting], {
      ...liveTerminals(),
      'overview.get': () => overviewOf({ session: waiting }),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
    });
    const user = userEvent.setup();
    const card = await screen.findByRole('region', { name: 'Needs you' });
    await user.keyboard('{Control>}p{/Control}');
    expect(card).toHaveFocus();
    act(() => {
      client.setQueryData(keys.git('s1'), {
        items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?', askedAt: 20 }] })],
        hosts: [],
        threads: [],
      });
    });
    const open = await screen.findByRole('button', { name: 'Open comment' });
    await user.keyboard('{ArrowDown}');
    expect(open).toHaveFocus();
  });

  it('focuses visible artifacts when a filter hides the requested file', async () => {
    setup([session()], {
      ...liveTerminals(),
      'overview.get': () =>
        overviewOf({
          artifacts: [
            { ...pr, kind: 'file', title: 'Plan', path: 'plan.md', url: null, pr: null },
            { ...pr, id: 2, kind: 'other', title: 'First', url: 'https://example.org/a', pr: null },
            {
              ...pr,
              id: 3,
              kind: 'other',
              title: 'Second',
              url: 'https://example.org/b',
              pr: null,
            },
          ],
          artifactRequest: { id: 1, sessionId: 's1', artifactIds: [1], note: null, at: 1 },
        }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Links' }));
    const agent = await agentTextarea();
    act(() => agent.focus());
    await user.keyboard('{Control>}p{/Control}');
    expect(screen.getByRole('link', { name: 'First' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('link', { name: 'Second' })).toHaveFocus();
  });

  it('goes through the tabs of the column on Ctrl+Shift+P', async () => {
    withPhasesAndShell();
    await screen.findByRole('tab', { name: /^Shells 1$/ });
    switchSide();
    expect(await screen.findByRole('region', { name: 'Phases' })).toBeInTheDocument();
    switchSide();
    expect(await screen.findByRole('region', { name: 'Repositories' })).toBeInTheDocument();
    switchSide();
    expect(await screen.findByRole('region', { name: 'Activity' })).toBeInTheDocument();
    switchSide();
    expect(await screen.findByRole('region', { name: 'Worktrees' })).toBeVisible();
    switchSide();
    expect(screen.getByRole('region', { name: 'Shell' })).toBeVisible();
  });

  it('keeps phases in Overview when the side panel switches from Shells to Phases', async () => {
    withPhasesAndShell();
    await screen.findByRole('tab', { name: /^Shells 1$/ });
    await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    const phases = await screen.findByRole('region', { name: 'Phases' });
    expect(within(phases).getByText('Build the column')).toBeVisible();
    switchSide();
    await screen.findByRole('tab', { name: 'Phases', selected: true });
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
    expect(within(phases).getByText('Build the column')).toBeVisible();
    expect(screen.getAllByRole('region', { name: 'Phases' })).toHaveLength(2);
  });

  it('focuses the phases column with Shift Right when its phases have no controls', async () => {
    withPhasesAndShell();
    await screen.findByRole('tab', { name: /^Shells 1$/ });
    switchSide();
    const column = await screen.findByRole('region', { name: 'Phases' });
    const agent = await agentTextarea();
    act(() => agent.focus());
    await userEvent.setup().keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(column).toHaveFocus();
  });

  it('moves the focus from a shell to the agent terminal when the shells go out of view', async () => {
    withPhasesAndShell();
    const row = await screen.findByRole('region', { name: 'Shell' });
    const shellTextarea = await waitForTextarea(row);
    act(() => shellTextarea.focus());
    switchSide();
    await screen.findByRole('region', { name: 'Phases' });
    expect(await agentTextarea()).toHaveFocus();
  });
});

describe('App: starting a session', () => {
  beforeEach(() => {
    const roll = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    onTestFinished(() => {
      roll.mockRestore();
      vi.unstubAllGlobals();
    });
  });

  const folders = [
    { path: '/work/widgets-api', name: 'widgets-api', kind: 'repo' as const, detail: '~/work' },
  ];

  /**
   * The app with one live session, and a sessions list that holds what `create` returns once
   * `refresh` runs, as the daemon's notice of a change does.
   */
  const startSetup = (
    create: (params: { inMainCheckout?: boolean }) => Promise<Session>,
    config = defaultConfig(),
  ) => {
    const listed = [session({ id: 's1', title: 'Add retries' })];
    const bridge = setup([], {
      ...liveTerminals(),
      'terminals.list': ({ sessionId }) =>
        sessionId === 's1' || listed.find((item) => item.id === sessionId)?.state === 'ended'
          ? []
          : [terminal({ id: 'new-agent', sessionId })],
      'config.get': () => config,
      'sessions.list': () => [...listed],
      'overview.get': ({ sessionId }) =>
        overviewOf({ session: listed.find((item) => item.id === sessionId)! }),
      'sessions.stop': () => null,
      'launcher.search': () => folders,
      'sessions.create': async (params) => {
        const made = await create(params);
        listed.push(made);
        return made;
      },
    });
    const refresh = () => act(() => bridge.client.invalidateQueries({ queryKey: ['sessions'] }));
    return { ...bridge, refresh };
  };

  const launch = async (keys = '{Enter}') => {
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    await screen.findByRole('option', { name: /widgets-api/ });
    await userEvent.setup().keyboard(keys);
  };

  const expectTerminal = async (
    request: ReturnType<typeof startSetup>['request'],
    timeout = 1000,
  ) => {
    await waitFor(() => expect(document.querySelector('.xterm-helper-textarea')).toHaveFocus(), {
      timeout,
    });
    expect(request).toHaveBeenCalledWith('terminals.attach', {
      terminalId: 'new-agent',
      paged: true,
      latest: true,
    });
  };

  const review = { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' };
  const reviewed = session({
    id: 'r2',
    title: 'Review the cache fix',
    review,
    repository: { name: 'api', path: '/work/api', worktree: 'session/r2' },
  });

  const setupReview = (
    start: () => Promise<Session>,
    animations = true,
    listed = [session()],
    config = defaultConfig(),
    view: () => Parameters<typeof reviewView>[0] = () => ({}),
  ) => {
    return setup(listed, {
      ...liveTerminals(),
      'config.get': () => ({ ...config, sessionLoadingAnimations: animations }),
      'reviews.repositories': () => [],
      'reviews.requested': () => ({
        pullRequests: [
          {
            ...review,
            url: 'https://github.com/acme/api/pull/9',
            headRefName: 'fix/cache',
            baseRefName: 'main',
            state: 'open',
            reviewRequested: true,
            repoPath: '/work/api',
          },
        ],
        incomplete: null,
      }),
      'overview.get': ({ sessionId }) =>
        overviewOf({ session: listed.find((item) => item.id === sessionId) ?? reviewed }),
      'reviews.start': start,
      'reviews.get': ({ sessionId }) => reviewView({ sessionId, ...view() }),
    });
  };

  const chooseReview = async (bridge: ReturnType<typeof setupReview>) => {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start a review' }));
    await user.click(screen.getByText('Requested from you'));
    await screen.findByRole('option', { name: /#9 Fix the cache/ });
    expect(screen.queryByText('Preparing the session')).not.toBeInTheDocument();
    await user.keyboard('{Enter}{Enter}');
    expect(callsOf(bridge.request, 'reviews.start')).toEqual([
      ['reviews.start', { repo: '/work/api', number: 9 }],
    ]);
    return { user, ...bridge };
  };

  const pickReview = (...args: Parameters<typeof setupReview>) =>
    chooseReview(setupReview(...args));

  it('returns from Navigation to the selected review page', async () => {
    localStorage.setItem('sessionhub.lastSession', reviewed.id);
    setupReview(async () => reviewed, false, [reviewed]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Reviews' }));
    const others = await screen.findByRole('tab', { name: 'Everyone else' });
    await user.click(others);
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(screen.getByRole('tab', { name: 'Navigation' })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(others).toHaveFocus();
  });

  it('returns to Your review after opening a whole PR concern in Reviews', async () => {
    localStorage.setItem('sessionhub.lastSession', reviewed.id);
    stubScrollIntoView();
    const text = 'Move the retry to the queue.';
    const thread = hostThread();
    setupReview(
      async () => reviewed,
      false,
      [reviewed],
      undefined,
      () => ({
        hostThreads: [thread],
        concerns: [
          { id: thread.id, kind: 'thread', group: 'needs_you' },
          { id: 'P1', kind: 'point', group: 'needs_you' },
        ],
        points: [{ id: 'P1', commentId: 'IC_1', text, quote: text, by: 'agent', since: [] }],
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await user.click(await screen.findByRole('tab', { name: /Your review/ }));
    const file = screen.getByRole('button', { name: /retry.go · line 20/ });
    await user.click(file);
    expect(file).toHaveAttribute('aria-current', 'true');
    const concern = screen.getByRole('button', { name: /Whole pull request.*Move the retry/ });
    await user.click(concern);
    await screen.findByRole('tab', { name: /Reviews/, selected: true });
    press({ key: 'Backspace', code: 'Backspace', shiftKey: true });
    await screen.findByRole('tab', { name: /Your review/, selected: true });
    await waitFor(() => expect(concern).toHaveFocus());
    expect(file).toHaveAttribute('aria-current', 'true');
  });

  it('clears the current concern when Back restores another file', async () => {
    localStorage.setItem('sessionhub.lastSession', reviewed.id);
    stubScrollIntoView();
    const other = hostThread({ path: 'backoff.go', line: 5 });
    setupReview(
      async () => reviewed,
      false,
      [reviewed],
      undefined,
      () => ({
        ...concerns([other, 'needs_you']),
        workspace: workspace({
          changes: [change([changeFile(), changeFile({ path: 'backoff.go' })])],
        }),
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await user.click(await screen.findByRole('tab', { name: /Your review/ }));
    const concern = screen.getByRole('button', { name: /backoff.go · line 5/ });
    await user.click(concern);
    expect(concern).toHaveAttribute('aria-current', 'true');
    press({ key: 'Backspace', code: 'Backspace', shiftKey: true });
    await waitFor(() => expect(concern).not.toHaveAttribute('aria-current', 'true'));
  });

  it('leaves new comments unseen while the start of another review covers them', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const current = session({ review: { ...review, number: 7, title: 'Another change' } });
    let newComments: string[] = [];
    const bridge = setupReview(
      () => new Promise(() => {}),
      true,
      [current],
      undefined,
      () => ({
        newComments,
        host: { viewer: 'owner', reviews: [], sentReviews: [], comments: [hostComment()] },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Reviews' }));
    await user.click(await screen.findByRole('tab', { name: 'Everyone else' }));
    await chooseReview(bridge);
    await screen.findByText('Preparing the session');
    newComments = ['IC_1'];
    const reads = () => callsOf(bridge.request, 'reviews.get').length;
    const before = reads();
    await act(() => bridge.client.invalidateQueries());
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(callsOf(bridge.request, 'reviews.markSeen')).toEqual([]);
  });

  it('reveals Your review from Reviews even after minimizing the panel', async () => {
    localStorage.setItem('sessionhub.lastSession', reviewed.id);
    setupReview(async () => reviewed, false, [reviewed]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Reviews' }));
    await user.click(await screen.findByRole('button', { name: 'Minimize session panel' }));
    await user.click(await screen.findByRole('button', { name: 'Write a review' }));
    expect(await screen.findByRole('tab', { name: 'Changes', selected: true })).toBeVisible();
    expect(await screen.findByRole('tab', { name: 'Your review', selected: true })).toBeVisible();
    expect(screen.getByRole('button', { name: /^Overall comment/ })).toBeVisible();
  });

  it.each(['reopening the same PR', 'a failed start'])(
    'preserves unsent review text after %s',
    async (outcome) => {
      const pending = Promise.withResolvers<Session>();
      const current =
        outcome === 'reopening the same PR'
          ? reviewed
          : session({ review: { ...review, number: 7, title: 'Another change' } });
      const bridge = setupReview(() => pending.promise, true, [current]);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: 'Changes' }));
      await user.click(await screen.findByRole('tab', { name: 'Your review' }));
      await user.click(await screen.findByRole('button', { name: /^Overall comment/ }));
      await user.type(screen.getByRole('textbox', { name: 'Overall comment' }), 'My draft');
      expect(screen.getByRole('textbox', { name: 'Overall comment' })).toHaveValue('My draft');
      await chooseReview(bridge);
      await screen.findByText('Preparing the session');
      if (outcome === 'reopening the same PR') {
        await act(async () => pending.resolve(reviewed));
        await screen.findByText('Session ready');
        await screen.findByRole('tab', { name: 'Overview', selected: true }, { timeout: 2500 });
        await user.click(screen.getByRole('tab', { name: 'Changes' }));
      } else {
        await act(async () => pending.reject(new Error('Could not fetch #9')));
        await user.click(
          within(await screen.findByRole('alert')).getByRole('button', { name: 'Close' }),
        );
      }
      expect(
        await screen.findByRole('textbox', { name: 'Overall comment' }, { timeout: 2500 }),
      ).toHaveValue('My draft');
    },
  );

  it.each([
    ['t', 'a new'],
    ['{Escape}', 'an existing'],
    ['{Control>}1{/Control}', 'an existing'],
  ])(
    'opens the terminal with %s during the finale of %s review from Overview',
    async (key, kind) => {
      const pending = Promise.withResolvers<Session>();
      const bridge = setupReview(
        () => pending.promise,
        true,
        [kind === 'an existing' ? reviewed : session()],
        configWithSingleKeys(),
      );
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: 'Overview' }));
      await chooseReview(bridge);
      await act(async () => pending.resolve(reviewed));
      await screen.findByText('Session ready');
      await user.keyboard(key);
      expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeVisible();
      expect(await agentTextarea()).toHaveFocus();
    },
  );

  it('opens Overview again when picking the current review from Terminal', async () => {
    const bridge = setupReview(async () => reviewed, false, [reviewed]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Terminal' }));
    await agentTextarea();
    await chooseReview(bridge);
    expect(await screen.findByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  });

  it('focuses Overview for the reopened review after a second launcher closes', async () => {
    const pending = Promise.withResolvers<Session>();
    const bridge = setupReview(() => pending.promise, true, [reviewed]);
    const { user } = await chooseReview(bridge);
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    const launcher = await screen.findByRole('dialog', { name: 'Open a repo' });
    await act(async () => pending.resolve(reviewed));
    await screen.findByText('Session ready');
    await screen.findByRole('tab', { name: 'Overview', selected: true }, { timeout: 2000 });
    expect(launcher).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    const summary = await screen.findByRole('region', { name: 'Summary' });
    await waitFor(() => expect(summary.closest('[data-main-scroller]')).toHaveFocus());
  });

  it('restores terminal focus after closing a failed review start', async () => {
    const pending = Promise.withResolvers<Session>();
    const bridge = setupReview(() => pending.promise);
    const original = await agentTextarea();
    const { user } = await chooseReview(bridge);
    await act(async () => pending.reject(new Error('Could not fetch #9')));
    await user.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Close' }),
    );
    expect(original).toHaveFocus();
  });

  it('keeps the previous session panel out of Back history for a ready review', async () => {
    const pending = Promise.withResolvers<Session>();
    const bridge = setupReview(() => pending.promise);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Minimize session panel' }));
    await chooseReview(bridge);
    await act(async () => pending.resolve(reviewed));
    await screen.findByText('Session ready');
    await user.click(screen.getByRole('button', { name: /Add retries/ }));
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    expect(await screen.findByRole('tab', { name: 'Changes' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Minimize session panel' })).toBeVisible();
  });

  it('animates a review after selection and opens it before the daemon sends a list update', async () => {
    const pending = Promise.withResolvers<Session>();
    await pickReview(() => pending.promise);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('status')).toHaveTextContent('Preparing the session');
    expect(main.getByRole('img', { name: 'Sessionhub' })).toBeVisible();
    const reviews = within(screen.getByRole('list', { name: 'Reviews' }));
    expect(reviews.getByRole('button', { name: /#9 Fix the cache.*Starting/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await act(async () => pending.resolve(reviewed));
    expect(await screen.findByText('Session ready')).toBeVisible();
    expect(await screen.findByRole('tab', { name: 'Changes' }, { timeout: 2500 })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
    const summary = await screen.findByRole('region', { name: 'Summary' });
    await waitFor(() => expect(summary.closest('[data-main-scroller]')).toHaveFocus());
    expect(reviews.getAllByText('#9 Fix the cache')).toHaveLength(1);
  });

  it.each(['acme/api', 'acme/old-api'])(
    'shows only one row while opening an existing review from %s',
    async (slug) => {
      const pending = Promise.withResolvers<Session>();
      await pickReview(() => pending.promise, true, [
        session(),
        { ...reviewed, review: { ...review, slug } },
      ]);
      const reviews = within(screen.getByRole('list', { name: 'Reviews' }));
      expect(reviews.getAllByText('#9 Fix the cache')).toHaveLength(1);
      expect(reviews.getByRole('button')).toHaveAttribute('aria-current', 'true');
      await act(async () => pending.resolve(reviewed));
      expect(await screen.findByText('Session ready')).toBeVisible();
      expect(reviews.getAllByText('#9 Fix the cache')).toHaveLength(1);
    },
  );

  it('skips the hidden review row when switching sessions during startup', async () => {
    const { user } = await pickReview(() => new Promise(() => {}), true, [session(), reviewed]);
    await user.keyboard('{Control>}{Shift>}{Tab}{/Shift}');
    const row = screen.getByRole('button', { name: /Add retries/ });
    expect(row).toHaveAttribute('data-switch-target', 'true');
    await user.keyboard('{/Control}');
    expect(row).toHaveAttribute('aria-current', 'true');
  });

  it('keeps the session selected while a review starts in the background', async () => {
    const pending = Promise.withResolvers<Session>();
    const { user } = await pickReview(() => pending.promise);
    await user.click(screen.getByRole('button', { name: /Add retries/ }));
    await act(async () => pending.resolve(reviewed));
    const row = await screen.findByRole('button', { name: /#9 Fix the cache.*Idle/i });
    expect(screen.getByRole('heading', { name: 'Add retries' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeVisible();
    await user.click(row);
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  });

  it('retries the same review and skips the finale when animations are off', async () => {
    const start = vi
      .fn<() => Promise<Session>>()
      .mockRejectedValueOnce(new Error('Could not fetch #9'))
      .mockResolvedValueOnce(reviewed);
    const { user, request } = await pickReview(start, false);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not fetch #9');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('tab', { name: 'Changes' }, { timeout: 700 })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
    expect(callsOf(request, 'reviews.start')).toEqual([
      ['reviews.start', { repo: '/work/api', number: 9 }],
      ['reviews.start', { repo: '/work/api', number: 9 }],
    ]);
    expect(callsOf(request, 'sessions.create')).toEqual([]);
  });

  it('shows the octopus while the daemon prepares the session', async () => {
    startSetup(() => new Promise(() => {}));
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'widgets-api' })).toBeInTheDocument();
    const status = within(screen.getByRole('main')).getByRole('status');
    expect(status).toHaveTextContent('Preparing the session');
    expect(within(status).getByRole('img', { name: 'Sessionhub' })).toBeVisible();
    const sidebar = within(screen.getByRole('navigation', { name: 'Sessions' }));
    const row = sidebar.getByText('widgets-api').closest('button');
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(row).toHaveTextContent('Starting');
  });

  it('finishes the logo animation before opening the new session', async () => {
    let finish = (_: Session) => {};
    const { refresh, request } = startSetup(() => new Promise((resolve) => (finish = resolve)));
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await act(async () => finish(session({ id: 's9', title: 'widgets-api', state: 'starting' })));
    await refresh();
    expect(await screen.findByText('Session ready')).toBeInTheDocument();
    expect(localStorage.getItem('sessionhub.lastSession')).toBe('s9');
    expect(screen.queryByRole('tab', { name: 'Terminal' })).not.toBeInTheDocument();
    await expectTerminal(request, 2000);
    expect(screen.queryByText('Session ready')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'widgets-api' })).toBeInTheDocument();
    const sidebar = within(screen.getByRole('navigation', { name: 'Sessions' }));
    expect(sidebar.getAllByText('widgets-api')).toHaveLength(1);
  });

  it.each([
    ['typing', 'git status{Shift}'],
    ['resetting the sidebar width', '{Enter}'],
    ['holding Right on the divider', '{ArrowRight>}'],
    ['holding Down on the divider', '{ArrowDown>}'],
  ])('keeps the zone ring hidden when %s before automatic terminal focus', async (action, keys) => {
    const { refresh, request } = startSetup(async () =>
      session({ id: 's9', title: 'widgets-api' }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Open a repo/ }));
    await user.click(await screen.findByRole('option', { name: /widgets-api/ }));
    await refresh();
    await screen.findByText('Session ready');
    if (action !== 'typing')
      await user.click(screen.getByRole('separator', { name: 'Sidebar width' }));
    await user.keyboard(keys);
    await expectTerminal(request, 2000);
    expect(zoneRing()).toHaveLength(0);
  });

  it('keeps the session the owner chose during the logo animation', async () => {
    const { refresh } = startSetup(async () => session({ id: 's9', title: 'widgets-api' }));
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    await screen.findByText('Session ready');
    await userEvent.setup().click(screen.getByRole('button', { name: /Add retries/ }));
    expect(screen.queryByText('Session ready')).not.toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 1100)));
    expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
  });

  it.each(['{Alt>}{ArrowUp}{/Alt}', '{Control>}{Shift>}{Tab}{/Shift}{/Control}'])(
    'switches from the ready session during the finale with %s',
    async (keys) => {
      const { refresh } = startSetup(async () => session({ id: 's9', title: 'widgets-api' }));
      await screen.findByRole('heading', { name: 'Add retries' });
      await launch();
      await refresh();
      await screen.findByText('Session ready');
      await userEvent.setup().keyboard(keys);
      expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
    },
  );

  it('stops the ready session when Alt+S interrupts the finale', async () => {
    const { refresh, request } = startSetup(async () =>
      session({ id: 's9', title: 'widgets-api' }),
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    await screen.findByText('Session ready');
    press({ code: 'KeyS', key: 's', altKey: true });
    expect(request).toHaveBeenCalledWith('sessions.stop', { sessionId: 's9' });
    expect(screen.queryByText('Session ready')).not.toBeInTheDocument();
  });

  it('renames the ready session from its focused sidebar row during the finale', async () => {
    const { refresh } = startSetup(
      async () => session({ id: 's9', title: 'widgets-api' }),
      configWithSingleKeys(),
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    await screen.findByText('Session ready');
    act(() => screen.getByRole('button', { name: /widgets-api/, current: true }).focus());
    press({ code: 'KeyR', key: 'r' });
    const title = screen.getByRole('textbox', { name: 'Session title' });
    expect(title).toHaveFocus();
    await waitFor(() =>
      expect(document.querySelector('.xterm-helper-textarea')).toBeInTheDocument(),
    );
    expect(title).toHaveFocus();
  });

  it('keeps focus on another sidebar row when the animation finishes', async () => {
    const { refresh } = startSetup(async () => session({ id: 's9', title: 'widgets-api' }));
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    await screen.findByText('Session ready');
    const row = screen.getByRole('button', { name: /Add retries/ });
    act(() => row.focus());
    await screen.findByRole('tab', { name: 'Terminal' }, { timeout: 2000 });
    await agentTextarea();
    expect(row).toHaveFocus();
    await userEvent.setup().keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Add retries' })).toBeVisible();
  });

  it('shows one row for a launch whose session is listed before the create answer', async () => {
    let answer!: (made: Session) => void;
    const { client, request } = startSetup(
      () => new Promise<Session>((resolve) => (answer = resolve)),
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    const sidebar = within(screen.getByRole('navigation', { name: 'Sessions' }));
    // The other session names the folder in its second line, together with its state.
    const rows = () => sidebar.getAllByText('widgets-api').map((name) => name.closest('button')!);
    expect(rows()).toHaveLength(1);
    const { startId } = callsOf(request, 'sessions.create')[0]![1] as { startId: string };
    const made = session({ id: 's9', title: 'widgets-api', state: 'idle' });
    act(() =>
      client.setQueryData<Session[]>(keys.sessions, (list = []) => [
        ...list.map((item) => ({ ...item, title: 'Add more retries' })),
        { ...made, startId },
      ]),
    );
    // The new title shows that the sidebar drew this list.
    await sidebar.findByText('Add more retries');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('Starting');
    await act(async () => answer(made));
    await waitFor(() => expect(rows()[0]).toHaveTextContent('Idle'));
    expect(rows()).toHaveLength(1);
  });

  it('shows one row for a launch that failed after the daemon stored its session', async () => {
    let failed = false;
    const { client, request, refresh } = startSetup(async () => {
      if (failed) return session({ id: 's9', title: 'widgets-api', state: 'idle' });
      failed = true;
      throw new RpcError('cannot open a terminal', 'launch_failed');
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    const sidebar = within(screen.getByRole('navigation', { name: 'Sessions' }));
    const { startId } = callsOf(request, 'sessions.create')[0]![1] as { startId: string };
    act(() =>
      client.setQueryData<Session[]>(keys.sessions, (list = []) => [
        ...list.map((item) => ({ ...item, title: 'Add more retries' })),
        { ...session({ id: 's8', title: 'widgets-api', state: 'ended' }), startId },
        session({ id: 's7', title: 'Older work', state: 'ended' }),
      ]),
    );
    await sidebar.findByText('Add more retries');
    const user = userEvent.setup();
    await user.click(sidebar.getByRole('button', { name: /^Ended \d+$/ }));
    await sidebar.findByText('Older work');
    const rows = sidebar.getAllByText('widgets-api').map((name) => name.closest('button'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Could not start');
    expect(screen.getByRole('alert')).toHaveTextContent('cannot open a terminal');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await refresh();
    expect(await screen.findByText('Session ready')).toBeVisible();
    expect(sidebar.queryByText(/Could not start/)).not.toBeInTheDocument();
  });

  it('keeps focus on a pending launch when a second session opens', async () => {
    let first = true;
    const { refresh, client } = startSetup(async () => {
      if (!first) return session({ id: 's9', title: 'widgets-api' });
      first = false;
      return new Promise<Session>(() => {});
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await launch();
    await refresh();
    await screen.findByText('Session ready');
    const sidebar = within(screen.getByRole('navigation', { name: 'Sessions' }));
    const pending = sidebar.getByRole('button', { name: /widgets-api.*Starting/ });
    act(() => pending.focus());
    await screen.findByRole('tab', { name: 'Terminal' }, { timeout: 2000 });
    await agentTextarea();
    expect(pending).toHaveFocus();
    await userEvent.setup().keyboard('{Escape}');
    const original = await agentTextarea();
    expect(original).toHaveFocus();
    act(() => {
      client.setQueryData(keys.terminals('s9'), [terminal({ sessionId: 's9', id: 'reopened' })]);
    });
    await waitFor(() => expect(original).not.toBeInTheDocument());
    expect(await agentTextarea()).toHaveFocus();
  });

  it('focuses the terminal after closing a launcher opened during the finale', async () => {
    const { refresh, request } = startSetup(async () =>
      session({ id: 's9', title: 'widgets-api' }),
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    await screen.findByText('Session ready');
    const user = userEvent.setup();
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    await screen.findByRole('dialog', { name: 'Open a repo' });
    await agentTextarea();
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    await expectTerminal(request);
  });

  it.each(['t', '{Escape}', '{Control>}1{/Control}'])(
    'returns from another sidebar row to the ready terminal with %s',
    async (key) => {
      vi.mocked(Math.random).mockReturnValue(0);
      const { refresh, request } = startSetup(
        async () => session({ id: 's9', title: 'widgets-api' }),
        configWithSingleKeys(),
      );
      await screen.findByRole('heading', { name: 'Add retries' });
      await launch();
      await refresh();
      await screen.findByText('Session ready');
      act(() => screen.getByRole('button', { name: /Add retries/ }).focus());
      await userEvent.setup().keyboard(key);
      await expectTerminal(request);
    },
  );

  it.each(['before', 'during'])(
    'shows Reopen when the session ends %s the finale',
    async (when) => {
      vi.mocked(Math.random).mockReturnValue(0);
      const live = session({ id: 's9', title: 'widgets-api' });
      const ended = { ...live, state: 'ended' as const };
      const { refresh, client } = startSetup(async () => (when === 'before' ? ended : live));
      await screen.findByRole('heading', { name: 'Add retries' });
      await launch();
      await refresh();
      if (when === 'during') {
        await screen.findByText('Session ready');
        act(() => {
          client.setQueryData(keys.sessions, [session({ id: 's1' }), ended]);
        });
      }
      expect(await screen.findByRole('button', { name: 'Reopen' })).toBeVisible();
      expect(screen.queryByText('Session ready')).not.toBeInTheDocument();
    },
  );

  it('opens and focuses Overview when its shortcut interrupts the finale', async () => {
    const { refresh } = startSetup(async () => session({ id: 's9', title: 'widgets-api' }));
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    await screen.findByText('Session ready');
    await userEvent.setup().keyboard('{Control>}2{/Control}');
    const summary = await screen.findByRole('region', { name: 'Summary' }, { timeout: 2000 });
    await waitFor(() => expect(summary.closest('[data-main-scroller]')).toHaveFocus());
  });

  it('opens a notification after a launcher closes over a newly ready ordinary session', async () => {
    const start = Promise.withResolvers<Session>();
    const { refresh, alerts } = startSetup(() => start.promise);
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    const launcher = await screen.findByRole('dialog', { name: 'Open a repo' });
    act(() => alerts.open({ kind: 'session', sessionId: 's1' }, 'question'));
    await act(async () => start.resolve(session({ id: 's9', title: 'widgets-api' })));
    await refresh();
    await screen.findByRole('tab', { name: 'Terminal', selected: true }, { timeout: 2000 });
    expect(screen.getByRole('heading', { name: 'widgets-api' })).toBeVisible();
    expect(launcher).toContainElement(document.activeElement as HTMLElement);
    await userEvent.setup().keyboard('{Escape}');
    expect(await screen.findByRole('heading', { name: 'Add retries' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  });

  it('opens a notification after a launcher closes over a newly ready review', async () => {
    const start = Promise.withResolvers<Session>();
    const { user, alerts } = await pickReview(() => start.promise, false, [session({ id: 's1' })]);
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    const launcher = await screen.findByRole('dialog', { name: 'Open a repo' });
    act(() => alerts.open({ kind: 'session', sessionId: 's1' }, 'question'));
    await act(async () => start.resolve(reviewed));
    await screen.findByRole('tab', { name: 'Overview', selected: true });
    expect(screen.getByRole('heading', { name: reviewed.title })).toBeVisible();
    expect(launcher).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('heading', { name: 'Add retries' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  });

  it('keeps a notification clicked before a review opens on Overview', async () => {
    const start = Promise.withResolvers<Session>();
    const { client, alerts } = await pickReview(() => start.promise, false);
    const refresh = Promise.withResolvers<Session[]>();
    const loading = client.fetchQuery({
      queryKey: keys.sessions,
      queryFn: () => refresh.promise,
      staleTime: 0,
    });
    await waitFor(() => expect(client.isFetching({ queryKey: keys.sessions })).toBe(1));
    act(() => alerts.open({ kind: 'session', sessionId: 's1' }, 'question'));
    await act(async () => start.resolve(reviewed));
    await screen.findByRole('tab', { name: 'Overview', selected: true });
    await act(async () => {
      refresh.resolve([session({ id: 's1' }), reviewed]);
      await loading;
    });
    expect(await screen.findByRole('heading', { name: 'Add retries' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  });

  it('keeps a notification that waits for a refresh across the finale', async () => {
    const made = session({ id: 's9', title: 'widgets-api' });
    const { refresh, client, alerts } = startSetup(async () => made);
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    await screen.findByText('Session ready');
    const pending = Promise.withResolvers<Session[]>();
    const loading = client.fetchQuery({
      queryKey: keys.sessions,
      queryFn: () => pending.promise,
      staleTime: 0,
    });
    await waitFor(() => expect(client.isFetching({ queryKey: keys.sessions })).toBe(1));
    act(() => alerts.open({ kind: 'session', sessionId: 's1' }, 'question'));
    await screen.findByRole('tab', { name: 'Terminal' }, { timeout: 2000 });
    expect(screen.getByRole('heading', { name: 'widgets-api' })).toBeInTheDocument();
    await act(async () => {
      pending.resolve([session({ id: 's1', title: 'Add retries' }), made]);
      await loading;
    });
    expect(await screen.findByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  });

  it('plays the USB surprise on a fast launch and then opens the terminal', async () => {
    vi.mocked(Math.random).mockReturnValue(0);
    const { refresh, request } = startSetup(async () =>
      session({ id: 's9', title: 'widgets-api' }),
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    expect(await screen.findByRole('img', { name: /Sessionhub.*USB/i })).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'Terminal' })).not.toBeInTheDocument();
    await expectTerminal(request, 6500);
    expect(screen.queryByRole('img', { name: /Sessionhub.*USB/i })).not.toBeInTheDocument();
  }, 8000);

  it('skips animation when an older daemon cannot save the preference', async () => {
    const config = defaultConfig();
    Reflect.deleteProperty(config, 'sessionLoadingAnimations');
    const { refresh } = startSetup(async () => session({ id: 's9', title: 'widgets-api' }), config);
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    const status = within(screen.getByRole('main')).getByRole('status');
    expect(status.querySelector('canvas')).toBeNull();
    await refresh();
    await waitFor(() => expect(status).not.toBeInTheDocument(), { timeout: 700 });
    expect(screen.getByRole('tab', { name: 'Terminal' })).toBeInTheDocument();
  });

  it.each([0, 0.5])('skips all loading animations when disabled for a roll of %s', async (roll) => {
    vi.mocked(Math.random).mockReturnValue(roll);
    const { refresh, request } = startSetup(
      async () => session({ id: 's9', title: 'widgets-api' }),
      {
        ...defaultConfig(),
        sessionLoadingAnimations: false,
      },
    );
    await screen.findByRole('heading', { name: 'Add retries' });
    const sidebar = within(screen.getByRole('navigation', { name: 'Sessions' }));
    act(() => sidebar.getByRole('button', { name: /Add retries/ }).focus());
    await launch();
    const status = within(screen.getByRole('main')).getByRole('status');
    expect(status).toHaveTextContent('Preparing the session');
    expect(within(status).getByRole('img', { name: 'Sessionhub' })).toBeVisible();
    expect(status.querySelector('canvas')).toBeNull();
    await refresh();
    await waitFor(() => expect(status).not.toBeInTheDocument(), { timeout: 700 });
    await expectTerminal(request);
  });

  it.each([0, 0.5])('skips the finale with reduced motion for a roll of %s', async (roll) => {
    vi.mocked(Math.random).mockReturnValue(roll);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const { refresh } = startSetup(async () => session({ id: 's9', title: 'widgets-api' }));
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await refresh();
    await waitFor(() =>
      expect(screen.queryByText('Preparing the session')).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('tab', { name: 'Terminal' })).toBeInTheDocument();
  });

  it('leaves the open session alone when the owner moved to it before the start ended', async () => {
    let finish = (_: Session) => {};
    const { refresh } = startSetup(() => new Promise((resolve) => (finish = resolve)));
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    await userEvent.setup().click(screen.getByRole('button', { name: /Add retries/ }));
    await act(async () => finish(session({ id: 's9', title: 'widgets-api', state: 'starting' })));
    await refresh();
    const sidebar = within(screen.getByRole('navigation', { name: 'Sessions' }));
    await waitFor(() => expect(sidebar.queryByText('Starting')).not.toBeInTheDocument());
    expect(sidebar.getByText('widgets-api')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
  });

  it('shows a failed worktree creation with a button that starts in the main checkout', async () => {
    const { request, refresh } = startSetup(async (params) => {
      if (params.inMainCheckout) return session({ id: 's9', title: 'widgets-api' });
      throw new RpcError('could not create a worktree: no commit', 'worktree_failed');
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'could not create a worktree: no commit',
    );
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Start in the main checkout' }));
    expect(request).toHaveBeenLastCalledWith('sessions.create', {
      startId: expect.any(String),
      cwd: '/work/widgets-api',
      agent: defaultConfig().defaultAgent,
      inMainCheckout: true,
    });
    await refresh();
    await screen.findByRole('tab', { name: 'Terminal' }, { timeout: 2000 });
  });

  it('keeps the main checkout after Start anyway on a Shift+Enter start', async () => {
    const { request } = startSetup(async (params) => {
      if (!('warnIfWorktreeInUse' in params)) return new Promise(() => {});
      throw new RpcError('"Login bug" already works in /work/widgets-api', 'worktree_in_use');
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch('{Shift>}{Enter}{/Shift}');
    expect(request).toHaveBeenCalledWith('sessions.create', {
      startId: expect.any(String),
      cwd: '/work/widgets-api',
      agent: defaultConfig().defaultAgent,
      inMainCheckout: true,
      warnIfWorktreeInUse: true,
    });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Start anyway' }));
    expect(request).toHaveBeenLastCalledWith('sessions.create', {
      startId: expect.any(String),
      cwd: '/work/widgets-api',
      agent: defaultConfig().defaultAgent,
      inMainCheckout: true,
    });
  });

  it('shows another failure without a retry, and Close drops the start', async () => {
    startSetup(async () => {
      throw new RpcError('no agent named fake', 'invalid');
    });
    await screen.findByRole('heading', { name: 'Add retries' });
    await launch();
    expect(await screen.findByRole('alert')).toHaveTextContent('no agent named fake');
    const main = within(screen.getByRole('main'));
    expect(main.queryByRole('button', { name: /^Start/ })).not.toBeInTheDocument();
    await userEvent.setup().click(main.getByRole('button', { name: 'Close' }));
    const sidebar = within(screen.getByRole('navigation', { name: 'Sessions' }));
    expect(sidebar.queryByText('widgets-api')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Add retries' })).toBeInTheDocument();
  });
});

describe('App prompt bar', () => {
  beforeEach(() => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  const withPrompts = (prompts = [{ name: 'Review loop', text: 'Run the review loop.' }]) =>
    setup([session({ state: 'idle' })], {
      ...liveTerminals(),
      'config.get': () => ({ ...defaultConfig(), prompts }),
      'overview.get': () => overviewOf(),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
      'sessions.sendPrompt': () => true,
    });
  const openBar = () => press({ code: 'KeyP', key: 'p', altKey: true });

  it('opens on Alt+P from the agent terminal, and Escape gives the focus back to it', async () => {
    withPrompts();
    const textarea = await agentTextarea();
    act(() => textarea.focus());
    openBar();
    const bar = await screen.findByRole('group', { name: 'Saved prompts' });
    expect(bar).toHaveFocus();
    fireEvent.keyDown(bar, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Saved prompts' })).toBeNull());
    expect(textarea).toHaveFocus();
  });

  it('keeps the arrows in the bar, and Alt+P in the bar closes it into the terminal', async () => {
    withPrompts([
      { name: 'Review loop', text: 'Run the review loop.' },
      { name: 'Ship it', text: 'Merge when clean.' },
    ]);
    const textarea = await agentTextarea();
    act(() => textarea.focus());
    openBar();
    const bar = await screen.findByRole('group', { name: 'Saved prompts' });
    await userEvent.keyboard('{ArrowRight}');
    expect(within(bar).getByRole('button', { name: /Ship it/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(bar).toHaveFocus();
    openBar();
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Saved prompts' })).toBeNull());
    expect(textarea).toHaveFocus();
  });

  it('is closed when the owner comes back from another session', async () => {
    setup([session({ state: 'idle' }), session({ id: 's2', title: 'Fix login', state: 'idle' })], {
      ...liveTerminals(),
      'config.get': () => ({
        ...defaultConfig(),
        prompts: [{ name: 'Review loop', text: 'Run the review loop.' }],
      }),
      'overview.get': () => overviewOf(),
      'git.get': () => ({ items: [], hosts: [], threads: [] }),
    });
    const textarea = await agentTextarea();
    act(() => textarea.focus());
    openBar();
    await screen.findByRole('group', { name: 'Saved prompts' });
    press({ code: 'ArrowDown', key: 'ArrowDown', altKey: true });
    await screen.findByRole('heading', { name: 'Fix login' });
    press({ code: 'ArrowUp', key: 'ArrowUp', altKey: true });
    await screen.findByRole('heading', { name: 'Add retries' });
    await agentTextarea();
    expect(screen.queryByRole('group', { name: 'Saved prompts' })).toBeNull();
  });

  it('opens from the header button and restores the zone ring after sending with Enter', async () => {
    const { request } = withPrompts();
    const agent = await agentTextarea();
    await userEvent.click(screen.getByRole('button', { name: 'Saved prompts' }));
    const bar = await screen.findByRole('group', { name: 'Saved prompts' });
    fireEvent.keyDown(bar, { key: 'Enter', code: 'Enter' });
    fireEvent.keyUp(bar, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Saved prompts' })).toBeNull());
    expect(agent).toHaveFocus();
    expect(zoneRing()).toHaveLength(1);
    expect(zoneRing()[0]).toContainElement(agent);
    expect(callsOf(request, 'sessions.sendPrompt')).toEqual([
      ['sessions.sendPrompt', { sessionId: 's1', text: 'Run the review loop.', submit: true }],
    ]);
  });

  it('opens the Prompts section of Settings from an empty bar', async () => {
    withPrompts([]);
    const textarea = await agentTextarea();
    act(() => textarea.focus());
    openBar();
    await userEvent.click(await screen.findByRole('button', { name: 'Add them in Settings' }));
    expect(await findTab('Prompts')).toHaveAttribute('aria-current', 'page');
    // Ctrl+, later opens Settings at its first section again.
    await userEvent.click(screen.getByRole('button', { name: 'Back to the session' }));
    await agentTextarea();
    press({ code: 'Comma', key: ',', ctrlKey: true });
    expect(await findTab('General')).toHaveAttribute('aria-current', 'page');
  });
});

describe('App project alerts', () => {
  /** Lets the page report what it shows, which it does in a timer. */
  const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  const about = (id: string, item: ProjectAlertItem, projectId = 'p1'): Notice => ({
    id,
    at: 1,
    title: 'Session export: something waits for you',
    body: '',
    read: false,
    source: { kind: 'project', projectId, item },
  });
  const decision: ProjectAlertItem = { kind: 'decision', decisionId: '002', revision: 1 };
  const answer: ProjectAlertItem = { kind: 'answer', decisionId: '001', commentId: '7' };
  const change: ProjectAlertItem = { kind: 'planChange', changeId: 'c1' };
  const loaded = () =>
    projectView({
      sessionIds: ['s1'],
      pending: [pendingChange({ id: 'c1', requestedBy: 's1' })],
      design: {
        ...emptyProjectDesign(),
        decisions: [
          projectDecision({
            comments: [
              {
                id: '6',
                memberId: 'owner',
                sessionId: null,
                at: 2,
                text: '@agent Is it safe?',
                revision: 1,
              },
              {
                id: '7',
                memberId: 'owner',
                sessionId: 's1',
                at: 3,
                text: 'Yes, it is safe.',
                revision: 1,
                replyTo: '6',
              },
            ],
          }),
          projectDecision({ id: '002', proposal: titled('Name the default') }),
          projectDecision({ id: '003', proposal: titled('Keep the old format') }),
        ],
      },
    });
  const titled = (title: string) => ({ ...projectDecision().proposal, title });
  const start = async (
    notices: Notice[] = [],
    handlers: Parameters<typeof installBridge>[0] = {},
  ) => {
    const app = setup([session({ id: 's1', title: 'Export API', projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': loaded,
      ...handlers,
    });
    await screen.findByRole('group', { name: 'Session export' });
    const show = (items: Notice[]) =>
      act(() => {
        for (const listener of app.alerts.inbox) listener(items);
      });
    show(notices);
    return { ...app, show, user: userEvent.setup() };
  };
  const row = () =>
    within(screen.getByRole('group', { name: 'Session export' })).getByRole('button', {
      name: /^Session export/,
    });
  const dot = () => screen.queryByRole('img', { name: 'Unread alert' });

  it('opens the decision of an alert, not another one that waits, and reads the alert', async () => {
    const notice = about('n1', decision);
    const { alerts } = await start([notice]);
    act(() => alerts.open(notice.source, 'n1'));
    expect(await screen.findByRole('heading', { name: 'Name the default' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: /^Decisions/, selected: true })).toBeVisible();
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['n1'], true]]));
  });

  it('opens the decision that a Done report names', async () => {
    const owner = session({
      id: 's1',
      title: 'Export API',
      projectId: 'p1',
      state: 'idle',
      done: {
        delivered: [],
        leftOut: [],
        projectReview: {
          projectId: 'p1',
          answers: [
            { item: 'Section "API"', answer: 'updated', note: 'Default', decisionId: '002' },
          ],
        },
        summary: 'Complete',
        at: 1,
        clearedAt: null,
      },
    });
    const { user } = await start([], {
      'sessions.list': () => [owner],
      'overview.get': () => overviewOf({ session: owner }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await screen.findByRole('button', { name: 'Decision 002 waits for you' }));
    expect(await screen.findByRole('heading', { name: 'Name the default' })).toHaveFocus();
  });

  it('opens the discussion at the answer of an alert', async () => {
    const notice = about('n1', answer);
    const { alerts } = await start([notice]);
    act(() => alerts.open(notice.source, 'n1'));
    const text = await screen.findByText('Yes, it is safe.');
    expect(document.activeElement).toContainElement(text);
    expect(document.activeElement).not.toHaveTextContent('Is it safe?');
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['n1'], true]]));
  });

  it('opens the plan change of an alert, also from another tab of the project', async () => {
    const notice = about('n1', change);
    const { alerts, user } = await start([notice]);
    await user.click(row());
    await user.click(await screen.findByRole('tab', { name: 'Design' }));
    act(() => alerts.open(notice.source, 'n1'));
    const waiting = await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    expect(waiting).toBeVisible();
    expect(waiting).toContainElement(document.activeElement as HTMLElement);
  });

  it('waits for the read that holds a decision from after the last read', async () => {
    const notice = about('n1', { kind: 'decision', decisionId: '004', revision: 1 });
    const fresh = Promise.withResolvers<ReturnType<typeof loaded>>();
    let first = true;
    const { alerts, client, user } = await start([], {
      'projects.get': () => (first ? loaded() : fresh.promise),
    });
    await user.click(row());
    await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    first = false;
    act(() => void client.invalidateQueries({ queryKey: keys.project('p1') }));
    act(() => alerts.open(notice.source, 'n1'));
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
    const view = loaded();
    view.design!.decisions.push(projectDecision({ id: '004', proposal: titled('Sign the file') }));
    await act(async () => fresh.resolve(view));
    expect(await screen.findByRole('heading', { name: 'Sign the file' })).toHaveFocus();
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['n1'], true]]));
  });

  it('opens the decision of an alert that arrives during the first read of the project', async () => {
    const notice = about('n1', { kind: 'decision', decisionId: '004', revision: 1 });
    const old = Promise.withResolvers<ReturnType<typeof loaded>>();
    const view = loaded();
    view.design!.decisions.push(projectDecision({ id: '004', proposal: titled('Sign the file') }));
    let first = true;
    const { alerts, client, user } = await start([notice], {
      'projects.get': () => {
        if (!first) return view;
        first = false;
        return old.promise;
      },
    });
    await user.click(row());
    act(() => invalidateTopic(client, 'projects'));
    act(() => alerts.open(notice.source, 'n1'));
    await act(async () => old.resolve(loaded()));
    expect(await screen.findByRole('heading', { name: 'Sign the file' })).toHaveFocus();
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['n1'], true]]));
  });

  it('drops a clicked alert that still waits for its read when the owner goes elsewhere', async () => {
    const notice = about('n1', { kind: 'decision', decisionId: '004', revision: 1 });
    const next = Promise.withResolvers<ReturnType<typeof loaded>>();
    let first = true;
    const { alerts, client, user } = await start([notice], {
      'projects.get': () => (first ? loaded() : next.promise),
    });
    await user.click(row());
    await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    first = false;
    act(() => invalidateTopic(client, 'projects'));
    act(() => alerts.open(notice.source, 'n1'));
    await settled();
    await user.click(screen.getByRole('tab', { name: 'Design' }));
    const view = loaded();
    view.design!.decisions.push(projectDecision({ id: '004', proposal: titled('Sign the file') }));
    await act(async () => next.resolve(view));
    await settled();
    expect(screen.getByRole('tab', { name: 'Design', selected: true })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('opens the decision of an alert when Decisions was empty until then', async () => {
    const notice = about('n1', decision);
    const next = Promise.withResolvers<ReturnType<typeof loaded>>();
    let first = true;
    const { alerts, client, user } = await start([notice], {
      'projects.get': () =>
        first ? projectView({ sessionIds: ['s1'], design: emptyProjectDesign() }) : next.promise,
    });
    await user.click(row());
    await user.click(await screen.findByRole('tab', { name: /^Decisions/ }));
    first = false;
    act(() => invalidateTopic(client, 'projects'));
    act(() => alerts.open(notice.source, 'n1'));
    await settled();
    await act(async () => next.resolve(loaded()));
    expect(await screen.findByRole('heading', { name: 'Name the default' })).toHaveFocus();
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['n1'], true]]));
  });

  it('opens the project when the plan change of an alert is over', async () => {
    const notice = about('n1', { kind: 'planChange', changeId: 'gone' });
    const { alerts } = await start([notice]);
    act(() => alerts.open(notice.source, 'n1'));
    expect(await screen.findByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['n1'], true]]));
  });

  it('leaves the alert unread when the project does not load or no longer exists', async () => {
    const { alerts } = await start([], {
      'projects.get': () => {
        throw new Error('Cannot load the project');
      },
    });
    act(() => alerts.open(about('n1', change).source, 'n1'));
    await screen.findByText('Cannot load the project');
    act(() => alerts.open(about('n2', change, 'gone').source, 'n2'));
    expect(await screen.findByText(/This project is unavailable/)).toBeVisible();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('leaves the alert unread while an error hides the project', async () => {
    let broken = false;
    const { alerts, client, user } = await start([], {
      'projects.get': () => {
        if (broken) throw new Error('Cannot load the project');
        return loaded();
      },
    });
    await user.click(row());
    await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    broken = true;
    await act(() => client.invalidateQueries({ queryKey: keys.project('p1') }));
    await screen.findByText('Cannot load the project');
    act(() => alerts.open(about('n1', change).source, 'n1'));
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
    broken = false;
    await act(() => client.invalidateQueries({ queryKey: keys.project('p1') }));
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['n1'], true]]));
  });

  it('leaves an alert unread that arrives between a failed read and the next one', async () => {
    let broken = false;
    const { alerts, client, show, user } = await start([], {
      'projects.get': () => {
        if (broken) throw new Error('Cannot load the project');
        return loaded();
      },
    });
    await user.click(row());
    await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    await settled();
    broken = true;
    await act(() => client.invalidateQueries({ queryKey: keys.project('p1') }));
    await screen.findByText('Cannot load the project');
    show([about('n1', change)]);
    broken = false;
    await act(() => client.invalidateQueries({ queryKey: keys.project('p1') }));
    await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('reads an alert once the project loads, when the owner opened it during an error', async () => {
    let broken = true;
    const { alerts, client, user } = await start([about('n1', change)], {
      'projects.get': () => {
        if (broken) throw new Error('Cannot load the project');
        return loaded();
      },
    });
    await user.click(row());
    await screen.findByText('Cannot load the project');
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
    broken = false;
    await act(() => client.invalidateQueries({ queryKey: keys.project('p1') }));
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['n1'], true]]));
  });

  it('leaves the alert of a plan change unread when Back returns to another tab', async () => {
    const { alerts, show, user } = await start();
    await user.click(row());
    await user.click(await screen.findByRole('button', { name: /Decision 002/ }));
    await user.click(screen.getByRole('button', { name: /Export API/ }));
    await screen.findByRole('heading', { name: 'Export API' });
    show([about('n1', change)]);
    press({ key: 'Backspace', code: 'Backspace', shiftKey: true });
    expect(await screen.findByRole('heading', { name: 'Name the default' })).toBeVisible();
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('goes back to the page from before the alert', async () => {
    const { alerts } = await start();
    await screen.findByRole('heading', { name: 'Export API' });
    act(() => alerts.open(about('n1', decision).source, 'n1'));
    await screen.findByRole('heading', { name: 'Name the default' });
    press({ key: 'Backspace', code: 'Backspace', shiftKey: true });
    expect(await screen.findByRole('heading', { name: 'Export API' })).toBeVisible();
  });

  it('marks the project row until the alerts of the project are read', async () => {
    const { show } = await start([about('n1', decision, 'p2')]);
    expect(dot()).toBeNull();
    show([about('n1', decision)]);
    expect(dot()).toBeInTheDocument();
    show([{ ...about('n1', decision), read: true }]);
    expect(dot()).toBeNull();
  });

  it('reads the alerts of what the owner opens from the project page, and no others', async () => {
    const { alerts, user } = await start([
      about('change', change),
      about('decision', decision),
      about('newer', { kind: 'decision', decisionId: '002', revision: 2 }),
      about('answer', answer),
      about('elsewhere', decision, 'p2'),
    ]);
    await user.click(row());
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['change'], true]]));
    await user.click(screen.getByRole('button', { name: /Decision 002/ }));
    await waitFor(() => expect(alerts.mark.mock.calls.slice(1)).toEqual([[['decision'], true]]));
  });

  /** Opens the project again on the data of its first read, while the next read runs. */
  const reopened = async (notices: Notice[]) => {
    const next = Promise.withResolvers<ReturnType<typeof loaded>>();
    let first = true;
    const app = await start([], { 'projects.get': () => (first ? loaded() : next.promise) });
    await app.user.click(row());
    await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    await app.user.click(screen.getByRole('button', { name: /Export API/ }));
    await screen.findByRole('heading', { name: 'Export API' });
    first = false;
    act(() => void app.client.invalidateQueries({ queryKey: keys.project('p1') }));
    app.show(notices);
    await app.user.click(row());
    await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    await settled();
    return { ...app, next };
  };
  const newChange: ProjectAlertItem = { kind: 'planChange', changeId: 'c2' };

  it('reads the alert of a new plan change only once the page shows that change', async () => {
    const { alerts, next, show } = await reopened([about('old', change), about('new', newChange)]);
    expect(alerts.mark.mock.calls).toEqual([[['old'], true]]);
    show([about('new', newChange), about('later', { kind: 'planChange', changeId: 'c3' })]);
    const view = loaded();
    for (const id of ['c2', 'c3']) view.pending.push(pendingChange({ id, requestedBy: 's1' }));
    await act(async () => next.resolve(view));
    await settled();
    expect(alerts.mark.mock.calls.slice(1)).toEqual([[['new'], true]]);
  });

  it('leaves the alert of a new plan change unread when the read of that change fails', async () => {
    const { alerts, next } = await reopened([about('new', newChange)]);
    await act(async () => next.reject(new Error('Cannot load the project')));
    await screen.findByText('Cannot load the project');
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
  });

  it('reads the alert of an answer only once the discussion shows that answer', async () => {
    const reply: ProjectAlertItem = { kind: 'answer', decisionId: '002', commentId: '8' };
    const { alerts, next, user } = await reopened([about('new', reply)]);
    await user.click(screen.getByRole('button', { name: /Decision 002/ }));
    await screen.findByRole('heading', { name: 'Name the default' });
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
    const view = loaded();
    view.design!.decisions[1]!.comments = [
      { id: '8', memberId: 'owner', sessionId: 's1', at: 4, text: 'It is short.', revision: 1 },
    ];
    await act(async () => next.resolve(view));
    await screen.findByText('It is short.');
    await waitFor(() => expect(alerts.mark.mock.calls).toEqual([[['new'], true]]));
  });

  it('leaves an alert unread that arrives while its place shows', async () => {
    const { alerts, show, user } = await start();
    await user.click(row());
    await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    await settled();
    show([about('n1', change)]);
    await settled();
    expect(alerts.mark).not.toHaveBeenCalled();
    expect(dot()).toBeInTheDocument();
  });

  it('tells the main process which project it shows', async () => {
    const { alerts, user } = await start();
    expect(alerts.setShownProject).toHaveBeenLastCalledWith(null);
    await user.click(row());
    expect(alerts.setShownProject).toHaveBeenLastCalledWith('p1');
    await user.click(screen.getByRole('button', { name: /Export API/ }));
    expect(alerts.setShownProject).toHaveBeenLastCalledWith(null);
  });
});

describe('App projects', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  it('starts in the open project and lets a project session opt out on the next launch', async () => {
    const { request } = setup([session({ id: 's1', title: 'Export API', projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': () => projectView({ sessionIds: ['s1'] }),
      'launcher.search': () => [{ path: '/work/api', name: 'api', kind: 'repo', detail: '~/work' }],
      'sessions.create': () => new Promise(() => {}),
    });
    const user = userEvent.setup();
    const row = await screen.findByRole('button', { name: /^Session export/ });
    await user.click(screen.getByRole('button', { name: /Open a repo/ }));
    const field = await screen.findByRole('combobox', { name: 'Project' });
    expect(field).toHaveDisplayValue('Session export');
    await user.selectOptions(field, 'No project');
    expect(field).toHaveDisplayValue('No project');
    await user.keyboard('{Escape}');
    await user.click(row);
    await screen.findByRole('region', { name: 'Session export' });
    fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveDisplayValue('Session export');
    expect(screen.getByRole('combobox', { name: 'Repo name or path' })).toHaveFocus();
    await screen.findByRole('option', { name: /api/ });
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'sessions.create',
        expect.objectContaining({ projectId: 'p1' }),
      ),
    );
  });

  it('opens a project from the sidebar, and a session row opens the session again', async () => {
    setup([session({ id: 's1', title: 'Export API', projectId: 'p1' })], {
      'projects.list': () => [
        {
          id: 'p1',
          name: 'Session export',
          summary: '',
          ownerId: 'owner',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      'projects.get': () => projectView({ sessionIds: ['s1'] }),
      'overview.get': () => {
        throw new Error('no overview');
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Session export/ }));
    expect(await screen.findByRole('region', { name: 'Session export' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Session export/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await user.click(screen.getByRole('button', { name: /Export API/ }));
    expect(screen.queryByRole('region', { name: 'Session export' })).not.toBeInTheDocument();
  });

  it('moves into the project view with Shift Right from its row, through its parts, and back', async () => {
    setup([session({ id: 's1', title: 'Export API', projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': () =>
        projectView({
          sessionIds: ['s1'],
          steps: [projectStep({ id: 'st1', title: 'Export command', sessionId: 's1' })],
        }),
      'overview.get': () => {
        throw new Error('no overview');
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Session export/ }));
    const view = await screen.findByRole('region', { name: 'Session export' });
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(within(view).getByRole('button', { name: 'Edit the summary' })).toHaveFocus();
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(screen.getByRole('region', { name: 'Plan' })).toContainElement(
      document.activeElement as HTMLElement,
    );
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(screen.getByRole('button', { name: /^Session export/ })).toHaveFocus();
  });

  it.each(['session button', 'file artifact'])(
    'opens the holder session from a project step %s',
    async (entry) => {
      const file: Artifact = {
        ...pr,
        kind: 'file',
        path: '/work/design.md',
        title: 'Design',
        pr: null,
        url: null,
      };
      localStorage.setItem('sessionhub.lastSession', 's2');
      setup(
        [
          session({ id: 's1', title: 'Export API', projectId: 'p1' }),
          session({ id: 's2', title: 'Plain work', projectId: null, createdAt: 1 }),
        ],
        {
          'overview.get': () => overviewOf({ artifacts: [file] }),
          'projects.list': () => [projectView().project],
          'projects.get': () =>
            projectView({
              sessionIds: ['s1'],
              steps: [
                projectStep({
                  id: 'st1',
                  title: 'Export command',
                  sessionId: 's1',
                  links: [{ kind: 'artifact', artifactId: file.id }],
                }),
              ],
            }),
        },
      );
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: /^Session export/ }));
      const plan = await screen.findByRole('region', { name: 'Plan' });
      if (entry === 'file artifact')
        await user.click(await within(plan).findByRole('link', { name: 'Design' }));
      else await user.click(within(plan).getByRole('button', { name: 'Export API' }));
      expect(await screen.findByRole('heading', { name: 'Export API' })).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Session export' })).not.toBeInTheDocument();
    },
  );

  it('opens the session that was open before with Ctrl+Tab from the project view', async () => {
    localStorage.setItem('sessionhub.lastSession', 's2');
    setup([session({ id: 's2', title: 'Plain work', projectId: null })], {
      'projects.list': () => [
        {
          id: 'p1',
          name: 'Session export',
          summary: '',
          ownerId: 'owner',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      'projects.get': () => projectView(),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Session export/ }));
    await screen.findByRole('region', { name: 'Session export' });
    await user.keyboard('{Control>}{Tab}{/Control}');
    expect(await screen.findByRole('heading', { name: 'Plain work' })).toBeInTheDocument();
  });

  it('keeps showing the first session when a fold hides it and no session was saved', async () => {
    localStorage.removeItem('sessionhub.lastSession');
    localStorage.setItem('sidebar.project.p1', 'folded');
    onTestFinished(() => localStorage.removeItem('sidebar.project.p1'));
    setup(
      [
        session({ id: 's1', title: 'Export API', projectId: 'p1' }),
        session({ id: 's2', title: 'Plain work', projectId: null, createdAt: 1 }),
      ],
      {
        'projects.list': () => [
          {
            id: 'p1',
            name: 'Session export',
            summary: '',
            ownerId: 'owner',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    );
    await screen.findByRole('button', { name: 'Unfold Session export' });
    expect(await screen.findByRole('heading', { name: 'Export API' })).toBeInTheDocument();
  });

  it('switches with Ctrl+Tab to the one row in view when the open session is in a folded project', async () => {
    localStorage.setItem('sidebar.project.p1', 'folded');
    onTestFinished(() => localStorage.removeItem('sidebar.project.p1'));
    setup(
      [
        session({ id: 's1', title: 'Export API', projectId: 'p1' }),
        session({ id: 's2', title: 'Plain work', projectId: null, createdAt: 1 }),
      ],
      {
        'projects.list': () => [
          {
            id: 'p1',
            name: 'Session export',
            summary: '',
            ownerId: 'owner',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    );
    await screen.findByRole('heading', { name: 'Export API' });
    await screen.findByRole('button', { name: 'Unfold Session export' });
    await userEvent.setup().keyboard('{Control>}{Tab}{/Control}');
    expect(await screen.findByRole('heading', { name: 'Plain work' })).toBeInTheDocument();
  });
});

describe('session panel visibility and file links', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  it.each(['Minimize session panel', 'Changes', 'Git'])(
    'pauses worktree requests after %s',
    async (name) => {
      const { client, request } = setup([session()], {
        'worktrees.list': () => [],
        'changes.get': () => changesView({ workspaces: [] }),
        'git.get': () => ({ items: [], hosts: [], threads: [] }),
      });
      const user = userEvent.setup();
      const minimize = name === 'Minimize session panel';
      await user.click(await screen.findByRole(minimize ? 'button' : 'tab', { name }));
      expect(callsOf(request, 'worktrees.list')).toHaveLength(1);
      await act(() => client.invalidateQueries({ queryKey: ['worktrees'] }));
      expect(callsOf(request, 'worktrees.list')).toHaveLength(1);
      await user.click(
        minimize
          ? screen.getByRole('button', { name: 'Show session panel' })
          : screen.getByRole('tab', { name: 'Overview' }),
      );
      await waitFor(() => expect(callsOf(request, 'worktrees.list')).toHaveLength(2));
    },
  );

  it.each(['chart.PNG', 'demo.mp4', 'report.pdf'])(
    'opens worktree media %s with the desktop viewer',
    async (name) => {
      const root = '/work/widgets-api';
      const path = root + '/' + name;
      const file: Artifact = { ...pr, kind: 'file', title: name, path, url: null, pr: null };
      setup([session()], {
        'files.locate': () => [{ root, path: name }],
        'overview.get': () => overviewOf({ artifacts: [file] }),
      });
      const external = vi.spyOn(window.sessionhub!, 'openPath');
      await userEvent.setup().click(await screen.findByRole('link', { name }));
      await waitFor(() => expect(external).toHaveBeenCalledWith('s1', path));
      expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeVisible();
    },
  );
});

describe('App Back', () => {
  const back = { key: 'Backspace', code: 'Backspace', shiftKey: true };
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));

  it('retraces project side panels before leaving the project', async () => {
    setup([session({ projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': () => projectView({ sessionIds: ['s1'] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Session export/ }));
    await screen.findByRole('region', { name: 'Session export' });
    await user.click(screen.getByRole('tab', { name: /Artifacts/ }));
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    press(back);
    expect(screen.getByRole('tab', { name: /Artifacts/, selected: true })).toBeVisible();
    press(back);
    expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeVisible();
    press(back);
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeVisible();
  });

  it('restores the Open in Changes button of the originating thread', async () => {
    const threads = [hostThread(), hostThread({ id: 'PRRT_2', path: 'second.go' })];
    setup([session()], {
      'git.get': () => ({
        items: [prItem(1, { pullRequest: pullRequestDetail({ threads }) })],
        hosts: [],
        threads: [],
      }),
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    const origin = () => within(screen.getByRole('article', { name: 'second.go line 20' }));
    await user.click(origin().getByRole('button', { expanded: false }));
    const link = () => origin().getByRole('button', { name: 'Open in Changes' });
    await user.click(link());
    await screen.findByRole('tab', { name: 'Changes', selected: true });
    press(back);
    await waitFor(() => expect(link()).toHaveFocus());
  });

  it('does not save a session reselected before changing the file display', async () => {
    setup([session()], {
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await user.click(
      within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
        name: /Add retries/,
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Whole file' }));
    press(back);
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeInTheDocument();
  });

  it('reopens the notified code thread after Summary and Back', async () => {
    const thread = hostThread();
    const item = prItem(5, { pullRequest: pullRequestDetail({ threads: [thread] }) });
    const { alerts } = setup([session()], {
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await screen.findByRole('tab', { name: 'Terminal' });
    act(() =>
      alerts.open(
        {
          kind: 'git',
          sessionId: 's1',
          key: item.key,
          entry: { kind: 'thread', id: thread.comments[0]!.id, threadId: thread.id },
        },
        'thread-notice',
      ),
    );
    await waitFor(() => expect(alerts.mark).toHaveBeenCalledWith(['thread-notice'], true));
    await userEvent.click(screen.getByRole('tab', { name: 'Summary' }));
    press(back);
    const restored = within(await screen.findByRole('article', { name: 'retry.go line 20' }));
    expect(restored.getByRole('textbox')).toBeVisible();
  });

  it('returns to the previous notification on the same pull request', async () => {
    const item = prItem(5, {
      pullRequest: pullRequestDetail({
        comments: ['erin', 'dana'].map((login, index) => ({
          id: login,
          author: { login, bot: false },
          body: login,
          createdAt: 10 + index,
          editedAt: null,
        })),
      }),
    });
    const { alerts } = setup([session()], {
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await screen.findByRole('tab', { name: 'Terminal' });
    for (const id of ['erin', 'dana']) {
      act(() =>
        alerts.open(
          {
            sessionId: 's1',
            key: item.key,
            entry: { kind: 'comment', id, threadId: null },
            kind: 'git',
          },
          id,
        ),
      );
      await waitFor(() =>
        expect(screen.getByRole('article', { name: id + ' commented' })).toHaveFocus(),
      );
    }
    press(back);
    await waitFor(() =>
      expect(screen.getByRole('article', { name: 'erin commented' })).toHaveFocus(),
    );
    const restored = within(screen.getByRole('article', { name: 'erin commented' }));
    expect(restored.getByRole('textbox')).toBeVisible();
    press(back);
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeInTheDocument();
  });

  it('restores a filtered repository panel and the focused link from another session', async () => {
    const child = session({ id: 'c', parentId: 's1', title: 'Child' });
    setup([session(), child], {
      'overview.get': () => overviewOf({ artifacts: [] }),
      'git.get': () => ({
        items: [prItem(1), issueItem(2, { ownerSessionId: 'c', sessionIds: ['c'] })],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overview' }));
    await user.click(await screen.findByRole('tab', { name: 'Repositories' }));
    await user.click(screen.getByRole('button', { name: 'Issues' }));
    const item = screen.getByRole('link', { name: /Issue #2/ });
    await user.click(item);
    await user.click(
      within(await screen.findByRole('article')).getByRole('button', { name: 'Child' }),
    );
    await screen.findByRole('heading', { name: 'Child' });
    press(back);
    await screen.findByRole('heading', { name: /#2/ });
    press(back);
    await waitFor(() => expect(screen.getByRole('link', { name: /Issue #2/ })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Issues', pressed: true })).toBeVisible();
  });

  it('returns to the same repository filter and grouping from another tab', async () => {
    setup([session(), session({ id: 'c', parentId: 's1', title: 'Child' })], {
      'git.get': () => ({
        items: [
          prItem(1),
          issueItem(2, { repo: 'acme/docs', ownerSessionId: 'c', sessionIds: ['c'] }),
        ],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    // The list opens on the pull requests: the issue of the other repository needs All.
    await user.click(await screen.findByRole('radio', { name: 'All' }));
    await user.click(
      within(await screen.findByRole('group', { name: 'Group by' })).getByRole('button', {
        name: 'Repository',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Repository', expanded: false }));
    await user.click(screen.getByRole('menuitemradio', { name: /acme\/docs/ }));
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    press(back);
    expect(await screen.findByRole('button', { name: /Repository: acme\/docs/ })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('#2');
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(
      within(screen.getByRole('group', { name: 'Group by' })).getByRole('button', {
        name: 'Repository',
        pressed: true,
      }),
    ).toBeVisible();
  });

  it('retraces a Git selection made with an arrow', async () => {
    setup([session()], {
      'git.get': () => ({
        items: [prItem(1, { title: 'First fix' }), prItem(2, { title: 'Other fix' })],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    await user.click(await screen.findByRole('button', { name: /First fix/ }));
    await user.keyboard('{ArrowDown}');
    await screen.findByRole('heading', { name: /Other fix/ });
    press(back);
    expect(screen.getByRole('heading', { name: /First fix/ })).toBeInTheDocument();
  });

  it('restores a Review file across sessions and retraces file selection', async () => {
    setup(
      [
        session({ review: { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' } }),
        session({ id: 's2', title: 'Other session' }),
      ],
      {
        'reviews.get': () =>
          reviewView({
            workspace: workspace({
              changes: [
                change([changeFile({ path: 'first.go' }), changeFile({ path: 'second.go' })]),
              ],
            }),
          }),
        'reviews.readFile': () => ({ content: fileContent }),
      },
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await user.click(await screen.findByRole('button', { name: /second.go/ }));
    await user.click(screen.getByRole('button', { name: /Other session/ }));
    press(back);
    expect(
      await screen.findByRole('button', { name: /second.go/, current: true }),
    ).toBeInTheDocument();
    press(back);
    expect(screen.getByRole('button', { name: /first.go/, current: true })).toBeInTheDocument();
  });

  it('restores a Git item and its conversation, then retraces the item tab', async () => {
    setup([session({ id: 's1' })], {
      'git.get': () => ({
        items: [prItem(1, { title: 'First fix' }), prItem(2, { title: 'Other fix' })],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    await user.click(screen.getByRole('button', { name: /Other fix/ }));
    await screen.findByRole('heading', { name: /Other fix/ });
    press(back);
    expect(await screen.findByRole('heading', { name: /First fix/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Conversation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    press(back);
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
  });

  it('restores the original file after selecting another change', async () => {
    setup([session({ id: 's1' })], {
      'changes.get': () =>
        changesView({
          workspaces: [
            workspace({
              changes: [
                change([changeFile({ path: 'first.go' }), changeFile({ path: 'second.go' })]),
              ],
            }),
          ],
        }),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    const second = await screen.findByRole('button', { name: /second.go/ });
    await user.click(second);
    expect(second).toHaveAttribute('aria-current', 'true');
    press(back);
    expect(screen.getByRole('button', { name: /first.go/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('skips a removed session and ignores focus movement and repeated selection', async () => {
    const first = session({ id: 's1', title: 'First' });
    const last = session({ id: 's3', title: 'Last' });
    const { client } = setup([first, session({ id: 's2', title: 'Middle' }), last]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Middle/ }));
    await user.click(
      within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
        name: /Last/,
      }),
    );
    await user.click(
      within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', {
        name: /Last/,
      }),
    );
    act(() => {
      client.setQueryData(['sessions'], [first, last]);
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Middle/ })).toBeNull());
    act(() => screen.getByRole('tab', { name: 'Overview' }).focus());
    press(back);
    expect(screen.getByRole('heading', { name: 'First' })).toBeInTheDocument();
    press(back);
    expect(screen.getByRole('heading', { name: 'First' })).toBeInTheDocument();
  });

  it('returns through Settings sections and leaves a dialog in charge of its keys', async () => {
    setup([session({ id: 's1' })], { 'config.get': () => defaultConfig() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await user.click(await findTab('Shortcuts'));
    press(back);
    expect(await findTab('General')).toHaveAttribute('aria-current', 'page');
    press({ code: 'Space', key: ' ', ctrlKey: true });
    await screen.findByRole('dialog', { name: 'Open a repo' });
    fireEvent.keyDown(window, back);
    expect(screen.getByRole('heading', { name: 'Settings', hidden: true })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    fireEvent.keyDown(window, back);
    expect(await screen.findByRole('tab', { name: 'Terminal' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});

describe('Back after an inbox or list action', () => {
  const back = { key: 'Backspace', code: 'Backspace', shiftKey: true };
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));
  it('ignores a notification for a removed session even after the file display changes', async () => {
    const { alerts } = setup([session()], {
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    act(() =>
      alerts.open(
        {
          kind: 'git',
          sessionId: 'gone',
          key: prItem(1).key,
          entry: { kind: 'comment', id: 'lost', threadId: null },
        },
        'lost',
      ),
    );
    await screen.findByText(/This session is unavailable/);
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    await user.click(await screen.findByRole('button', { name: 'Whole file' }));
    press(back);
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeInTheDocument();
  });
  it('restores the Git list scroll separately from the open item', async () => {
    setup([session()], {
      'git.get': () => ({ items: [prItem(1)], hosts: [], threads: [] }),
      'config.get': () => defaultConfig(),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    const list = () =>
      screen
        .getByRole('navigation', { name: 'Pull requests and issues' })
        .querySelector<HTMLElement>('[data-list-scroller]')!;
    await user.click(await screen.findByRole('button', { name: /Add widget export/ }));
    list().scrollTop = 322;
    press({ code: 'Comma', key: ',', ctrlKey: true });
    await screen.findByRole('heading', { name: 'Settings' });
    press(back);
    await waitFor(() => expect(list().scrollTop).toBe(322));
  });
});

describe('Back to a row', () => {
  const back = { key: 'Backspace', code: 'Backspace', shiftKey: true };
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));
  it('restores the originating project step when two steps share a session', async () => {
    setup([session({ title: 'Parser', projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': () =>
        projectView({
          sessionIds: ['s1'],
          steps: ['A', 'B'].map((id) => projectStep({ id, sessionId: 's1' })),
        }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Session export/ }));
    const links = () =>
      within(screen.getByRole('region', { name: 'Plan' })).getAllByRole('button', {
        name: 'Parser',
      });
    await screen.findByRole('region', { name: 'Plan' });
    await user.click(links()[1]!);
    await screen.findByRole('heading', { name: 'Parser' });
    press(back);
    await waitFor(() => expect(links()[1]).toHaveFocus());
  });
  it('brings the original sidebar row into view on return', async () => {
    setup([session(), session({ id: 's2', title: 'Other session' })]);
    const user = userEvent.setup();
    const row = await screen.findByRole('button', { name: /Add retries/, current: true });
    row.scrollIntoView = vi.fn();
    await user.click(screen.getByRole('button', { name: /Other session/ }));
    press(back);
    await waitFor(() => expect(row).toHaveFocus());
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });
});

describe('Back from a phase or review', () => {
  const back = { key: 'Backspace', code: 'Backspace', shiftKey: true };
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));
  it('distinguishes links with the same basename', async () => {
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          status: {
            summary: 'Working',
            diagram: null,
            at: 1,
            phases: [
              {
                title: 'Build',
                state: 'doing',
                links: [
                  { kind: 'file', path: 'src/index.ts' },
                  { kind: 'file', path: 'tests/index.ts' },
                ],
              },
            ],
          },
        }),
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByTitle(/^tests\/index\.ts /));
    await screen.findByRole('tab', { name: 'Changes', selected: true });
    press(back);
    await waitFor(() => expect(screen.getByTitle(/^tests\/index\.ts /)).toHaveFocus());
  });
  it('returns to an artifact link inside a manually expanded phase', async () => {
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          status: {
            summary: 'Working',
            diagram: null,
            at: 1,
            phases: [
              {
                title: 'Build',
                state: 'done',
                items: [
                  {
                    title: 'Compile',
                    state: 'done',
                    links: [{ kind: 'artifact', artifactId: pr.id }],
                  },
                ],
              },
            ],
          },
        }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Build/ }));
    await user.click(screen.getByRole('link', { name: pr.title }));
    await screen.findByRole('tab', { name: /Repositories/, selected: true });
    press(back);
    await waitFor(() => expect(screen.getByRole('link', { name: pr.title })).toHaveFocus());
  });
  it('returns to the originating phase when the same file appears twice', async () => {
    setup([session()], {
      'overview.get': () =>
        overviewOf({
          status: {
            summary: 'Working',
            diagram: null,
            at: 1,
            phases: ['First', 'Second'].map((title) => ({
              title,
              state: 'doing' as const,
              links: [{ kind: 'file' as const, path: 'index.ts' }],
            })),
          },
        }),
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    const links = () => screen.getAllByRole('link', { name: 'index.ts' });
    await screen.findAllByRole('link', { name: 'index.ts' });
    await user.click(links()[1]!);
    (await screen.findByRole('tab', { name: 'Changes', selected: true })).focus();
    press(back);
    await waitFor(() => expect(links()[1]).toHaveFocus());
  });

  it.each(['Git', 'Changes'])(
    'keeps the requested %s tab through a Review round trip',
    async (requested) => {
      setup(
        [
          session(),
          session({
            id: 's2',
            title: 'Review app',
            review: { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' },
          }),
        ],
        {
          'reviews.get': () => reviewView(),
          'reviews.readFile': () => ({ content: fileContent }),
          'git.get': () => ({ items: [], hosts: [], threads: [] }),
        },
      );
      const user = userEvent.setup();
      await user.click(await screen.findByRole('tab', { name: 'Git' }));
      const list = within(screen.getByRole('navigation', { name: 'Sessions' }));
      await user.click(list.getByRole('button', { name: /Renew/ }));
      await screen.findByRole('tab', { name: 'Reviews', selected: true });
      if (requested === 'Changes') press({ code: 'Digit3', key: '3', ctrlKey: true });
      await user.click(screen.getByRole('tab', { name: 'Overview' }));
      press(back);
      const shown = requested === 'Git' ? 'Reviews' : 'Changes';
      expect(screen.getByRole('tab', { name: shown, selected: true })).toBeInTheDocument();
      await user.click(list.getByRole('button', { name: /Add retries/ }));
      expect(screen.getByRole('tab', { name: requested, selected: true })).toBeInTheDocument();
    },
  );
});

describe('Back in filtered views', () => {
  beforeEach(() => {
    localStorage.setItem('sessionhub.lastSession', 's1');
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });
  it('restores a Settings search after opening the already selected section', async () => {
    setup([session()], { 'config.get': () => defaultConfig() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await user.type(await screen.findByRole('searchbox'), 'font');
    await user.click(await findTab('General'));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    expect(screen.getByRole('searchbox')).toHaveValue('font');
  });
  it('keeps expansion independent for same-named phases on different project steps', async () => {
    const steps = ['a', 'b'].map((id) => projectStep({ id, sessionId: 's1' }));
    setup([session({ projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': () => projectView({ sessionIds: ['s1'], steps }),
      'overview.get': () =>
        overviewOf({
          status: {
            summary: 'Working',
            diagram: null,
            at: 1,
            phases: steps.map((step) => ({
              title: 'Build',
              state: 'done' as const,
              stepId: step.id,
              items: [{ title: step.id, state: 'done' as const }],
            })),
          },
        }),
    });
    const toggles = await screen.findAllByRole('button', { name: /Build/ });
    await userEvent.setup().click(toggles[0]!);
    expect(toggles[0]).toHaveAttribute('aria-expanded', 'true');
    expect(toggles[1]).toHaveAttribute('aria-expanded', 'false');
  });
  it.each(['Terminal', 'Git', 'Changes'])(
    'goes from Phases to the phases with Shift+Down in %s, past a track with no own step',
    async (tab) => {
      setup([session({ projectId: 'p1' })], {
        'git.get': () => ({ items: [], hosts: [], threads: [] }),
        'changes.get': () => changesView(),
        'projects.list': () => [projectView().project],
        'projects.get': () =>
          projectView({ sessionIds: ['s1'], steps: [projectStep({ id: 'a' })] }),
        'overview.get': () =>
          overviewOf({
            status: {
              summary: 'Working',
              diagram: null,
              at: 1,
              phases: [
                { title: 'Build', state: 'done', items: [{ title: 'Test', state: 'done' }] },
              ],
            },
          }),
      });
      await screen.findByRole('group', { name: 'Steps of the project' });
      const user = userEvent.setup();
      await user.click(screen.getByRole('tab', { name: tab }));
      await user.click(screen.getByRole('tab', { name: 'Phases' }));
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
      expect(screen.getByRole('button', { name: /Build/ })).toHaveFocus();
    },
  );
  it('opens the project from the Phases side, and comes back to the session', async () => {
    setup([session({ projectId: 'p1' })], {
      'projects.list': () => [projectView().project],
      'projects.get': () => projectView({ sessionIds: ['s1'] }),
    });
    const user = userEvent.setup();
    const side = await screen.findByRole('region', { name: 'This session in the project' });
    await user.click(within(side).getByRole('button', { name: 'Session export' }));
    expect(await screen.findByRole('heading', { name: 'Session export' })).toBeVisible();
    press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
    const again = await screen.findByRole('region', { name: 'This session in the project' });
    await waitFor(() =>
      expect(within(again).getByRole('button', { name: 'Session export' })).toHaveFocus(),
    );
  });
});

describe('Back after closing Settings', () => {
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));
  const back = { code: 'Backspace', key: 'Backspace', shiftKey: true };
  it('consumes the Changes entry when the Settings button returns there', async () => {
    setup([session()], {
      'changes.get': () => changesView(),
      'config.get': () => defaultConfig(),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await screen.findByRole('button', { name: 'Whole file' });
    press({ code: 'Comma', key: ',', ctrlKey: true });
    await user.click(await screen.findByRole('button', { name: 'Back to the session' }));
    await user.click(await screen.findByRole('button', { name: 'Whole file' }));
    press(back);
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeInTheDocument();
  });
  it('reveals the focused generated file when returning to Changes', async () => {
    setup([session()], {
      'changes.get': () =>
        changesView({
          workspaces: [
            workspace({
              changes: [
                change([changeFile(), changeFile({ path: 'generated.go', role: 'generated' })]),
              ],
            }),
          ],
        }),
      'config.get': () => defaultConfig(),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Changes' }));
    await user.click(await screen.findByRole('button', { name: /generated or mechanical/ }));
    await user.click(await screen.findByRole('button', { name: /generated.go/ }));
    press({ code: 'Comma', key: ',', ctrlKey: true });
    await screen.findByRole('button', { name: 'Back to the session' });
    press(back);
    await waitFor(() => expect(screen.getByRole('button', { name: /generated.go/ })).toHaveFocus());
  });
});

it('skips display changes after returning from a linked test', async () => {
  localStorage.setItem('sessionhub.lastSession', 's1');
  const file = changeFile({
    tests: [{ testPath: 'retry_test.go', notes: [], check: 'unchecked', checkedAt: null }],
  });
  setup([session()], {
    'overview.get': () =>
      overviewOf({
        status: {
          summary: 'Working',
          diagram: null,
          at: 1,
          phases: [{ title: 'Build', state: 'doing', links: [{ kind: 'file', path: 'retry.go' }] }],
        },
      }),
    'changes.get': () =>
      changesView({
        workspaces: [
          workspace({
            changes: [change([file, changeFile({ path: 'retry_test.go', role: 'test' })])],
          }),
        ],
      }),
    'files.read': () => ({ content: fileContent }),
  });
  const user = userEvent.setup();
  await user.click(await screen.findByTitle(/^retry\.go /));
  await user.click(await screen.findByRole('button', { name: /retry_test\.go/ }));
  await user.click(await screen.findByRole('button', { name: /Back to retry\.go/ }));
  await user.click(await screen.findByRole('button', { name: 'Whole file' }));
  press({ code: 'Backspace', key: 'Backspace', shiftKey: true });
  expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeInTheDocument();
});

describe('Back to Git selections', () => {
  const back = { key: 'Backspace', code: 'Backspace', shiftKey: true };
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));
  it('lets the Issues filter replace the default pull request after Back', async () => {
    setup([session()], {
      'git.get': () => ({ items: [prItem(5), issueItem(7)], hosts: [], threads: [] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    press(back);
    await user.click(screen.getByRole('radio', { name: 'Issues' }));
    expect(await screen.findByText('Widgets need an export.')).toBeInTheDocument();
  });
  it('returns to a thread whose file has no current diff', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const item = prItem(1, {
      pullRequest: pullRequestDetail({ threads: [hostThread({ id: 'T9', path: 'old.go' })] }),
    });
    setup([session()], {
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
      'changes.get': () =>
        changesView({
          threads: [
            thread({
              id: 9,
              path: 'old.go',
              host: {
                host: 'github',
                hostName: 'GitHub',
                prUrl: item.url,
                threadId: 'T9',
                outdated: false,
              },
            }),
          ],
        }),
      'files.read': () => ({ content: fileContent }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Git' }));
    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    await user.click(
      within(await screen.findByRole('article', { name: 'old.go line 20' })).getByRole('button', {
        expanded: false,
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Open in Changes' }));
    await screen.findByText('This file has no changes now.');
    await user.click(screen.getByRole('button', { name: /^retry\.go/ }));
    expect(document.getElementById('thread-9')).toBeNull();
    press(back);
    expect(document.getElementById('thread-9')).toBeInTheDocument();
  });
});

describe('Back during Git refresh', () => {
  const back = { key: 'Backspace', code: 'Backspace', shiftKey: true };
  beforeEach(() => localStorage.setItem('sessionhub.lastSession', 's1'));
  it('skips the visible Summary when a conflict has resolved', async () => {
    let item = prItem(5, { pullRequest: pullRequestDetail({ mergeable: 'conflicting' }) });
    const { client } = setup([session()], {
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Git' }));
    await userEvent.click(await screen.findByRole('tab', { name: 'Conflicts' }));
    item = prItem(5);
    await act(() => client.invalidateQueries({ queryKey: keys.git('s1') }));
    await userEvent.click(await screen.findByRole('tab', { name: 'Summary', selected: true }));
    press(back);
    expect(screen.getByRole('tab', { name: 'Terminal', selected: true })).toBeInTheDocument();
  });
  it('cancels a pending notice on Back inside Git', async () => {
    const sessions = [session()];
    const refresh = Promise.withResolvers<Session[]>();
    let initial = true;
    const { alerts, client } = setup(sessions, {
      'sessions.list': () => (initial ? sessions : refresh.promise),
      'git.get': () => ({ items: [prItem(5), prItem(7)], hosts: [], threads: [] }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Git' }));
    await userEvent.click(await screen.findByRole('button', { name: /#7.*Add widget export/ }));
    initial = false;
    const loading = client.invalidateQueries({ queryKey: keys.sessions });
    act(() =>
      alerts.open(
        {
          kind: 'git',
          sessionId: 's1',
          key: prItem(7).key,
          entry: { kind: 'comment', id: 'pending', threadId: null },
        },
        'pending',
      ),
    );
    fireEvent.keyDown(document.activeElement!, back);
    await act(async () => {
      refresh.resolve(sessions);
      await loading;
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByRole('button', { name: /#5.*Add widget export/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });
});
