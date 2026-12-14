import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App.tsx';
import { installBridge } from './test/bridge.ts';
import { session } from './test/fixtures.ts';
import { renderWithQueries } from './test/render.tsx';
import type { Session } from '@sessionhub/protocol';

const setup = (sessions: Session[]) => {
  const bridge = installBridge({
    'sessions.list': () => sessions,
    'terminals.list': () => [],
    'launcher.search': () => [],
    'terminals.openShell': () => {
      throw new Error('No shell is configured');
    },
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
    expect(
      await screen.findByText(/The shell did not open: No shell is configured/),
    ).toBeInTheDocument();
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
});
