import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { GitView as GitViewData, HostItem, HostState } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { issueItem, prItem, pullRequestDetail, waitingComment } from '../../test/git.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { GitView } from './GitView.tsx';

const github: HostState = {
  host: 'github',
  hostName: 'GitHub',
  error: null,
  rateLimitedUntil: null,
  readAt: 1,
};
const view = (items: HostItem[], hosts = [github]): GitViewData => ({ items, hosts, threads: [] });

function show(data: GitViewData, handlers: Parameters<typeof installBridge>[0] = {}) {
  const bridge = installBridge({ 'git.get': () => data, ...handlers });
  renderWithQueries(<GitView sessionId="s1" />);
  return bridge;
}

const rowOf = (name: RegExp) =>
  within(screen.getByRole('navigation', { name: 'Pull requests and issues' })).getByRole('button', {
    name,
  });

describe('GitView', () => {
  it('lists the items with their number, title and red count, and opens the first', async () => {
    show(view([prItem(5, { waiting: [waitingComment()] }), issueItem(7)]));
    expect(await screen.findByRole('button', { name: /#5\s*Add widget export/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getByLabelText('1 wait for you')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Add widget export #5');
  });

  it('moves through the list with Up and Down, and through the filters with Left and Right', async () => {
    const user = userEvent.setup();
    show(
      view([
        prItem(5, { waiting: [waitingComment()] }),
        issueItem(7),
        prItem(9, { title: 'Fix import' }),
      ]),
    );
    (await screen.findByRole('button', { name: /#5/ })).focus();
    await user.keyboard('{ArrowDown}');
    expect(rowOf(/#7/)).toHaveFocus();
    expect(rowOf(/#7/)).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Export widgets #7');

    screen.getByRole('radio', { name: 'All' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Waits for me' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.queryByRole('button', { name: /#9/ })).not.toBeInTheDocument();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Issues' })).toHaveAttribute('aria-checked', 'true');
    expect(rowOf(/#7/)).toBeInTheDocument();
  });

  it('keeps the list reachable with Tab when a filter hides the selected item', async () => {
    const user = userEvent.setup();
    show(view([prItem(5), issueItem(7)]));
    await user.click(await screen.findByRole('button', { name: /#5/ }));
    await user.click(screen.getByRole('radio', { name: 'Issues' }));
    expect(rowOf(/#7/)).toHaveAttribute('tabindex', '0');
  });

  it('shows a merge conflict in a banner and a Conflicts tab', async () => {
    show(
      view([
        prItem(5, {
          pullRequest: pullRequestDetail({ mergeable: 'conflicting' }),
          mergeStatus: { kind: 'conflicts', text: 'Has conflicts' },
        }),
      ]),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'This branch has conflicts with main.',
    );
    await userEvent.setup().click(screen.getByRole('button', { name: /See the conflicts/ }));
    expect(screen.getByRole('tab', { name: 'Conflicts' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent(
      'GitHub does not say which files have conflicts.',
    );
  });

  it('opens a linked issue in the tab on a click, and in the browser on Shift and a click', async () => {
    const user = userEvent.setup();
    const linked = {
      url: 'https://github.com/acme/widgets/issues/7',
      repo: 'acme/widgets',
      number: 7,
      title: 'Export widgets',
      closes: true,
    };
    const bridge = show(
      view([prItem(5, { pullRequest: pullRequestDetail({ issues: [linked] }) }), issueItem(7)]),
    );
    const chip = await screen.findByRole('link', { name: 'Closes #7 Export widgets' });
    await user.keyboard('{Shift>}');
    await user.click(chip);
    await user.keyboard('{/Shift}');
    expect(bridge.openUrl).toHaveBeenCalledWith(linked.url);
    await user.click(chip);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Export widgets #7');
  });

  it('marks the rows that open the browser with an arrow and says what each does', async () => {
    show(view([prItem(5)]));
    const merge = await screen.findByRole('button', {
      name: /^Merge\s*Ready to merge\s*Merge on GitHub$/,
    });
    expect(merge.querySelector('svg')).not.toBeNull();
    expect(
      screen
        .getByRole('button', { name: /^Checks\s*1 passed\s*See the checks$/ })
        .querySelector('svg'),
    ).toBeNull();
  });

  it('saves an edited description with the text the editor started from', async () => {
    const user = userEvent.setup();
    const saves: unknown[] = [];
    show(view([prItem(5)]), {
      'git.updateDescription': (params) => {
        saves.push(params);
        return null;
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Edit description' }));
    const editor = screen.getByLabelText('Description');
    await user.clear(editor);
    await user.type(editor, 'New text');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Description')).not.toBeInTheDocument());
    expect(saves).toEqual([
      {
        key: 'github:acme/widgets#5',
        body: 'New text',
        expectedBody: 'Adds the **export** button.',
      },
    ]);
  });

  it('keeps the owner text and shows why when the description changed on the host', async () => {
    const user = userEvent.setup();
    show(view([prItem(5)]), {
      'git.updateDescription': () => {
        throw new Error('The description changed on GitHub after you started to edit it.');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Edit description' }));
    await user.type(screen.getByLabelText('Description'), ' More.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The description changed on GitHub');
    expect(screen.getByLabelText('Description')).toHaveValue('Adds the **export** button. More.');
  });

  it('tells how to log in when the host cannot be read', async () => {
    show(view([], [{ ...github, error: 'gh is not logged in. Run gh auth login in a terminal.' }]));
    expect(
      await screen.findByText('gh is not logged in. Run gh auth login in a terminal.'),
    ).toBeInTheDocument();
  });

  it('lists the checks with a link to each', async () => {
    const user = userEvent.setup();
    const bridge = show(view([prItem(5)]));
    await user.click(await screen.findByRole('tab', { name: 'Checks' }));
    await user.click(screen.getByRole('link', { name: 'test' }));
    expect(bridge.openUrl).toHaveBeenCalledWith('https://example.com/checks/1');
  });
});
