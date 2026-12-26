import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Change, ChangeFile, Workspace } from '@sessionhub/protocol';
import { diffFile, thread, workspace as testWorkspace } from '../../test/changes.ts';
import { installBridge } from '../../test/bridge.ts';
import { claimMove } from '../../keys/FocusZones.tsx';
import { FileNav, type FileRef } from './FileNav.tsx';

const file = (path: string): ChangeFile => ({
  path,
  role: 'core',
  foldReason: null,
  readOrder: null,
  note: null,
  noteBy: null,
  tests: [],
  uncovered: null,
  reviewed: false,
});

const workspace = (changes: Change[], patch: Partial<Workspace> = {}): Workspace => ({
  sessionId: 's',
  root: '/repo',
  name: 'repo',
  isGit: true,
  base: 'abc123',
  baseRef: 'origin/main',
  branch: 'feat/retries',
  diff: [],
  changes,
  coverageAt: null,
  coverageStale: false,
  ...patch,
});

const group = (
  id: string,
  title: string,
  files: ChangeFile[],
  kind: Change['kind'] = 'explained',
): Change => ({
  id,
  title,
  summary: kind === 'landed' ? 'main has or had these files as they are here.' : '',
  kind,
  tooBig: false,
  files,
});

const reviewed = (path: string): ChangeFile => ({ ...file(path), reviewed: true });

function Selecting({ workspaces }: { workspaces: Workspace[] }) {
  const [selected, setSelected] = useState<FileRef | null>(null);
  return (
    <FileNav workspaces={workspaces} threads={[]} selected={selected} onSelect={setSelected} />
  );
}

const fileButton = (name: string) => screen.queryByRole('button', { name: new RegExp(name) });
const head = (title: string) =>
  screen.getByRole('button', { name: title }).closest<HTMLElement>('[data-group-head]')!;

