import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { RestartDialog } from './RestartDialog.tsx';

describe('RestartDialog', () => {
  it('says that closing the app stops no session', async () => {
    installBridge({
      'restart.status': () => ({ safe: true, midTurn: [], live: [], needsReopen: [] }),
    });
    renderWithQueries(<RestartDialog onClose={vi.fn()} />);
    expect(
      await screen.findByText(/Closing sessionhub never stops a session\./),
    ).toBeInTheDocument();
  });

  it('returns to Cancel if a refresh replaces Reopen all with Restart daemon', async () => {
    const status = { safe: true, midTurn: [], live: [], needsReopen: [session()] };
    installBridge({ 'restart.status': () => status });
    const onClose = vi.fn();
    const { client } = renderWithQueries(<RestartDialog onClose={onClose} />);
    const user = userEvent.setup();
    const reopen = await screen.findByRole('button', { name: 'Reopen all' });
    await user.keyboard('{ArrowRight}');
    expect(reopen).toHaveFocus();
    client.setQueryData(keys.restart, { ...status, needsReopen: [] });
    await screen.findByRole('button', { name: 'Restart daemon' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onClose).toHaveBeenCalledOnce();
    expect(window.sessionhub!.restartDaemon).not.toHaveBeenCalled();
  });

  it('clears the reopen error when a refresh offers a restart', async () => {
    const status = { safe: true, midTurn: [], live: [], needsReopen: [session()] };
    installBridge({
      'restart.status': () => status,
      'sessions.reopenAll': () => {
        throw new Error('Cannot reopen this session');
      },
    });
    const { client } = renderWithQueries(<RestartDialog onClose={vi.fn()} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Reopen all' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reopen this session');
    client.setQueryData(keys.restart, { ...status, needsReopen: [] });
    await screen.findByRole('button', { name: 'Restart daemon' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('counts one live session in the singular', async () => {
    installBridge({
      'restart.status': () => ({ safe: true, midTurn: [], live: [session()], needsReopen: [] }),
    });
    renderWithQueries(<RestartDialog onClose={vi.fn()} />);
    expect(await screen.findByText(/offers to reopen 1 session\./)).toBeInTheDocument();
  });

  it('stays open and shows why when reopening fails', async () => {
    installBridge({
      'restart.status': () => ({
        safe: true,
        midTurn: [],
        live: [],
        needsReopen: [session()],
      }),
      'sessions.reopenAll': () => {
        throw new Error('The agent command is missing');
      },
    });
    const onClose = vi.fn();
    renderWithQueries(<RestartDialog onClose={onClose} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Reopen all' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The agent command is missing');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('names a session whose agent still runs commands as not safe', async () => {
    installBridge({
      'restart.status': () => ({
        safe: false,
        midTurn: [],
        background: [session({ title: 'Backup guide' })],
        live: [session({ title: 'Backup guide' })],
        needsReopen: [],
      }),
    });
    renderWithQueries(<RestartDialog onClose={vi.fn()} />);
    expect(await screen.findByText('The daemon is busy')).toBeInTheDocument();
    expect(screen.getByText(/still run commands that their agent started/)).toBeInTheDocument();
    expect(screen.getByText(/Backup guide/)).toBeInTheDocument();
    expect(screen.queryByText(/in the middle of a turn/)).not.toBeInTheDocument();
  });

  it('restarts the daemon from the button when that is safe', async () => {
    installBridge({
      'restart.status': () => ({ safe: true, midTurn: [], live: [session()], needsReopen: [] }),
    });
    const onClose = vi.fn();
    renderWithQueries(<RestartDialog onClose={onClose} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Restart daemon' }));
    expect(window.sessionhub!.restartDaemon).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('stays open when the owner declines the restart', async () => {
    installBridge({
      'restart.status': () => ({
        safe: false,
        midTurn: [session()],
        live: [session()],
        needsReopen: [],
      }),
    });
    vi.mocked(window.sessionhub!.restartDaemon).mockResolvedValueOnce(false);
    const onClose = vi.fn();
    renderWithQueries(<RestartDialog onClose={onClose} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Restart anyway' }));
    await vi.waitFor(() => expect(window.sessionhub!.restartDaemon).toHaveBeenCalledOnce());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays open and shows why when the restart fails', async () => {
    installBridge({
      'restart.status': () => ({ safe: true, midTurn: [], live: [session()], needsReopen: [] }),
    });
    vi.mocked(window.sessionhub!.restartDaemon).mockRejectedValueOnce(
      new Error('The daemon did not start again'),
    );
    const onClose = vi.fn();
    renderWithQueries(<RestartDialog onClose={onClose} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Restart daemon' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The daemon did not start again');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('offers a restart anyway when it is not safe', async () => {
    installBridge({
      'restart.status': () => ({
        safe: false,
        midTurn: [session()],
        live: [session()],
        needsReopen: [],
      }),
    });
    renderWithQueries(<RestartDialog onClose={vi.fn()} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Restart anyway' }));
    expect(window.sessionhub!.restartDaemon).toHaveBeenCalledOnce();
  });
});
