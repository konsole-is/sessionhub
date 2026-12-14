import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Overview as OverviewData } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { Overview } from './Overview.tsx';

const overview = (patch: Partial<OverviewData> = {}): OverviewData => ({
  session: session(),
  status: null,
  lastMessage: null,
  children: [],
  artifacts: [],
  activity: [],
  ...patch,
});

const show = () =>
  renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} onOpenThreads={vi.fn()} />);

describe('Overview', () => {
  it('shows why an answer to a permission prompt failed', async () => {
    installBridge({
      'overview.get': () =>
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run make' }) }),
      'sessions.answer': () => {
        throw new Error('The session ended');
      },
    });
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Allow once' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The session ended');
  });
});
