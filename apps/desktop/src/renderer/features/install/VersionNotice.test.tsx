import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RestartStatus } from '@sessionhub/protocol';
import type { DaemonInfo } from '../../../shared/bridge.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { VersionNotice } from './VersionNotice.tsx';

const restart: RestartStatus = {
  safe: true,
  midTurn: [],
  background: [],
  live: [],
  needsReopen: [],
};

function connectedTo(info: DaemonInfo, handlers: Parameters<typeof installBridge>[0] = {}) {
  installBridge(handlers);
  window.sessionhub!.onConnection = (listener) => {
    listener('connected');
    return () => {};
  };
  window.sessionhub!.daemonInfo = async () => info;
}

describe('VersionNotice', () => {
  it('tells the owner to stop a daemon of another version', async () => {
    connectedTo({ app: '0.2.0', daemon: '0.1.0', features: [] });
    renderWithQueries(<VersionNotice />);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'The daemon runs sessionhub 0.1.0, and the app is 0.2.0. Run sessionhub daemon stop',
    );
  });

  it('offers the restart dialog when the daemon reports its restart status', async () => {
    connectedTo(
      { app: '0.2.0', daemon: '0.1.0', features: [] },
      { 'restart.status': () => restart },
    );
    const onOpenRestart = vi.fn();
    renderWithQueries(<VersionNotice onOpenRestart={onOpenRestart} />);
    const notice = await screen.findByRole('status');
    const button = await within(notice).findByRole('button', { name: 'Restart daemon' });
    expect(notice).not.toHaveTextContent('sessionhub daemon stop');
    await userEvent.setup().click(button);
    expect(onOpenRestart).toHaveBeenCalled();
  });

  it('shows nothing when the versions match', async () => {
    connectedTo({ app: '0.2.0', daemon: '0.2.0', features: [] });
    renderWithQueries(<VersionNotice />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
