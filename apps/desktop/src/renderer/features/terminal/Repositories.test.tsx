import type { ComponentProps } from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { artifact, pullRequest } from '../../stories/fixtures.ts';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { issueItem, prItem, pullRequestDetail } from '../../test/git.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { Repositories } from './Repositories.tsx';

const open = (repo: string, number: number, title = 'Change ' + number) =>
  prItem(number, { repo, title, url: `https://github.com/${repo}/pull/${number}` });
const merged = (repo: string, number: number, title?: string) => ({
  ...open(repo, number, title),
  pullRequest: pullRequestDetail({ state: 'merged' }),
});
const numbers = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

function show(props: Partial<ComponentProps<typeof Repositories>>) {
  installBridge({
    'sessions.list': () => [session(), session({ id: 's2', title: 'Nightly job' })],
  });
  renderWithQueries(
    <Repositories
      items={[]}
      artifacts={[]}
      openArtifact={async () => {}}
      sessionId={null}
      open={undefined}
      showSession={undefined}
      onOpenThreads={() => {}}
      asked={null}
      other={undefined}
      focus={null}
      onFocused={undefined}
      visible
      {...props}
    />,
  );
  return userEvent.setup();
}

const heading = (name: string) => screen.getByRole('button', { name: new RegExp('^' + name) });
const links = () => screen.queryAllByRole('link').map((link) => link.getAttribute('aria-label'));

