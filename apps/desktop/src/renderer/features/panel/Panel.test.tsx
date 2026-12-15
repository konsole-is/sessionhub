import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { Panel } from './Panel.tsx';

describe('Panel', () => {
  it('lists a grandchild and counts it when it needs the owner', async () => {
    installBridge({
      'sessions.list': () => [
        session({ id: 'top', title: 'Plan the release' }),
        session({ id: 'child', title: 'Write the notes', parentId: 'top' }),
        session({
          id: 'grandchild',
          title: 'Check the links',
          parentId: 'child',
          state: 'needs_you',
          attention: 'Wants to run curl',
        }),
      ],
    });
    renderWithQueries(<Panel />);
    expect(await screen.findByText('Check the links')).toBeInTheDocument();
    expect(screen.getByText('1 need you')).toBeInTheDocument();
  });

  it('hides itself through a minimize of its window', () => {
    const { appWindow } = installBridge({ 'sessions.list': () => [] });
    renderWithQueries(<Panel />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide the panel' }));
    expect(appWindow.minimize).toHaveBeenCalledOnce();
  });

  it('opens the main window', () => {
    const { openMain } = installBridge({ 'sessions.list': () => [] });
    renderWithQueries(<Panel />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the main window' }));
    expect(openMain).toHaveBeenCalledOnce();
  });
});