describe('FileNav', () => {
  it('names the branch and the pull request under each group', async () => {
    installBridge({});
    const openUrl = vi.spyOn(window.sessionhub!, 'openUrl');
    const url = 'https://github.com/test/widgets-api/pull/7';
    render(
      <FileNav
        workspaces={[
          workspace([group('c1', 'Retry restores', [file('retry.go')])], {
            pullRequest: { number: 7, url, state: 'open' },
          }),
        ]}
        threads={[]}
        selected={null}
        onSelect={vi.fn()}
      />,
    );
    expect(head('Retry restores')).toHaveTextContent('feat/retries · #7 open');
    await userEvent.setup().click(screen.getByRole('link', { name: '#7' }));
    expect(openUrl).toHaveBeenCalledWith(url);
  });

  it('names the branch that the changes are compared against when there is no pull request', () => {
    render(
      <FileNav
        workspaces={[workspace([group('c1', 'Retry restores', [file('retry.go')])])]}
        threads={[]}
        selected={null}
        onSelect={vi.fn()}
      />,
    );
    expect(head('Retry restores')).toHaveTextContent('feat/retries · against main');
  });

  it('adds the folder name to the line when the view shows several folders', () => {
    render(
      <FileNav
        workspaces={[
          workspace([group('c1', 'Retry restores', [file('retry.go')])]),
          {
            ...workspace([group('c2', 'Chart values', [file('values.yaml')])]),
            root: '/charts',
            name: 'charts',
          },
        ]}
        threads={[]}
        selected={null}
        onSelect={vi.fn()}
      />,
    );
    expect(head('Chart values')).toHaveTextContent('charts · feat/retries · against main');
  });

  it('opens a folded group at its first file that is not reviewed, and folds it on a second click', async () => {
    render(
      <Selecting
        workspaces={[
          workspace([
            group('c1', 'Retry restores', [reviewed('a.go'), reviewed('b.go')]),
            group('c2', 'Backoff', [reviewed('c.go'), file('d.go'), file('e.go')]),
          ]),
        ]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Fold Backoff' }));
    expect(fileButton('d\\.go')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Backoff' }));
    expect(fileButton('d\\.go')).toHaveAttribute('aria-current', 'true');
    await user.click(screen.getByRole('button', { name: 'Backoff' }));
    expect(fileButton('d\\.go')).not.toBeInTheDocument();
  });

  it('folds and unfolds a group with its arrow without opening a file', async () => {
    const onSelect = vi.fn();
    render(
      <FileNav
        workspaces={[workspace([group('c1', 'Retry restores', [file('retry.go')])])]}
        threads={[]}
        selected={null}
        onSelect={onSelect}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Fold Retry restores' }));
    expect(fileButton('retry\\.go')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unfold Retry restores' }));
    expect(fileButton('retry\\.go')).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('counts the reviewed files of a group, and starts a fully reviewed group folded', () => {
    render(
      <FileNav
        workspaces={[
          workspace([
            group('c1', 'Retry restores', [reviewed('a.go'), file('b.go')]),
            group('c2', 'Backoff', [reviewed('c.go')]),
          ]),
        ]}
        threads={[]}
        selected={null}
        onSelect={vi.fn()}
      />,
    );
    expect(head('Retry restores')).toHaveTextContent('1 of 2');
    expect(head('Backoff')).toHaveTextContent('reviewed');
    expect(fileButton('c\\.go')).not.toBeInTheDocument();
  });

  it('folds a group once its last file is marked reviewed', () => {
    const view = (last: ChangeFile) => (
      <FileNav
        workspaces={[workspace([group('c1', 'Retry restores', [reviewed('a.go'), last])])]}
        threads={[]}
        selected={{ root: '/repo', path: 'b.go' }}
        onSelect={vi.fn()}
      />
    );
    const { rerender } = render(view(file('b.go')));
    expect(fileButton('b\\.go')).toBeInTheDocument();
    rerender(view(reviewed('b.go')));
    expect(fileButton('b\\.go')).not.toBeInTheDocument();
  });

  it('opens a folded group when the file on screen moves into it', () => {
    const view = (path: string | null) => (
      <FileNav
        workspaces={[
          workspace([
            group('c1', 'Retry restores', [file('a.go')]),
            group('c2', 'Backoff', [reviewed('c.go')]),
          ]),
        ]}
        threads={[]}
        selected={path ? { root: '/repo', path } : null}
        onSelect={vi.fn()}
      />
    );
    const { rerender } = render(view('a.go'));
    expect(fileButton('c\\.go')).not.toBeInTheDocument();
    rerender(view('c.go'));
    expect(fileButton('c\\.go')).toBeInTheDocument();
  });

  it('marks the group of the file on screen as the current one', () => {
    render(
      <FileNav
        workspaces={[
          workspace([
            group('c1', 'Retry restores', [file('a.go')]),
            group('c2', 'Backoff', [file('c.go')]),
          ]),
        ]}
        threads={[]}
        selected={{ root: '/repo', path: 'c.go' }}
        onSelect={vi.fn()}
      />,
    );
    expect(head('Backoff')).toHaveAttribute('data-current');
    expect(head('Retry restores')).not.toHaveAttribute('data-current');
  });

  it('folds the files that main already has until the group is opened', async () => {
    render(
      <FileNav
        workspaces={[
          workspace([
            group('c1', 'Retry restores', [file('retry.go')]),
            group('landed', 'On main already', [file('merged.go')], 'landed'),
          ]),
        ]}
        threads={[]}
        selected={null}
        onSelect={vi.fn()}
      />,
    );
    expect(head('On main already')).toHaveTextContent(
      'main has or had these files as they are here.',
    );
    expect(head('On main already')).toHaveTextContent('1 file');
    expect(fileButton('merged\\.go')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Unfold On main already' }));
    expect(fileButton('merged\\.go')).toBeInTheDocument();
  });

  it('shows a merged folder that main fully has as one folded line', async () => {
    const url = 'https://github.com/test/widgets-api/pull/11';
    render(
      <FileNav
        workspaces={[
          workspace([group('landed', 'On main already', [file('a.go'), file('b.go')], 'landed')], {
            pullRequest: { number: 11, url, state: 'merged' },
          }),
        ]}
        threads={[]}
        selected={null}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'On main already' })).not.toBeInTheDocument();
    expect(head('Merged, nothing to review')).toHaveTextContent('feat/retries · #11 merged');
    expect(head('Merged, nothing to review')).toHaveTextContent('2 files');
    expect(fileButton('a\\.go')).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Unfold Merged, nothing to review' }));
    expect(fileButton('a\\.go')).toBeInTheDocument();
  });

  describe('test files', () => {
    const tested = (path: string, testPath: string): ChangeFile => ({
      ...file(path),
      tests: [{ testPath, notes: [], check: 'unchecked', checkedAt: null }],
    });
    const groups = () => [
      workspace([
        group('c1', 'Retry restores', [
          tested('retry.go', 'retry_test.go'),
          file('retry_test.go'),
          file('clock.go'),
        ]),
      ]),
    ];

    it('hides the test of a code file until that code file is open, and names how many it has', async () => {
      render(<Selecting workspaces={groups()} />);
      expect(fileButton('retry_test\\.go')).not.toBeInTheDocument();
      expect(fileButton('retry\\.go')).toHaveTextContent('1 test');
      await userEvent.setup().click(fileButton('retry\\.go')!);
      const test = fileButton('retry_test\\.go')!;
      expect(test).toBeInTheDocument();
      expect(test.closest('ul')!.closest('li')).toContainElement(fileButton('retry\\.go'));
    });

    it('keeps the test shown while the test itself is open, and hides it when another file opens', async () => {
      render(<Selecting workspaces={groups()} />);
      const user = userEvent.setup();
      await user.click(fileButton('retry\\.go')!);
      await user.click(fileButton('retry_test\\.go')!);
      expect(fileButton('retry_test\\.go')).toHaveAttribute('aria-current', 'true');
      await user.click(fileButton('clock\\.go')!);
      expect(fileButton('retry_test\\.go')).not.toBeInTheDocument();
    });

    it('shows a test as a normal row when its code file is not in the group', () => {
      render(
        <FileNav
          workspaces={[
            workspace([
              group('c1', 'Retry restores', [tested('retry.go', 'retry_test.go')]),
              group('c2', 'Tests', [file('retry_test.go')]),
            ]),
          ]}
          threads={[]}
          selected={null}
          onSelect={vi.fn()}
        />,
      );
      expect(fileButton('retry_test\\.go')).toBeInTheDocument();
      expect(fileButton('retry\\.go')).not.toHaveTextContent('1 test');
    });
  });

  describe('the keyboard', () => {
    const groups = () => [
      workspace([
        group('c1', 'Retry restores', [
          {
            ...file('retry.go'),
            tests: [{ testPath: 'retry_test.go', notes: [], check: 'unchecked', checkedAt: null }],
          },
          file('retry_test.go'),
          file('clock.go'),
        ]),
        group('c2', 'Backoff', [reviewed('backoff.go'), file('jitter.go')]),
        group('landed', 'On main already', [file('merged.go')], 'landed'),
      ]),
    ];
    const name = (title: string) => screen.getByRole('button', { name: title });
    const focusName = (title: string) => act(() => name(title).focus());
    const move = (step: 'up' | 'down') => {
      let claimed = false;
      act(() => {
        claimed = claimMove(document.activeElement!, step);
      });
      return claimed;
    };

    it('moves between the group names with Shift and an arrow, the files on main included', () => {
      render(<Selecting workspaces={groups()} />);
      focusName('Retry restores');
      expect(move('down')).toBe(true);
      expect(name('Backoff')).toHaveFocus();
      expect(move('down')).toBe(true);
      expect(name('On main already')).toHaveFocus();
      expect(move('up')).toBe(true);
      expect(name('Backoff')).toHaveFocus();
    });

    it('leaves Shift and an arrow to the window at the first and the last group', () => {
      render(<Selecting workspaces={groups()} />);
      focusName('On main already');
      expect(move('down')).toBe(false);
      focusName('Retry restores');
      expect(move('up')).toBe(false);
    });

    it('moves to the next group from a file with Shift Down', async () => {
      render(<Selecting workspaces={groups()} />);
      await userEvent.setup().click(fileButton('clock\\.go')!);
      expect(move('down')).toBe(true);
      expect(name('Backoff')).toHaveFocus();
    });

    it('enters a group with Enter at its first file that is not reviewed, without folding it', async () => {
      render(<Selecting workspaces={groups()} />);
      focusName('Backoff');
      await userEvent.setup().keyboard('{Enter}');
      expect(fileButton('jitter\\.go')).toHaveFocus();
      expect(fileButton('jitter\\.go')).toHaveAttribute('aria-current', 'true');
    });

    it('enters a folded group with the right arrow', async () => {
      render(<Selecting workspaces={groups()} />);
      focusName('On main already');
      await userEvent.setup().keyboard('{ArrowRight}');
      expect(fileButton('merged\\.go')).toHaveFocus();
    });

    it('folds and unfolds a group with Space on its name', async () => {
      render(<Selecting workspaces={groups()} />);
      focusName('Backoff');
      const user = userEvent.setup();
      await user.keyboard(' ');
      expect(fileButton('jitter\\.go')).not.toBeInTheDocument();
      expect(name('Backoff')).toHaveFocus();
      await user.keyboard(' ');
      expect(fileButton('jitter\\.go')).toBeInTheDocument();
    });

    it('opens the next and the previous file with the arrows, the tests of the open code file included', async () => {
      render(<Selecting workspaces={groups()} />);
      const user = userEvent.setup();
      await user.click(fileButton('retry\\.go')!);
      await user.keyboard('{ArrowDown}');
      expect(fileButton('retry_test\\.go')).toHaveFocus();
      expect(fileButton('retry_test\\.go')).toHaveAttribute('aria-current', 'true');
      await user.keyboard('{ArrowDown}');
      expect(fileButton('clock\\.go')).toHaveFocus();
      expect(fileButton('clock\\.go')).toHaveAttribute('aria-current', 'true');
      await user.keyboard('{ArrowDown}');
      expect(fileButton('clock\\.go')).toHaveFocus();
      await user.keyboard('{ArrowUp}');
      expect(fileButton('retry\\.go')).toHaveFocus();
    });

    it('goes back to the group name with Escape or the left arrow', async () => {
      render(<Selecting workspaces={groups()} />);
      const user = userEvent.setup();
      await user.click(fileButton('clock\\.go')!);
      await user.keyboard('{Escape}');
      expect(name('Retry restores')).toHaveFocus();
      await user.click(fileButton('clock\\.go')!);
      await user.keyboard('{ArrowLeft}');
      expect(name('Retry restores')).toHaveFocus();
    });
  });

  describe('the headings of the pull requests', () => {
    const url = 'https://github.com/test/widgets-api/pull/7';
    const retries = (patch: Partial<Workspace> = {}) =>
      workspace(
        [
          group('c1', 'Retry restores', [reviewed('retry.go'), file('clock.go')]),
          group('c2', 'Backoff', [file('jitter.go')]),
          group('landed', 'On main already', [file('old.go')], 'landed'),
        ],
        {
          pullRequest: { number: 7, url, state: 'open', title: 'Retry failed restores' },
          ...patch,
        },
      );
    const design = workspace([group('d1', 'Describe the retries', [file('design.md')])], {
      root: '/design',
      name: 'design',
      branch: 'docs/retries',
      pullRequest: null,
    });
    const merged = workspace([group('landed', 'On main already', [file('names.go')], 'landed')], {
      root: '/names',
      name: 'names',
      pullRequest: { number: 3, url, state: 'merged', title: 'Name the parts' },
    });
    const idle = { threads: [], selected: null, onSelect: vi.fn() };
    const onScreen: FileRef = { root: '/repo', path: 'retry.go' };
    function List({
      workspaces,
      first = onScreen,
    }: {
      workspaces: Workspace[];
      first?: FileRef | null;
    }) {
      const [selected, setSelected] = useState<FileRef | null>(first);
      return (
        <FileNav
          byPullRequest
          workspaces={workspaces}
          threads={[]}
          selected={selected}
          onSelect={setSelected}
        />
      );
    }
    const groupNames = () =>
      [...document.querySelectorAll('[data-group-title]')].map((title) => title.textContent);

    it('names the pull request once, with its state, branches and progress', async () => {
      installBridge({});
      const openUrl = vi.spyOn(window.sessionhub!, 'openUrl');
      render(<List workspaces={[retries()]} />);
      const heading = head('Retry failed restores');
      expect(heading).toHaveTextContent('open · feat/retries → main');
      expect(heading).toHaveTextContent('1 of 3');
      expect(head('Retry restores')).not.toHaveTextContent('feat/retries');
      await userEvent.setup().click(screen.getByRole('link', { name: '#7' }));
      expect(openUrl).toHaveBeenCalledWith(url);
    });

    it('puts work without a pull request and merged work under the open pull requests', () => {
      render(<List workspaces={[design, merged, retries()]} />);
      expect(groupNames()).toEqual([
        'Retry failed restores',
        'Retry restores',
        'Backoff',
        'On main already',
        'No pull request yet',
        'Name the parts',
      ]);
      expect(head('No pull request yet')).toHaveTextContent('design · docs/retries → main');
    });

    it('starts with only the section of the file on screen open', () => {
      const other = retries({ root: '/other', name: 'other' });
      render(
        <List workspaces={[retries(), other, design]} first={{ ...onScreen, root: '/other' }} />,
      );
      const folds = screen.getAllByRole('button', { name: /(Fold|Unfold) (Retry failed|No pull)/ });
      expect(folds.map((fold) => fold.getAttribute('aria-expanded'))).toEqual([
        'false',
        'true',
        'false',
      ]);
    });

    it('keeps a section open when the file on screen moves to another one', async () => {
      render(<List workspaces={[retries(), design]} />);
      await userEvent.setup().click(screen.getByRole('button', { name: 'No pull request yet' }));
      expect(fileButton('design\\.md')).toHaveAttribute('aria-current', 'true');
      expect(fileButton('retry\\.go')).toBeInTheDocument();
    });

    describe('several merged and closed pull requests', () => {
      const finished = (number: number, state: 'merged' | 'closed', files: ChangeFile[]) =>
        workspace(
          [group(`c${number}`, `Part ${number}`, files, state === 'merged' ? 'landed' : undefined)],
          {
            root: `/pr-${number}`,
            name: `pr-${number}`,
            pullRequest: { number, url, state, title: `Finish ${number}` },
          },
        );
      const both = [
        finished(3, 'merged', [file('names.go')]),
        finished(4, 'closed', [reviewed('queue.go'), file('worker.go')]),
      ];
      const name = (title: string) => screen.getByRole('button', { name: title });

      it('share one folded heading that counts them and their files to review', async () => {
        render(<List workspaces={[...both, retries()]} />);
        expect(groupNames().at(-1)).toBe('1 merged, 1 closed');
        expect(head('1 merged, 1 closed')).toHaveTextContent('1 of 2');
        await userEvent.setup().click(name('1 merged, 1 closed'));
        expect(groupNames().slice(-3)).toEqual(['1 merged, 1 closed', 'Finish 3', 'Finish 4']);
        expect(fileButton('retry\\.go')).toHaveAttribute('aria-current', 'true');
      });

      it('leave out the state that none of them has', () => {
        const merged = [3, 5].map((number) => finished(number, 'merged', [file('names.go')]));
        render(<List workspaces={[...merged, retries()]} />);
        expect(head('2 merged')).toHaveTextContent('2 files');
      });

      it('have no shared heading when the list holds nothing else', () => {
        render(<List workspaces={both} first={null} />);
        expect(groupNames()).toEqual(['Finish 3', 'Finish 4']);
      });

      it('open down to a file that is opened from elsewhere', () => {
        const list = (selected: FileRef) => (
          <FileNav
            byPullRequest
            workspaces={[...both, retries()]}
            threads={[]}
            selected={selected}
            onSelect={vi.fn()}
          />
        );
        const { rerender } = render(list(onScreen));
        rerender(list({ root: '/pr-3', path: 'names.go' }));
        expect(fileButton('names\\.go')).toHaveAttribute('aria-current', 'true');
        expect(fileButton('worker\\.go')).not.toBeInTheDocument();
      });

      it('keep the file on screen in view when its pull request joins them', () => {
        const list = (state: 'open' | 'merged') => {
          const own = finished(3, state === 'open' ? 'closed' : 'merged', [file('names.go')]);
          return (
            <FileNav
              byPullRequest
              workspaces={[
                { ...own, pullRequest: { ...own.pullRequest!, state } },
                both[1]!,
                retries(),
              ]}
              threads={[]}
              selected={{ root: '/pr-3', path: 'names.go' }}
              onSelect={vi.fn()}
            />
          );
        };
        const { rerender } = render(list('open'));
        expect(fileButton('names\\.go')).toHaveAttribute('aria-current', 'true');
        rerender(list('merged'));
        expect(name('1 merged, 1 closed')).toBeInTheDocument();
        expect(fileButton('names\\.go')).toHaveAttribute('aria-current', 'true');
      });

      it('keep the file on screen in view when the last open pull request merges', () => {
        const list = (state: 'open' | 'merged', selected: FileRef) => {
          const last = finished(9, 'merged', [file('last.go')]);
          return (
            <FileNav
              byPullRequest
              workspaces={[...both, { ...last, pullRequest: { ...last.pullRequest!, state } }]}
              threads={[]}
              selected={selected}
              onSelect={vi.fn()}
            />
          );
        };
        const { rerender } = render(list('open', { root: '/pr-9', path: 'last.go' }));
        const names = { root: '/pr-3', path: 'names.go' };
        rerender(list('open', names));
        expect(fileButton('names\\.go')).toHaveAttribute('aria-current', 'true');
        rerender(list('merged', names));
        expect(groupNames()).toEqual(['Finish 3', 'Finish 4', 'Finish 9']);
        expect(fileButton('names\\.go')).toHaveAttribute('aria-current', 'true');
      });

      it('keep what the owner opened in them while their heading is folded', async () => {
        const list = (state: 'open' | 'merged') => {
          const joins = finished(5, 'closed', [file('joins.go')]);
          return [both[0]!, { ...joins, pullRequest: { ...joins.pullRequest!, state } }, retries()];
        };
        const { rerender } = render(<List workspaces={list('open')} />);
        const user = userEvent.setup();
        await user.click(name('Unfold Finish 3'));
        expect(fileButton('names\\.go')).toBeInTheDocument();
        rerender(<List workspaces={list('merged')} />);
        expect(fileButton('names\\.go')).not.toBeInTheDocument();
        await user.click(name('2 merged'));
        expect(fileButton('names\\.go')).toBeInTheDocument();
        expect(fileButton('joins\\.go')).not.toBeInTheDocument();
        await user.click(name('2 merged'));
        await user.click(name('2 merged'));
        expect(fileButton('names\\.go')).toBeInTheDocument();
      });

      it('take the focus at the first of them with Enter, and give it back with Shift Up', async () => {
        render(<List workspaces={[...both, retries()]} />);
        act(() => name('1 merged, 1 closed').focus());
        await userEvent.setup().keyboard('{Enter}');
        expect(name('Finish 3')).toHaveFocus();
        act(() => void claimMove(document.activeElement!, 'up'));
        expect(name('1 merged, 1 closed')).toHaveFocus();
      });
    });

    it('moves from the totals of a folder without a heading to its groups', () => {
      render(
        <FileNav byPullRequest totals workspaces={[{ ...design, diff: [diffFile()] }]} {...idle} />,
      );
      act(() => screen.getByRole('button', { name: '+2 -2' }).focus());
      act(() => void claimMove(document.activeElement!, 'down'));
      expect(screen.getByRole('button', { name: 'Describe the retries' })).toHaveFocus();
    });

    it('starts a merged pull request folded, and shows its files when it opens', async () => {
      render(<List workspaces={[retries(), merged]} />);
      expect(head('Name the parts')).toHaveTextContent('1 file');
      expect(fileButton('names\\.go')).not.toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Name the parts' }));
      expect(fileButton('names\\.go')).toHaveAttribute('aria-current', 'true');
    });

    it('starts a fully reviewed pull request folded', () => {
      const done = retries({ changes: [group('c1', 'Retry restores', [reviewed('retry.go')])] });
      render(<List workspaces={[done]} />);
      expect(head('Retry failed restores')).toHaveTextContent('reviewed');
      expect(groupNames()).toEqual(['Retry failed restores']);
    });

    it('opens a folded pull request at its first file that is not reviewed', async () => {
      render(<List workspaces={[retries()]} />);
      const user = userEvent.setup();
      const title = screen.getByRole('button', { name: 'Retry failed restores' });
      await user.click(title);
      expect(fileButton('clock\\.go')).not.toBeInTheDocument();
      await user.click(title);
      expect(fileButton('clock\\.go')).toHaveAttribute('aria-current', 'true');
    });

    describe('a fully reviewed pull request', () => {
      const done = () =>
        retries({ changes: [group('c1', 'Retry restores', [reviewed('retry.go')])] });

      it('shows the file that a click on its heading opens', async () => {
        render(<List workspaces={[done()]} />);
        await userEvent
          .setup()
          .click(screen.getByRole('button', { name: 'Retry failed restores' }));
        expect(fileButton('retry\\.go')).toHaveAttribute('aria-current', 'true');
      });

      it('moves the focus to that file with Enter', async () => {
        render(<List workspaces={[done()]} />);
        act(() => screen.getByRole('button', { name: 'Retry failed restores' }).focus());
        await userEvent.setup().keyboard('{Enter}');
        expect(fileButton('retry\\.go')).toHaveFocus();
      });

      it('shows a file that is opened from elsewhere', () => {
        const list = (selected: FileRef | null) => (
          <FileNav
            byPullRequest
            workspaces={[done()]}
            threads={[]}
            selected={selected}
            onSelect={vi.fn()}
          />
        );
        const { rerender } = render(list(null));
        rerender(list({ root: '/repo', path: 'retry.go' }));
        expect(fileButton('retry\\.go')).toHaveAttribute('aria-current', 'true');
      });
    });

    it('unfolds when another file of the pull request opens from elsewhere', async () => {
      const list = (path: string) => (
        <FileNav
          byPullRequest
          workspaces={[retries()]}
          threads={[]}
          selected={{ root: '/repo', path }}
          onSelect={vi.fn()}
        />
      );
      const { rerender } = render(list('clock.go'));
      await userEvent.setup().click(screen.getByRole('button', { name: 'Retry failed restores' }));
      expect(fileButton('clock\\.go')).not.toBeInTheDocument();
      rerender(list('jitter.go'));
      expect(fileButton('jitter\\.go')).toHaveAttribute('aria-current', 'true');
    });

    it('unfolds the group of the next file when Enter goes to it from an open heading', async () => {
      render(<List workspaces={[retries()]} />);
      const user = userEvent.setup();
      await user.click(fileButton('clock\\.go')!);
      await user.click(screen.getByRole('button', { name: 'Fold Retry restores' }));
      expect(fileButton('clock\\.go')).not.toBeInTheDocument();
      act(() => screen.getByRole('button', { name: 'Retry failed restores' }).focus());
      await user.keyboard('{Enter}');
      expect(fileButton('clock\\.go')).toHaveFocus();
    });

    it('moves with Shift and an arrow between the headings and the group names', () => {
      render(<List workspaces={[retries()]} />);
      const title = (name: string) => screen.getByRole('button', { name });
      act(() => title('Retry failed restores').focus());
      act(() => void claimMove(document.activeElement!, 'down'));
      expect(title('Retry restores')).toHaveFocus();
      act(() => void claimMove(document.activeElement!, 'up'));
      expect(title('Retry failed restores')).toHaveFocus();
    });

    it('says that a folder has no changes', async () => {
      render(<List workspaces={[retries(), { ...design, changes: [] }]} />);
      expect(head('No pull request yet')).toHaveTextContent('no changes');
      await userEvent.setup().click(screen.getByRole('button', { name: 'No pull request yet' }));
      expect(screen.getByText('No changes against the base branch.')).toBeInTheDocument();
    });

    it('names a folder on its base branch, without a branch, or without git for what it is', () => {
      const folder = (name: string, patch: Partial<Workspace>) => ({
        ...design,
        root: `/${name}`,
        name,
        ...patch,
      });
      render(
        <List
          workspaces={[
            retries(),
            folder('charts', { branch: 'main' }),
            folder('detached', { branch: null }),
            folder('notes', { isGit: false, branch: null, baseRef: null, changes: [] }),
          ]}
        />,
      );
      const lines = [...document.querySelectorAll('[data-group-head]')].map((el) => el.textContent);
      expect(lines).toContain('No pull request yetcharts · main0 of 1');
      expect(lines).toContain('No pull request yetdetached · against main0 of 1');
      expect(lines).toContain('notesno git');
    });

    it('names a pull request by its number when an older daemon sends no title', () => {
      render(<List workspaces={[retries({ pullRequest: { number: 7, url, state: 'open' } })]} />);
      expect(head('Pull request')).toHaveTextContent('Pull request#7');
    });

    it('shows no headings when no folder has a pull request', () => {
      render(<List workspaces={[design]} />);
      expect(groupNames()).toEqual(['Describe the retries']);
      expect(head('Describe the retries')).toHaveTextContent('docs/retries · against main');
    });
  });

  it('counts the open threads and shows the line counts of each file', () => {
    const threads = [
      thread({ id: 1 }),
      thread({ id: 2 }),
      thread({ id: 3, resolved: true }),
      thread({ id: 4, path: 'other.go' }),
    ];
    render(
      <FileNav
        workspaces={[testWorkspace({ diff: [diffFile({ additions: 3, deletions: 1 })] })]}
        threads={threads}
        selected={null}
        onSelect={vi.fn()}
      />,
    );
    const row = screen.getByRole('button', { name: /retry\.go.*2 open comments/ });
    expect(row).toHaveTextContent('+3 -1');
  });
});