describe('Repositories', () => {
  it('shows checks and opens threads for a child pull request without a parent artifact', async () => {
    const registeredUrl = 'https://github.com/acme/widgets/pull/5';
    const child = prItem(5, {
      ownerSessionId: 's2',
      sessionIds: ['s2'],
      url: registeredUrl + '#issuecomment-456',
      registration: { url: registeredUrl, title: 'Fix login' },
      pullRequestStatus: pullRequest({
        reviewDecision: 'changes_requested',
        checks: { total: 1, passed: 0, failed: 1, running: 0, failing: ['lint'] },
        unresolvedThreads: 1,
      }),
    });
    const onOpenThreads = vi.fn();
    const user = show({ items: [child], sessionId: 's1', onOpenThreads });
    expect(screen.getByText('lint failed')).toBeVisible();
    expect(screen.getByText('Changes requested')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '1 unresolved thread' }));
    expect(onOpenThreads).toHaveBeenCalledWith(child.url);
  });

  it.each(['parent', 'child'])(
    'keeps the in-app pull request alongside Files when the %s registers first',
    async (first) => {
      const url = 'https://github.com/acme/widgets/pull/5';
      const files = url + '/files';
      const item = prItem(5, {
        url: first === 'parent' ? files : url,
        registration: { url, title: 'Fix login' },
        sessionIds: ['s1', 's2'],
      });
      const open = vi.fn();
      const user = show({
        items: [item],
        sessionId: 's1',
        artifacts: [artifact({ id: 8, kind: 'pr', url: files, title: 'Review target' })],
        open,
      });
      expect(screen.getByRole('link', { name: /Review target/ })).toHaveAttribute('href', files);
      const pull = screen.getByRole('link', { name: /Add widget export/ });
      expect(pull).toHaveAttribute('href', url);
      await user.click(pull);
      expect(open).toHaveBeenCalledWith(item.url);
    },
  );

  it('opens a child issue in Git even when another session registered a comment first', async () => {
    const registeredUrl = 'https://github.com/acme/widgets/issues/12';
    const child = issueItem(12, {
      ownerSessionId: 's2',
      sessionIds: ['s2'],
      url: registeredUrl + '#issuecomment-456',
      registration: { url: registeredUrl, title: 'Fix login' },
      fetchedAt: null,
      issue: null,
      title: '',
    });
    const open = vi.fn();
    const user = show({ items: [child], sessionId: 's1', open });
    const link = screen.getByRole('link', { name: /Issue #12, Fix login/ });
    expect(link).toHaveAttribute('href', registeredUrl);
    await user.click(link);
    expect(open).toHaveBeenCalledWith(child.url);
  });

  it('keeps child status when the parent registers the same pull request before a poll', () => {
    const child = prItem(5, {
      ownerSessionId: 's2',
      sessionIds: ['s1', 's2'],
      pullRequestStatus: pullRequest({ unresolvedThreads: 1 }),
    });
    show({
      items: [child],
      sessionId: 's1',
      artifacts: [artifact({ id: 8, kind: 'pr', url: child.url, title: 'Review target' })],
    });
    expect(screen.getByRole('button', { name: '1 unresolved thread' })).toBeVisible();
  });

  it('opens the pull request in Git when another session registered it before a child linked to Files', async () => {
    const child = prItem(5, {
      ownerSessionId: 's2',
      sessionIds: ['s2'],
      registration: { url: 'https://github.com/acme/widgets/pull/5/files', title: 'Files' },
    });
    const open = vi.fn();
    const user = show({ items: [child], sessionId: 's1', open });
    const link = screen.getByRole('link', { name: /PR #5/ });
    expect(link).toHaveAttribute('href', child.url);
    await user.click(link);
    expect(open).toHaveBeenCalledWith(child.url);
  });

  it('labels only the files link with its registered title before the first read', () => {
    const url = 'https://github.com/acme/widgets/pull/5';
    const files = url + '/files';
    const item = prItem(5, {
      title: '',
      fetchedAt: null,
      pullRequest: null,
      registration: { url: files, title: 'Review files' },
    });
    show({
      items: [item],
      sessionId: 's1',
      artifacts: [artifact({ id: 8, kind: 'pr', url: files, title: 'Review files' })],
    });
    expect(screen.getByRole('link', { name: /Review files/ })).toHaveAttribute('href', files);
    expect(screen.getByRole('link', { name: /github.com/ })).toHaveAttribute('href', url);
  });

  it('opens the repositories with open work and closes the others', async () => {
    const user = show({
      items: [merged('acme/alpha', 1), open('acme/web', 2), merged('acme/web', 1)],
    });
    expect(heading('web')).toHaveAccessibleName('web 1 open 1 merged');
    expect(heading('web')).toHaveAttribute('aria-expanded', 'true');
    expect(heading('alpha')).toHaveAttribute('aria-expanded', 'false');
    expect(links()).toEqual(['PR #2, Change 2, Open']);
    await user.click(heading('alpha'));
    expect(links()).toEqual(['PR #2, Change 2, Open', 'PR #1, Change 1, Merged']);
    await user.click(heading('web'));
    expect(links()).toEqual(['PR #1, Change 1, Merged']);
  });

  it('shows merged items ten at a time behind their count, and hides them again', async () => {
    const items = [open('acme/web', 40), ...numbers(12).map((i) => merged('acme/web', i))];
    const user = show({ items });
    await user.click(screen.getByRole('button', { name: '12 merged' }));
    expect(links()).toHaveLength(11);
    await user.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(links()).toHaveLength(13);
    await user.click(screen.getByRole('button', { name: '12 merged' }));
    expect(links()).toHaveLength(1);
  });

  it('keeps the focus in place when the count opens the merged items', async () => {
    const user = show({ items: [open('acme/web', 40), merged('acme/web', 1)] });
    await user.click(screen.getByRole('button', { name: '1 merged' }));
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('link', { name: /PR #1,/ })).toHaveFocus();
  });

  it('shows the latest merged items of the first repository when nothing is open', () => {
    show({ items: [...numbers(7).map((i) => merged('acme/web', i)), merged('acme/zeta', 1)] });
    expect(links()).toHaveLength(5);
    expect(links()[0]).toBe('PR #7, Change 7, Merged');
    expect(screen.getByRole('button', { name: 'Show 2 more' })).toBeVisible();
    expect(heading('zeta')).toHaveAttribute('aria-expanded', 'false');
  });

  it('offers a search only with more than four repositories', () => {
    show({ items: numbers(4).map((i) => open('acme/r' + i, i)) });
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('finds items by repository, title, number and session', async () => {
    const user = show({
      items: [
        ...numbers(5).map((i) => open('acme/r' + i, i)),
        { ...merged('acme/r1', 30, 'Old export'), ownerSessionId: 's2', sessionIds: ['s2'] },
      ],
    });
    const search = screen.getByRole('searchbox');
    for (const [words, found] of [
      ['r3', 'PR #3, Change 3, Open'],
      ['change 4', 'PR #4, Change 4, Open'],
      ['#5', 'PR #5, Change 5, Open'],
      ['nightly', 'PR #30, Old export, Merged'],
    ]) {
      await user.clear(search);
      await user.type(search, words!);
      expect(links()).toEqual([found]);
    }
    expect(screen.getByText('Nightly job')).toBeVisible();
    await user.type(search, ' nothing');
    expect(screen.getByText('Nothing matches the search.')).toBeVisible();
  });

  it('shows each merged item that the search finds, and hides them again after it', async () => {
    const user = show({
      items: [
        ...numbers(5).map((i) => open('acme/r' + i, i)),
        ...numbers(12).map((i) => merged('acme/r1', 100 + i, 'Old export')),
      ],
    });
    const search = screen.getByRole('searchbox');
    await user.type(search, 'r1');
    expect(links()).toHaveLength(13);
    await user.clear(search);
    expect(links()).toHaveLength(5);
    expect(screen.getByRole('button', { name: '12 merged' })).toBeVisible();
  });

  it('names the repositories of a project that have no item', () => {
    show({
      items: [open('acme/web', 1)],
      checkouts: ['web', 'docs', 'infra'].map((name) => ({ name, path: '/work/' + name })),
    });
    expect(screen.getByText(/No pull requests or issues yet in/)).toHaveTextContent('docs, infra');
    expect(screen.getByText('docs')).toHaveAttribute('title', '/work/docs');
  });

  it('finds a repository that has no item', async () => {
    const user = show({
      checkouts: ['web', 'docs', 'infra', 'api', 'site'].map((name) => ({
        name,
        path: '/work/' + name,
      })),
    });
    const search = screen.getByRole('searchbox');
    await user.type(search, 'docs');
    const line = screen.getByText(/No pull requests or issues yet in/);
    expect(line).toHaveTextContent(/in docs$/);
    expect(screen.queryByText('Nothing matches the search.')).toBeNull();
    await user.type(search, 'x');
    expect(line).not.toBeInTheDocument();
    expect(screen.getByText('Nothing matches the search.')).toBeVisible();
  });

  it('lists pull requests and issues of a repository together under All', async () => {
    const user = show({ items: [prItem(7), issueItem(8)] });
    await user.click(
      within(screen.getByRole('group', { name: 'Filter' })).getByRole('button', { name: 'All' }),
    );
    expect(links()).toEqual(['Issue #8, Export widgets, Open', 'PR #7, Add widget export, Open']);
  });

  it('shows a requested merged item, and leaves the other merged items behind their count', () => {
    const items = [open('acme/web', 3), merged('acme/web', 2), merged('acme/web', 1)];
    show({
      sessionId: 's1',
      items,
      artifacts: [
        {
          id: 9,
          sessionId: 's1',
          kind: 'pr',
          title: 'Change 1',
          url: items[2]!.url,
          path: null,
          savedCopy: false,
          createdAt: 1,
          pr: null,
        },
      ],
      asked: { id: 1, sessionId: 's1', artifactIds: [9], note: 'Look.', at: 1 },
    });
    expect(links()).toEqual(['PR #3, Change 3, Open', 'PR #1, Change 1, Merged']);
  });
});
