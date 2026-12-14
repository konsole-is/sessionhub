import { screen } from '@testing-library/react';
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
});
