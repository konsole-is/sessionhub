import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { installBridge } from './test/bridge.ts';
import { changesView, fileContent, thread } from './test/changes.ts';
import { session } from './test/fixtures.ts';
import { renderWithQueries } from './test/render.tsx';
import type { Artifact, Overview, Session } from '@sessionhub/protocol';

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
const shellCalls = (request: ReturnType<typeof installBridge>['request']) =>
  request.mock.calls.filter(([method]) => method === 'terminals.openShell');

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
