import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
