import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import {
  change,
  changeFile,
  changesView,
  diffFile,
  fileContent,
  workspace,
} from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ChangesView } from './ChangesView.tsx';
import { ChangeTotals } from './ChangeTotals.tsx';

const pullRequest = (number: number) => ({
  number,
  url: `https://github.com/acme/widgets/pull/${number}`,
  state: 'open' as const,
});

const api = workspace({
  pullRequest: pullRequest(120),
  diff: [
    diffFile({ path: 'retry.go', additions: 100, deletions: 20 }),
    diffFile({ path: 'retry_test.go', additions: 80, deletions: 5 }),
  ],
  changes: [change([changeFile(), changeFile({ path: 'retry_test.go' })])],
});

const web = workspace({
  root: '/work/widgets-web',
  name: 'widgets-web',
  diff: ['List.tsx', 'Row.tsx'].map((path) => diffFile({ path, additions: 3, deletions: 1 })),
  changes: [
    {
      ...change([
        changeFile({ path: 'List.tsx', reviewed: true }),
        changeFile({ path: 'Row.tsx' }),
      ]),
      id: 'c2',
      title: 'Show retries',
    },
  ],
});

const show = (workspaces: Parameters<typeof workspace>[0][]) => {
  installBridge({
    'changes.get': () => changesView({ workspaces: workspaces.map((item) => workspace(item)) }),
    'files.read': () => ({ content: fileContent }),
  });
  renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
};
const totals = async () =>
  within(await screen.findByRole('group', { name: 'Total changes' })).getByRole('button');

