import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { GitView as GitViewData, HostItem, HostState } from '@sessionhub/protocol';
import type { Move } from '../../keys/focus-map.ts';
import { claimMove } from '../../keys/FocusZones.tsx';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import {
  issueDetail,
  issueItem,
  prItem,
  pullRequestDetail,
  waitingComment,
} from '../../test/git.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { GitBrowser, GitView } from './GitView.tsx';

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

const from = (item: HostItem, id: string): HostItem => ({
  ...item,
  ownerSessionId: id,
  sessionIds: [id],
});

/** Shows the Git tab of s1, which has the child sessions c1 "Write the notes" and c2 "Fix import". */
function showTree(items: HostItem[], onShowSession?: (sessionId: string) => void) {
  installBridge({
    'git.get': () => view(items),
    'sessions.list': () => [
      session({ id: 's1' }),
      session({ id: 'c1', title: 'Write the notes', parentId: 's1' }),
      session({ id: 'c2', title: 'Fix import', parentId: 's1' }),
    ],
  });
  renderWithQueries(<GitView sessionId="s1" {...(onShowSession ? { onShowSession } : {})} />);
}

const list = () => screen.getByRole('navigation', { name: 'Pull requests and issues' });
const numbers = (root: HTMLElement) =>
  within(root)
    .getAllByRole('button', { name: /#\d+/ })
    .map((row) => row.textContent?.match(/#\d+/)?.[0]);

const rowOf = (name: RegExp) =>
  within(screen.getByRole('navigation', { name: 'Pull requests and issues' })).getByRole('button', {
    name,
  });

/** Chooses the All filter, for a test of the whole list: the list opens on the pull requests. */
const showAll = async () => userEvent.click(await screen.findByRole('radio', { name: 'All' }));

describe('GitView', () => {
  it('keeps the filters and empty list in Navigation when a session has no items', async () => {
    show(view([]));
    const empty = await screen.findByText(
      'The pull requests and issues of the session appear here.',
    );
    const navigation = screen.getByRole('region', { name: 'Navigation' });
    expect(navigation).toContainElement(empty);
    expect(within(navigation).getAllByRole('radio')).toHaveLength(5);
    expect(navigation).not.toContainElement(screen.getByText('Select a pull request or an issue.'));
  });

  it('opens on the pull requests when the list has one', async () => {
    show(view([issueItem(7), prItem(5), prItem(9, { title: 'Fix import' })]));
    await screen.findByRole('button', { name: /#5/ });
    expect(numbers(list())).toEqual(['#5', '#9']);
    expect(screen.getByRole('radio', { name: 'Pull requests' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'false');
  });

  it('opens on All when the list has only issues', async () => {
    show(view([issueItem(7), issueItem(8)]));
    await screen.findByRole('button', { name: /#7/ });
    expect(numbers(list())).toEqual(['#7', '#8']);
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Pull requests' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('keeps the filter that the owner chose when the last pull request leaves the list', async () => {
    let items = [prItem(5), issueItem(7)];
    installBridge({ 'git.get': () => view(items) });
    const { client } = renderWithQueries(<GitView sessionId="s1" />);
    await userEvent.click(await screen.findByRole('radio', { name: 'Pull requests' }));
    items = [issueItem(7)];
    await act(() => client.invalidateQueries({ queryKey: keys.git('s1') }));
    expect(await screen.findByText('Nothing here for this filter.')).toBeVisible();
    expect(screen.getByRole('radio', { name: 'Pull requests' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('stays on the pull requests when a target opens one of them', async () => {
    installBridge({ 'git.get': () => view([issueItem(7), prItem(5), prItem(9)]) });
    renderWithQueries(<GitView sessionId="s1" target={{ key: prItem(9).key, nonce: 1 }} />);
    await screen.findByRole('button', { name: /#9/ });
    expect(numbers(list())).toEqual(['#5', '#9']);
  });

  it('shows all when a target opens an issue, so that its row is in the list', async () => {
    installBridge({ 'git.get': () => view([issueItem(7), prItem(5)]) });
    renderWithQueries(<GitView sessionId="s1" target={{ key: issueItem(7).key, nonce: 1 }} />);
    await screen.findByRole('button', { name: /#7/ });
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'true');
    expect(numbers(list())).toContain('#5');
  });

  it('names the whole repository on a row under a phase, so that equal names stay apart', async () => {
    installBridge({});
    const other = prItem(5, {
      key: 'github:other/widgets#5',
      url: 'https://github.com/other/widgets/pull/5',
      repo: 'other/widgets',
    });
    renderWithQueries(
      <GitBrowser
        sessionId=""
        view={view([prItem(5), other])}
        error={null}
        isFetching={false}
        sessions={[]}
        phases={[{ id: 'p', title: 'Export', urls: [prItem(5).url, other.url], sessionIds: [] }]}
      />,
    );
    await screen.findByRole('button', { name: /acme\/widgets#5/ });
    expect(screen.getByRole('button', { name: /other\/widgets#5/ })).toBeVisible();
  });

  it('lists the items with their number, title and red count, and opens the first', async () => {
    show(view([prItem(5, { waiting: [waitingComment()] }), issueItem(7)]));
    expect(await screen.findByRole('button', { name: /#5\s*Add widget export/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(within(list()).getByLabelText('1 wait for you')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Add widget export #5');
  });

  it('shows the count of the list row as the same badge in the Summary', async () => {
    show(
      view([
        prItem(5, {
          waiting: [waitingComment()],
          autoFixed: [
            { id: 'C1', threadId: 'T1', at: 50 },
            { id: 'C2', threadId: 'T2', at: 60 },
          ],
        }),
      ]),
    );
    const row = await screen.findByRole('button', { name: /#5\s*Add widget export/ });
    const summary = screen.getByRole('tabpanel');
    for (const label of ['1 wait for you', '2 Auto-fixed']) {
      expect(within(row).getByLabelText(label)).toHaveTextContent(/^\d$/);
      expect(within(summary).getByLabelText(label).outerHTML).toBe(
        within(row).getByLabelText(label).outerHTML,
      );
    }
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
    await showAll();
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
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Issues' })).toHaveAttribute('aria-checked', 'true');
    expect(rowOf(/#7/)).toBeInTheDocument();
  });

  it('keeps the open item when it leaves the filter, until the owner chooses a filter', async () => {
    const user = userEvent.setup();
    const second = prItem(9, { title: 'Fix import', waiting: [waitingComment()] });
    let items = [prItem(5, { waiting: [waitingComment()] }), second];
    installBridge({ 'git.get': () => view(items) });
    const { client } = renderWithQueries(<GitView sessionId="s1" />);
    await user.click(await screen.findByRole('radio', { name: 'Waits for me' }));
    items = [prItem(5), second];
    await act(() => client.invalidateQueries({ queryKey: keys.git('s1') }));
    await waitFor(() => expect(numbers(list())).toEqual(['#9']));
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('#5');
    await user.click(screen.getByRole('radio', { name: 'Waits for me' }));
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('#9');
  });

  it('keeps the list reachable with Tab when a filter hides the selected item', async () => {
    const user = userEvent.setup();
    show(view([prItem(5), issueItem(7)]));
    await user.click(await screen.findByRole('button', { name: /#5/ }));
    await user.click(screen.getByRole('radio', { name: 'Issues' }));
    expect(rowOf(/#7/)).toHaveAttribute('tabindex', '0');
  });

  it('shows no session heading, menu or name while every item belongs to the session', async () => {
    showTree([prItem(5), issueItem(7)]);
    await screen.findByRole('button', { name: /#5/ });
    expect(within(list()).queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Session/ })).not.toBeInTheDocument();
    expect(screen.getByRole('article')).not.toHaveTextContent('from session');
  });

  it('groups the items by session, with the session of the tab first', async () => {
    showTree([from(prItem(9), 'c2'), from(prItem(8), 'c1'), prItem(5), from(issueItem(7), 'c2')]);
    await screen.findByRole('heading', { name: 'Write the notes' });
    await showAll();
    expect(
      within(list())
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(['This session', 'Fix import', 'Write the notes']);
    expect(numbers(within(list()).getByRole('region', { name: 'Fix import' }))).toEqual([
      '#9',
      '#7',
    ]);
    expect(numbers(list())).toEqual(['#5', '#9', '#7', '#8']);
    // Each heading has the state dot of its session, as a session has in the sidebar.
    expect(
      within(within(list()).getByRole('region', { name: 'Fix import' })).getByRole('img', {
        name: 'Idle',
      }),
    ).toBeInTheDocument();
    // The first row on the screen opens, not the newest item.
    expect(rowOf(/#5/)).toHaveAttribute('aria-current', 'true');
  });

  it('moves with Up and Down through the rows of every group, in the order on the screen', async () => {
    const user = userEvent.setup();
    showTree([from(prItem(9), 'c2'), prItem(5), from(issueItem(7), 'c2')]);
    await showAll();
    (await screen.findByRole('button', { name: /#5/ })).focus();
    await user.keyboard('{ArrowDown}');
    expect(rowOf(/#9/)).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(rowOf(/#7/)).toHaveFocus();
    await user.keyboard('{Home}');
    expect(rowOf(/#5/)).toHaveFocus();
  });

  it('narrows the list to one session with the Session menu, together with the filter', async () => {
    const user = userEvent.setup();
    showTree([from(prItem(9), 'c2'), from(prItem(8), 'c1'), prItem(5), from(issueItem(7), 'c2')]);
    await showAll();
    await user.click(await screen.findByRole('button', { name: /^Session/ }));
    expect(screen.getAllByRole('menuitemradio').map((entry) => entry.textContent)).toEqual([
      '✓All sessions4',
      'This session1',
      'Fix import2',
      'Write the notes1',
    ]);
    await user.click(screen.getByRole('menuitemradio', { name: /Fix import/ }));
    expect(screen.getByRole('button', { name: 'Session: Fix import' })).toHaveTextContent(
      'Fix import',
    );
    expect(numbers(list())).toEqual(['#9', '#7']);

    await user.click(screen.getByRole('radio', { name: 'Issues' }));
    expect(numbers(list())).toEqual(['#7']);
    await user.click(screen.getByRole('button', { name: /^Session/ }));
    expect(screen.getByRole('menuitemradio', { name: /Fix import/ })).toHaveTextContent(
      'Fix import1',
    );
    await user.click(screen.getByRole('menuitemradio', { name: /All sessions/ }));
    expect(numbers(list())).toEqual(['#7']);
    await user.click(screen.getByRole('radio', { name: 'All' }));
    expect(numbers(list())).toEqual(['#5', '#9', '#7', '#8']);
  });

  it('identifies a sole child source without a redundant session menu', async () => {
    showTree([from(prItem(9), 'c2')]);
    await screen.findByRole('button', { name: /#9/ });
    expect(within(list()).getByRole('heading', { name: 'Fix import' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Session' })).toBeNull();
  });

  it('uses the same repository for different capitalizations of the same slug', async () => {
    showTree([prItem(1, { repo: 'Acme/Widgets' }), issueItem(2)]);
    await screen.findByRole('button', { name: /#1/ });
    await showAll();
    expect(screen.queryByRole('button', { name: 'Repository' })).toBeNull();
    expect(numbers(list())).toEqual(['#1', '#2']);
  });

  it('combines repositories, sources and waiting entries, including an empty intersection', async () => {
    const user = userEvent.setup();
    showTree([
      prItem(1),
      from(prItem(2, { repo: 'other/widgets', waiting: [waitingComment()] }), 'c1'),
      from(issueItem(3), 'c1'),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Repository', expanded: false }));
    await user.click(screen.getByRole('menuitemradio', { name: /other\/widgets/ }));
    expect(numbers(list())).toEqual(['#2']);
    await user.click(screen.getByRole('radio', { name: 'Waits for me' }));
    await user.click(screen.getByRole('button', { name: 'Session' }));
    await user.click(screen.getByRole('menuitemradio', { name: /This session/ }));
    expect(screen.getByText('Nothing here for this filter.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(numbers(list())).toEqual(['#1', '#2', '#3']);
  });

  it('keeps selection and follows the displayed order across repository groups', async () => {
    const user = userEvent.setup();
    showTree([
      prItem(1),
      from(prItem(2, { repo: 'other/widgets' }), 'c1'),
      from(issueItem(3), 'c1'),
    ]);
    await showAll();
    await user.click(await screen.findByRole('button', { name: /#1/ }));
    await user.click(
      within(screen.getByRole('group', { name: 'Group by' })).getByRole('button', {
        name: 'Repository',
      }),
    );
    expect(numbers(list())).toEqual(['#1', '#3', '#2']);
    const child = within(list()).getAllByRole('region', { name: 'Write the notes' });
    expect(child).toHaveLength(2);
    for (const group of child)
      expect(within(group).getByRole('img', { name: 'Idle' })).toBeVisible();
    expect(rowOf(/#1/)).toHaveAttribute('aria-current', 'true');
    rowOf(/#1/).focus();
    await user.keyboard('{ArrowDown}');
    expect(rowOf(/#3/)).toHaveFocus();
  });

  it('keeps focus when refresh introduces a second repository', async () => {
    const items = [prItem(1), from(prItem(2), 'c1')];
    installBridge({ 'git.get': () => view(items) });
    const { client } = renderWithQueries(<GitView sessionId="s1" />);
    await showAll();
    const row = await screen.findByRole('button', { name: /#1/ });
    row.focus();
    act(() =>
      client.setQueryData(keys.git('s1'), view([...items, issueItem(3, { repo: 'acme/docs' })])),
    );
    await screen.findByRole('button', { name: /#3/ });
    expect(rowOf(/#1/)).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(rowOf(/#3/)).toHaveFocus();
  });

  it.each([true, false])(
    'keeps unsaved descriptions across filters (explicit selection: %s)',
    async (explicit) => {
      const user = userEvent.setup();
      showTree([prItem(1), from(issueItem(2, { repo: 'acme/docs' }), 'c1')]);
      const row = await screen.findByRole('button', { name: /#1/ });
      if (explicit) await user.click(row);
      await user.click(screen.getByRole('button', { name: 'Edit description' }));
      const editor = screen.getByRole('textbox', { name: 'Description' });
      await user.clear(editor);
      await user.type(editor, 'Unsaved notes');
      await user.click(screen.getByRole('radio', { name: 'Issues' }));
      await user.click(screen.getByRole('button', { name: 'Repository', expanded: false }));
      await user.click(screen.getByRole('menuitemradio', { name: /acme\/docs/ }));
      expect(numbers(list())).toEqual(['#2']);
      await user.click(screen.getByRole('button', { name: 'Clear filters' }));
      expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Unsaved notes');
    },
  );

  it('names the session of an item from another session and opens that session on a click', async () => {
    const user = userEvent.setup();
    const shown: string[] = [];
    showTree([prItem(5), from(prItem(8, { title: 'Release notes' }), 'c1')], (id) =>
      shown.push(id),
    );
    await screen.findByRole('heading', { name: 'Write the notes' });
    expect(screen.getByRole('article')).not.toHaveTextContent('from session');
    await user.click(rowOf(/#8/));
    expect(screen.getByRole('article')).toHaveTextContent('from session Write the notes');
    await user.click(
      within(screen.getByRole('article')).getByRole('button', { name: 'Write the notes' }),
    );
    expect(shown).toEqual(['c1']);
  });

  it('shows a linked item that the chosen session hides', async () => {
    const user = userEvent.setup();
    const linked = {
      url: 'https://github.com/acme/widgets/issues/7',
      repo: 'acme/widgets',
      number: 7,
      title: 'Export widgets',
      closes: true,
    };
    showTree([
      from(prItem(9, { pullRequest: pullRequestDetail({ issues: [linked] }) }), 'c2'),
      from(issueItem(7), 'c1'),
    ]);
    await user.click(await screen.findByRole('button', { name: /^Session/ }));
    await user.click(screen.getByRole('menuitemradio', { name: /Fix import/ }));
    expect(numbers(list())).toEqual(['#9']);
    await user.click(screen.getByRole('link', { name: 'Closes #7 Export widgets' }));
    expect(numbers(list())).toEqual(['#9', '#7']);
    expect(rowOf(/#7/)).toHaveAttribute('aria-current', 'true');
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

/** Runs Shift and an arrow from the focused element, as the key listener of the app does. */
const move = (step: Move) => {
  let claimed = false;
  act(() => {
    claimed = claimMove(document.activeElement!, step);
  });
  return claimed;
};

describe('GitView with the keyboard', () => {
  it('keeps the list on the left in a project without a plan', async () => {
    installBridge({});
    renderWithQueries(
      <GitBrowser
        sessionId=""
        view={view([prItem(5)])}
        error={null}
        isFetching={false}
        sessions={[]}
      />,
    );
    expect(screen.queryByRole('tab', { name: 'Navigation' })).toBeNull();
    expect(screen.getByRole('separator', { name: 'Item list width' })).toBeVisible();
    act(() => rowOf(/#5/).focus());
    expect(move('right')).toBe(true);
    expect(screen.getByRole('link', { name: 'Add widget export' })).toHaveFocus();
  });

  it('goes from a row to the item header with Shift Left and back with Shift Right', async () => {
    show(view([prItem(5), issueItem(7)]));
    const row = await screen.findByRole('button', { name: /#5\s*Add widget export/ });
    act(() => row.focus());
    expect(move('left')).toBe(true);
    expect(screen.getByRole('link', { name: 'Add widget export' })).toHaveFocus();
    expect(move('down')).toBe(true);
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveFocus();
    expect(move('right')).toBe(true);
    expect(row).toHaveFocus();
  });

  it('moves from the main column that the tab shortcut focuses into the item and to the rows', async () => {
    show(view([prItem(5), issueItem(7)]));
    const row = await screen.findByRole('button', { name: /#5\s*Add widget export/ });
    await screen.findByRole('link', { name: 'Add widget export' });
    const main = document.querySelector<HTMLElement>('[data-main-scroller]')!;
    act(() => main.focus());
    expect(move('down')).toBe(true);
    expect(screen.getByRole('link', { name: 'Add widget export' })).toHaveFocus();
    act(() => main.focus());
    expect(move('right')).toBe(true);
    expect(row).toHaveFocus();
  });

  it('keeps the open item on Shift Down from a row that no part move takes', async () => {
    show(view([prItem(5), issueItem(7)]));
    const row = await screen.findByRole('button', { name: /#5\s*Add widget export/ });
    act(() => row.focus());
    await userEvent.setup().keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(row).toHaveFocus();
    expect(row).toHaveAttribute('aria-current', 'true');
  });

  it('goes from the filters to the selected row with Shift Down', async () => {
    show(view([prItem(5), issueItem(7)]));
    const user = userEvent.setup();
    await showAll();
    await user.click(await screen.findByRole('button', { name: /#7\s*Export widgets/ }));
    act(() => screen.getByRole('radio', { name: 'All' }).focus());
    expect(move('down')).toBe(true);
    expect(screen.getByRole('button', { name: /#7\s*Export widgets/ })).toHaveFocus();
    expect(move('up')).toBe(true);
    expect(screen.getByRole('radio', { name: 'All' })).toHaveFocus();
  });

  it('returns to the active filter with Shift Right when the filter has no rows', async () => {
    show(view([prItem(5)]));
    await screen.findByRole('button', { name: /#5/ });
    const filter = screen.getByRole('radio', { name: 'Issues' });
    await userEvent.click(filter);
    expect(screen.getByText('Nothing here for this filter.')).toBeVisible();
    expect(move('left')).toBe(true);
    expect(move('right')).toBe(true);
    expect(filter).toHaveFocus();
  });

  it('reaches Group by before the Repository and Session menus with Shift Down', async () => {
    showTree([prItem(5), from(prItem(6, { repo: 'acme/docs' }), 'c1')]);
    const grouping = await screen.findByRole('group', { name: 'Group by' });
    act(() => screen.getByRole('radio', { name: 'All' }).focus());
    move('down');
    expect(within(grouping).getByRole('button', { name: 'Session' })).toHaveFocus();
    for (const name of ['Repository', 'Session']) {
      move('down');
      expect(screen.getByRole('button', { name, expanded: false })).toHaveFocus();
    }
    move('down');
    expect(rowOf(/#5/)).toHaveFocus();
  });

  it('passes through the Session menu between the filters and the rows', async () => {
    showTree([prItem(5), from(prItem(6), 'c1')]);
    act(() => screen.getByRole('radio', { name: 'All' }).focus());
    await screen.findByRole('button', { name: /^Session/ });
    expect(move('down')).toBe(true);
    expect(screen.getByRole('button', { name: /^Session/ })).toHaveFocus();
    expect(move('down')).toBe(true);
    expect(rowOf(/#5/)).toHaveFocus();
  });

  it('opens an item at its Summary again for a target that asks for it', async () => {
    installBridge({ 'git.get': () => view([prItem(5)]) });
    const target = { key: prItem(5).key, nonce: 1 };
    const { rerender } = renderWithQueries(<GitView sessionId="s1" target={target} />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'Checks' }));
    rerender(<GitView sessionId="s1" target={{ ...target, summary: true, nonce: 2 }} />);
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
  });

  it('walks the Summary actions with Down and Up', async () => {
    show(view([prItem(5, { waiting: [waitingComment()] })]));
    const actions = within(await screen.findByRole('tabpanel')).getAllByRole('button', {
      name: /Waits for you|Merge|Checks/,
    });
    const user = userEvent.setup();
    act(() => actions[0]!.focus());
    await user.keyboard('{ArrowDown}');
    expect(actions[1]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(actions[0]).toHaveFocus();
  });

  it('walks the commits and the checks with Down', async () => {
    const user = userEvent.setup();
    show(
      view([
        prItem(5, {
          pullRequest: pullRequestDetail({
            commits: [
              { oid: 'aaa1111', message: 'First', author: 'alice', committedAt: 1 },
              { oid: 'bbb2222', message: 'Second', author: 'alice', committedAt: 2 },
            ],
            commitCount: 2,
            checks: [
              { name: 'lint', state: 'failed', url: 'https://example.com/checks/2' },
              { name: 'test', state: 'passed', url: null },
            ],
          }),
        }),
      ]),
    );
    await user.click(await screen.findByRole('tab', { name: 'Commits' }));
    const commits = within(screen.getByRole('tabpanel')).getAllByRole('listitem');
    await user.tab();
    expect(commits[0]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(commits[1]).toHaveFocus();

    await user.click(screen.getByRole('tab', { name: 'Checks' }));
    act(() => screen.getByRole('link', { name: 'lint' }).focus());
    await user.keyboard('{ArrowDown}');
    expect(within(screen.getByRole('tabpanel')).getByText('test')).toHaveFocus();
  });

  it('walks the pull requests of an issue with Down', async () => {
    const user = userEvent.setup();
    const link = (number: number) => ({
      repo: 'acme/widgets',
      number,
      url: `https://github.com/acme/widgets/pull/${number}`,
      title: `Fix ${number}`,
      closes: true,
    });
    show(view([issueItem(7, { issue: issueDetail({ pullRequests: [link(8), link(9)] }) })]));
    await user.click(await screen.findByRole('tab', { name: /Pull requests/ }));
    act(() => screen.getByRole('link', { name: /#8/ }).focus());
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('link', { name: /#9/ })).toHaveFocus();
  });
});
