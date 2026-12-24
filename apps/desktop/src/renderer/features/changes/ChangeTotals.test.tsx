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
const strip = () => screen.findByRole('list', { name: 'Total changes' });
const entry = async (name: RegExp) => within(await strip()).getByRole('button', { name });

describe('the totals of the Changes tab', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    scrollIntoView.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  it('shows the pull request of a folder with one total of its lines', async () => {
    show([api]);
    expect(await entry(/#120/)).toHaveTextContent(/#120\s*widgets-api\s*\+180 -25/);
  });

  it('describes an entry with the lines and files of each kind', async () => {
    show([api]);
    expect(await entry(/#120/)).toHaveAccessibleDescription(
      /Production code \+100 -20 1 file Tests \+80 -5 1 file Other \+0 -0 0 files/,
    );
  });

  it('shows the name alone for a folder without a pull request', async () => {
    show([web]);
    expect(await entry(/widgets-web/)).toHaveTextContent(/^widgets-web\s*\+6 -2$/);
  });

  it('marks the folder of the open file when there are several', async () => {
    show([api, web]);
    expect(await entry(/widgets-api/)).toHaveAttribute('aria-current', 'true');
    expect(await entry(/widgets-web/)).not.toHaveAttribute('aria-current');
  });

  it('opens the next file to review of a folder, and scrolls the file list to it', async () => {
    show([api, web]);
    await userEvent.setup().click(await entry(/widgets-web/));
    const row = await screen.findByTitle('Row.tsx');
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(scrollIntoView.mock.contexts).toContain(row);
    expect(await entry(/widgets-web/)).toHaveAttribute('aria-current', 'true');
  });

  it('shows the row of the file when its groups are folded and it is open already', async () => {
    const lockfile = workspace({
      ...api,
      diff: [diffFile({ path: 'pnpm-lock.yaml' })],
      changes: [change([changeFile({ path: 'pnpm-lock.yaml', role: 'generated' })])],
    });
    show([lockfile]);
    const user = userEvent.setup();
    await user.click(await entry(/#120/));
    await user.click(screen.getByRole('button', { name: '1 generated or mechanical file' }));
    await user.click(screen.getByRole('button', { name: 'Retry restores' }));
    expect(screen.queryByTitle('pnpm-lock.yaml')).not.toBeInTheDocument();
    scrollIntoView.mockReset();
    await user.click(await entry(/#120/));
    expect(scrollIntoView.mock.contexts).toContain(screen.getByTitle('pnpm-lock.yaml'));
  });

  describe('the table of an entry', () => {
    const table = () => screen.queryByRole('tooltip');
    afterEach(() => void vi.useRealTimers());

    /** Stops the clock once the strip shows, so the pointer rests only as long as a test says. */
    const showWithClock = async () => {
      show([api]);
      const button = await entry(/#120/);
      vi.useFakeTimers();
      return { button, rest: (ms: number) => act(() => vi.advanceTimersByTime(ms)) };
    };

    it('stays closed under a pointer that only crosses the strip, and leaves Escape alone', async () => {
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

    it('stays open under the pointer when the focus leaves the entry', async () => {
      const { button, rest } = await showWithClock();
      act(() => button.focus());
      fireEvent.pointerEnter(button);
      rest(1000);
      act(() => button.blur());
      expect(table()).toBeInTheDocument();
    });

    it('stays open while the pointer goes from the entry to the table, and closes after', async () => {
      const { button, rest } = await showWithClock();
      expect(table()).not.toBeInTheDocument();
      fireEvent.pointerEnter(button);
      rest(1000);
      fireEvent.pointerOut(button, { relatedTarget: table() });
      expect(table()).toBeInTheDocument();
      fireEvent.pointerOut(table()!, { relatedTarget: document.body });
      expect(table()).not.toBeInTheDocument();
    });

    it('opens when the keyboard focuses the entry, and closes when the focus leaves', async () => {
      show([api]);
      await entry(/#120/);
      const user = userEvent.setup();
      await user.tab();
      expect(await entry(/#120/)).toHaveFocus();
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
      await user.hover(await entry(/#120/));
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
      await user.hover(await entry(/#120/));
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
      await user.hover(await entry(/#120/));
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
    expect(await entry(/#120/)).toHaveTextContent(/\+0 -0\s*incomplete/);
    expect(await entry(/#120/)).toHaveAccessibleDescription(/1 file is too large to count/);
  });

  it('has the entries in the order of the file list', async () => {
    show([web, { ...api, pullRequest: { ...pullRequest(130), state: 'merged' } }, api]);
    const names = within(await strip())
      .getAllByRole('button')
      .map((button) => /#\d+|widgets-web/.exec(button.textContent!)![0]);
    expect(names).toEqual(['#120', 'widgets-web', '#130']);
  });

  it('opens a folded pull request in the file list at the file of the entry', async () => {
    const files = [changeFile({ path: 'List.tsx', reviewed: true })];
    show([{ ...web, pullRequest: pullRequest(121), changes: [change(files)] }]);
    const button = await entry(/#121/);
    expect(screen.queryByTitle('List.tsx')).not.toBeInTheDocument();
    await userEvent.click(button);
    expect(scrollIntoView.mock.contexts).toContain(await screen.findByTitle('List.tsx'));
  });

  it('leaves out a folder with no changes', async () => {
    const empty = { root: '/work/empty', name: 'empty', diff: [], changes: [] };
    show([api, empty]);
    expect(within(await strip()).getAllByRole('button')).toHaveLength(1);
  });

  it('shows no strip when no folder has changes', async () => {
    show([{ diff: [], changes: [] }]);
    expect(await screen.findByText('No changes against the base branch.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Total changes' })).not.toBeInTheDocument();
  });
});
