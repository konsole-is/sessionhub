import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Worktree } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { Worktrees } from './Worktrees.tsx';

const worktree = (patch: Partial<Worktree> = {}): Worktree => ({
  path: '/home/test/widgets/.worktrees/feat-a',
  name: 'feat-a',
  branch: 'feat/a',
  repo: 'widgets',
  sessionId: 's1',
  createdAt: 1000,
  state: 'safe',
  reason: 'Pull request #12 is merged, and all work is on GitHub.',
  pullRequest: { url: 'https://github.com/acme/widgets/pull/12', number: 12, state: 'merged' },
  mainCheckout: '/home/test/widgets',
  rootOf: [],
  ...patch,
});

const show = (worktrees: Worktree[]) =>
  renderWithQueries(<Worktrees sessionId="s1" worktrees={worktrees} />);

describe('Worktrees', () => {
  it('shows each worktree with its state, reason, branch and pull request', async () => {
    installBridge();
    const openUrl = vi.spyOn(window.sessionhub!, 'openUrl');
    show([worktree()]);
    const item = screen.getByRole('listitem');
    expect(within(item).getByText('feat-a')).toBeInTheDocument();
    expect(within(item).getByText('Safe to remove')).toBeInTheDocument();
    expect(
      within(item).getByText('Pull request #12 is merged, and all work is on GitHub.'),
    ).toBeInTheDocument();
    expect(item).toHaveTextContent(/^feat-a.*feat\/a · widgets · made \d+d ago · #12/);
    await userEvent.setup().click(within(item).getByRole('link', { name: '#12' }));
    expect(openUrl).toHaveBeenCalledWith('https://github.com/acme/widgets/pull/12');
  });

  it('shows the label of a worktree in place of its folder name, and removes it by folder', async () => {
    installBridge({
      'worktrees.remove': () => ({ movedSessions: [], remoteDeleted: false, message: null }),
    });
    show([worktree({ label: 'Review of #7', branch: null, pullRequest: null })]);
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent(/^Review of #7/);
    expect(within(item).queryByText('feat-a')).not.toBeInTheDocument();
    await userEvent.setup().click(within(item).getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('dialog', { name: 'Remove feat-a?' })).toHaveTextContent(
      '/home/test/widgets/.worktrees/feat-a',
    );
  });

  it('leaves out the age when git did not say when it made the worktree', () => {
    installBridge();
    show([worktree({ createdAt: 0 })]);
    expect(screen.getByRole('listitem')).not.toHaveTextContent('made');
  });

  it('offers Remove only for a worktree that is safe to remove', () => {
    installBridge();
    show([
      worktree({ name: 'busy', path: '/w/busy', state: 'unsaved', reason: '1 uncommitted file.' }),
      worktree({ name: 'open', path: '/w/open', state: 'pr_open' }),
    ]);
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Open in editor' })).toHaveLength(2);
  });

  it('removes a worktree after a confirmation that says what goes', async () => {
    const calls: unknown[] = [];
    installBridge({
      'worktrees.remove': (params) => (
        calls.push(params),
        { movedSessions: [], remoteDeleted: true, message: null }
      ),
    });
    show([worktree()]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove feat-a?' });
    expect(dialog).toHaveTextContent(
      'This deletes the folder /home/test/widgets/.worktrees/feat-a and the local branch feat/a. The remote branch goes too, if it still has only the commits of pull request #12.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(calls).toEqual([{ sessionId: 's1', path: '/home/test/widgets/.worktrees/feat-a' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('Removed feat-a and its remote branch.')).toBeInTheDocument();
  });

  it('says why the remote branch stayed', async () => {
    installBridge({
      'worktrees.remove': () => ({
        movedSessions: [],
        remoteDeleted: false,
        message: 'The remote branch stays.',
      }),
    });
    show([worktree({ pullRequest: { url: 'https://x/pull/3', number: 3, state: 'closed' } })]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('dialog')).not.toHaveTextContent('remote branch goes');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('The remote branch stays.')).toBeInTheDocument();
  });

  it('says which sessions move to the main checkout, before and after the removal', async () => {
    const rootOf = [
      { id: 's1', title: 'Fix the panel' },
      { id: 's2', title: 'Review' },
    ];
    installBridge({
      'worktrees.remove': () => ({ movedSessions: rootOf, remoteDeleted: false, message: null }),
    });
    show([worktree({ rootOf })]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(
      'Fix the panel and Review work in this folder and will continue in /home/test/widgets.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(
      await screen.findByText(
        'Removed feat-a. Fix the panel and Review now work in /home/test/widgets.',
      ),
    ).toBeInTheDocument();
  });

  it('keeps the dialog open with the reason when the daemon refuses the removal', async () => {
    installBridge({
      'worktrees.remove': () => {
        throw new Error('feat-a is not safe to remove: 1 uncommitted file.');
      },
    });
    show([worktree()]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'feat-a is not safe to remove: 1 uncommitted file.',
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('opens the worktree folder in the editor', async () => {
    const calls: unknown[] = [];
    installBridge({ 'worktrees.openInEditor': (params) => (calls.push(params), null) });
    show([worktree({ state: 'in_use' })]);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open in editor' }));
    expect(calls).toEqual([{ sessionId: 's1', path: '/home/test/widgets/.worktrees/feat-a' }]);
  });

  it('says where the worktrees appear when there are none', () => {
    installBridge();
    show([]);
    expect(
      screen.getByText('The git worktrees that the session makes appear here.'),
    ).toBeInTheDocument();
  });
});

describe('Worktrees with the keyboard', () => {
  it('walks the worktrees with Down', async () => {
    installBridge();
    show([worktree(), worktree({ path: '/home/test/widgets/.worktrees/feat-b', name: 'feat-b' })]);
    const user = userEvent.setup();
    const rows = screen.getAllByRole('listitem');
    await user.tab();
    expect(rows[0]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(rows[1]).toHaveFocus();
  });

  it('keeps the controls of the other worktrees out of the Tab order', async () => {
    installBridge();
    show([worktree(), worktree({ path: '/home/test/widgets/.worktrees/feat-b', name: 'feat-b' })]);
    const user = userEvent.setup();
    const rows = screen.getAllByRole('listitem');
    const tabbable = (row: HTMLElement) =>
      [...row.querySelectorAll<HTMLElement>('a[href], button')].map((item) => item.tabIndex);
    expect(tabbable(rows[0]!).every((index) => index === 0)).toBe(true);
    expect(tabbable(rows[1]!).every((index) => index === -1)).toBe(true);
    act(() => rows[0]!.focus());
    await user.keyboard('{ArrowDown}');
    expect(tabbable(rows[0]!).every((index) => index === -1)).toBe(true);
    expect(tabbable(rows[1]!).every((index) => index === 0)).toBe(true);
  });
});