describe('the totals of the Changes tab', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('shows one total of the lines of an open pull request', async () => {
    show([api]);
    expect(await totals()).toHaveTextContent(/^\+180 -25$/);
  });

  it('names the pull request and its folder when it stands above the page', () => {
    renderWithQueries(<ChangeTotals workspace={api} place="page" onOpen={vi.fn()} />);
    expect(screen.getByRole('button')).toHaveTextContent(/#120\s*widgets-api\s*\+180 -25/);
  });

  it('describes the total with the lines and files of each kind', async () => {
    show([api]);
    expect(await totals()).toHaveAccessibleDescription(
      /Production code \+100 -20 1 file Tests \+80 -5 1 file Other \+0 -0 0 files/,
    );
  });

  it('shows the totals of a pull request only while its section is open', async () => {
    show([api, web]);
    expect(await totals()).toHaveTextContent('+180 -25');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Fold Pull request' }));
    expect(screen.queryByRole('group', { name: 'Total changes' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unfold No pull request yet' }));
    expect(await totals()).toHaveTextContent('+6 -2');
  });

  it('shows the totals of each folder when none has a pull request', async () => {
    show([{ ...api, pullRequest: null }, web]);
    const groups = await screen.findAllByRole('group', { name: 'Total changes' });
    expect(groups.map((group) => within(group).getByRole('button').textContent)).toEqual([
      '+180 -25 ',
      '+6 -2 ',
    ]);
  });

  it('opens the next file to review of the folder, and moves the focus to it', async () => {
    show([web]);
    await userEvent.setup().click(await totals());
    const row = screen.getByTitle('Row.tsx');
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(row).toHaveFocus();
  });

  it('shows the row of the file when its groups are folded and it is open already', async () => {
    const lockfile = workspace({
      ...api,
      diff: [diffFile({ path: 'pnpm-lock.yaml' })],
      changes: [change([changeFile({ path: 'pnpm-lock.yaml', role: 'generated' })])],
    });
    show([lockfile]);
    const user = userEvent.setup();
    await user.click(await totals());
    await user.click(screen.getByRole('button', { name: '1 generated or mechanical file' }));
    await user.click(screen.getByRole('button', { name: 'Retry restores' }));
    expect(screen.queryByTitle('pnpm-lock.yaml')).not.toBeInTheDocument();
    await user.click(await totals());
    expect(screen.getByTitle('pnpm-lock.yaml')).toHaveFocus();
  });

  describe('the table of the totals', () => {
    const table = () => screen.queryByRole('tooltip');
    afterEach(() => void vi.useRealTimers());

    /** Stops the clock once the totals show, so the pointer rests only as long as a test says. */
    const showWithClock = async () => {
      show([api]);
      const button = await totals();
      vi.useFakeTimers();
      return { button, rest: (ms: number) => act(() => vi.advanceTimersByTime(ms)) };
    };

    it('stays closed under a pointer that only crosses the totals, and leaves Escape alone', async () => {
      const { button, rest } = await showWithClock();
      const onKey = vi.fn();
      window.addEventListener('keydown', onKey);
      fireEvent.pointerEnter(button);
      rest(200);
      expect(table()).not.toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onKey).toHaveBeenCalled();
      window.removeEventListener('keydown', onKey);
      fireEvent.pointerLeave(button);
      rest(1000);
      expect(table()).not.toBeInTheDocument();
    });

    it('stays open under the pointer when the focus leaves the totals', async () => {
      const { button, rest } = await showWithClock();
      act(() => button.focus());
      fireEvent.pointerEnter(button);
      rest(1000);
      act(() => button.blur());
      expect(table()).toBeInTheDocument();
    });

    it('stays open while the pointer goes from the totals to the table, and closes after', async () => {
      const { button, rest } = await showWithClock();
      expect(table()).not.toBeInTheDocument();
      fireEvent.pointerEnter(button);
      rest(1000);
      fireEvent.pointerOut(button, { relatedTarget: table() });
      expect(table()).toBeInTheDocument();
      fireEvent.pointerOut(table()!, { relatedTarget: document.body });
      expect(table()).not.toBeInTheDocument();
    });

    it('opens when the keyboard focuses the totals, and closes when the focus leaves', async () => {
      show([api]);
      const button = await totals();
      const user = userEvent.setup();
      act(() => screen.getByRole('link', { name: '#120' }).focus());
      await user.tab();
      expect(button).toHaveFocus();
      expect(table()).toBeInTheDocument();
      await user.tab();
      expect(table()).not.toBeInTheDocument();
    });

    it('closes on a click, so it does not cover the file list', async () => {
      const { button, rest } = await showWithClock();
      fireEvent.pointerEnter(button);
      rest(1000);
      expect(table()).toBeInTheDocument();
      fireEvent.click(button);
      rest(1000);
      expect(table()).not.toBeInTheDocument();
    });

    it('closes on Escape, which then does nothing else', async () => {
      show([api]);
      const onKey = vi.fn();
      window.addEventListener('keydown', onKey);
      const user = userEvent.setup();
      const file = await screen.findByTitle('retry.go');
      file.focus();
      await user.hover(await totals());
      await screen.findByRole('tooltip');
      await user.keyboard('{Escape}');
      expect(table()).not.toBeInTheDocument();
      expect(file).toHaveFocus();
      expect(onKey).not.toHaveBeenCalled();
      await user.keyboard('{Escape}');
      expect(onKey).toHaveBeenCalled();
      window.removeEventListener('keydown', onKey);
    });

    it('leaves Escape to an open menu', async () => {
      show([api]);
      const user = userEvent.setup();
      const menu = document.body.appendChild(document.createElement('div'));
      menu.dataset.section = 'dialogs';
      const item = menu.appendChild(document.createElement('button'));
      const onKey = vi.fn();
      item.addEventListener('keydown', onKey);
      await user.hover(await totals());
      await screen.findByRole('tooltip');
      item.focus();
      await user.keyboard('{Escape}');
      expect(onKey).toHaveBeenCalled();
      menu.remove();
    });

    it('leaves Escape to a text field', async () => {
      show([api]);
      const user = userEvent.setup();
      const field = document.body.appendChild(document.createElement('textarea'));
      const onKey = vi.fn();
      field.addEventListener('keydown', onKey);
      await user.hover(await totals());
      await screen.findByRole('tooltip');
      field.focus();
      await user.keyboard('{Escape}');
      expect(onKey).toHaveBeenCalled();
      field.remove();
    });
  });

  it('marks a total as incomplete when the daemon did not count a large file', async () => {
    const large = diffFile({ tooLarge: true, hunks: [], additions: 0, deletions: 0 });
    show([{ ...api, diff: [large] }]);
    expect(await totals()).toHaveTextContent(/\+0 -0\s*incomplete/);
    expect(await totals()).toHaveAccessibleDescription(/1 file is too large to count/);
  });

  it('shows no totals for a folder without changes', async () => {
    show([{ diff: [], changes: [] }]);
    expect(await screen.findByText('No changes against the base branch.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Total changes' })).not.toBeInTheDocument();
  });
});
