import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DaemonInfo } from '../../../shared/bridge.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { VersionNotice } from './VersionNotice.tsx';

function connectedTo(info: DaemonInfo) {
  installBridge();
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

  it('shows nothing when the versions match', async () => {
    connectedTo({ app: '0.2.0', daemon: '0.2.0', features: [] });
    renderWithQueries(<VersionNotice />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
