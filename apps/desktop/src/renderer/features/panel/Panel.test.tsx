import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { pendingQuestion, session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { Panel } from './Panel.tsx';

describe('Panel', () => {
  it('counts a working session with two questions once', async () => {
    installBridge({
      'sessions.list': () => [
        session({
          state: 'working',
          pendingQuestions: [pendingQuestion(), pendingQuestion({ id: 'item:1' })],
        }),
      ],
    });
    renderWithQueries(<Panel />);
    expect(await screen.findByText('Working · 2 questions')).toBeVisible();
    expect(screen.getByText('1 need you')).toBeVisible();
  });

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

  it('leaves out a done child of an active session', async () => {
    const done = { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };
    installBridge({
      'sessions.list': () => [
        session({ id: 'top', title: 'Plan the release' }),
        session({ id: 'child', title: 'Write the notes', parentId: 'top', done }),
      ],
    });
    renderWithQueries(<Panel />);
    expect(await screen.findByText('Plan the release')).toBeInTheDocument();
    expect(screen.queryByText('Write the notes')).not.toBeInTheDocument();
  });

  it('lists a live review session after the active sessions and counts it when it needs the owner', async () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' };
    installBridge({
      'sessions.list': () => [
        session({
          id: 'waiting review',
          title: 'Review the lease fix',
          review,
          state: 'needs_you',
        }),
        session({ id: 'ended review', title: 'Old review', review, state: 'ended' }),
        session({ id: 'plain', title: 'Plan the release', createdAt: 1 }),
      ],
    });
    renderWithQueries(<Panel />);
    await screen.findByText('Review the lease fix');
    const titles = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(titles[0]).toContain('Plan the release');
    expect(titles[1]).toContain('Review the lease fix');
    expect(titles).toHaveLength(2);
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
