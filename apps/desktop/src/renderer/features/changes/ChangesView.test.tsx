import { RpcError } from '@sessionhub/protocol';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateTopic, keys } from '../../api/queries.ts';
import type { Move } from '../../keys/focus-map.ts';
import { claimMove } from '../../keys/FocusZones.tsx';
import { installBridge } from '../../test/bridge.ts';
import userEvent from '@testing-library/user-event';
import {
  change,
  changedLine,
  changeFile,
  changesView,
  diffFile,
  fileContent,
  thread,
  workspace,
} from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ChangesView } from './ChangesView.tsx';
import { fileKey } from './threads.ts';

const frames = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

/** Animation frames that run only when the test steps them, so no wait depends on the speed of the machine. */
function steppedFrames() {
  const queued = new Map<number, FrameRequestCallback>();
  let next = 0;
  const request = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    queued.set(++next, callback);
    return next;
  });
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    queued.delete(id);
  });
  const step = () => {
    const due = [...queued.values()];
    queued.clear();
    due.forEach((callback) => callback(performance.now()));
    return due.length;
  };
  return {
    step,
    /** Runs frames until none is requested, which is when the scroll effect scrolls or gives up. */
    async runUntilIdle() {
      for (let frame = 0; frame < 1000 && queued.size > 0; frame++) {
        await act(async () => {
          step();
        });
      }
      expect(queued.size).toBe(0);
    },
    restore() {
      request.mockRestore();
      cancel.mockRestore();
    },
  };
}

describe('ChangesView', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    scrollIntoView.mockReset();
  });

  it('opens at the first file of the first pull request in the list', async () => {
    const folder = (name: string, number: number | null) =>
      workspace({
        root: `/work/${name}`,
        name,
        diff: [diffFile({ path: `${name}.go` })],
        changes: [change([changeFile({ path: `${name}.go` })])],
        pullRequest: number
          ? { number, url: `https://example.com/${number}`, state: 'open', title: name }
          : null,
      });
    installBridge({
      'changes.get': () =>
        changesView({
          workspaces: [folder('design', null), folder('second', 9), folder('first', 5)],
        }),
      'files.read': () => ({ content: fileContent }),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    expect(await screen.findByRole('button', { name: /^first\.go/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('keeps Navigation open while the file list loads and when the session has no changes', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof changesView>>();
    installBridge({ 'changes.get': () => pending.promise });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    const navigation = () => within(screen.getByRole('region', { name: 'Navigation' }));
    expect(navigation().getByRole('status', { name: 'Loading the changes' })).toBeVisible();
    expect(screen.getByRole('status', { name: 'Loading the file' })).toBeVisible();

    pending.resolve(changesView({ workspaces: [] }));
    expect(await screen.findByText('The session has no changes to show right now.')).toBeVisible();
    expect(navigation().getByRole('navigation', { name: 'Changed files' })).toBeVisible();
  });

  it('keeps the session panel available if the changes fail to load', async () => {
    installBridge({
      'changes.get': () => {
        throw new Error('Cannot read the changes');
      },
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    expect(await screen.findByText('Cannot read the changes')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Navigation', selected: true })).toBeVisible();
    expect(screen.queryByRole('status', { name: 'Loading the changes' })).toBeNull();
  });

  describe('the width of the session panel', () => {
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      localStorage.clear();
    });
    const show = async () => {
      installBridge({
        'changes.get': () => changesView(),
        'files.read': () => ({ content: fileContent }),
      });
      const rendered = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      await screen.findByRole('navigation', { name: 'Changed files' });
      return rendered;
    };
    const handle = () => screen.getByRole('separator', { name: 'Session panel width' });

    it('starts at 400 pixels and widens the file list when dragged left', async () => {
      await show();
      expect(handle()).toHaveAttribute('aria-valuenow', '60');
      fireEvent.pointerDown(handle(), { clientX: 600, pointerId: 1 });
      fireEvent.pointerMove(handle(), { clientX: 500, pointerId: 1 });
      fireEvent.pointerUp(handle(), { pointerId: 1 });
      expect(handle()).toHaveAttribute('aria-valuenow', '50');
    });

    it('keeps the width for the next time the view opens', async () => {
      const first = await show();
      fireEvent.keyDown(handle(), { key: 'ArrowRight' });
      first.unmount();
      await show();
      expect(handle()).toHaveAttribute('aria-valuenow', '62');
    });
  });

  describe('a changed test file', () => {
    const testPath = 'retry_test.go';
    const view = () =>
      changesView({
        workspaces: [
          workspace({
            diff: [diffFile(), diffFile({ path: testPath })],
            changes: [
              change([
                changeFile({
                  tests: [
                    {
                      testPath,
                      notes: [{ line: 20, text: 'Retries a restore that fails twice' }],
                      check: 'unchecked',
                      checkedAt: null,
                    },
                  ],
                }),
                changeFile({ path: testPath, role: 'test' }),
              ]),
            ],
          }),
        ],
      });
    const show = (focus: { threadId: number; nonce: number } | null = null) => {
      const shown = view();
      installBridge({
        'changes.get': () =>
          focus ? { ...shown, threads: [thread({ id: 3, path: testPath })] } : shown,
        'files.read': () => ({ content: fileContent }),
      });
      renderWithQueries(<ChangesView sessionId="s1" focus={focus} />);
    };
    const filePath = () => document.querySelector('header + div code')?.textContent;

    it('opens with its diff, its Reviewed box, the agent notes, and a way back to its code file', async () => {
      show();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: /^retry\.go/ }));
      await user.click(await screen.findByRole('button', { name: /retry_test\.go/ }));
      expect(filePath()).toBe(testPath);
      expect(screen.getByRole('button', { name: 'Diff' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('checkbox', { name: 'Reviewed' })).toBeInTheDocument();
      expect(await screen.findByText('Retries a restore that fails twice')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Back to retry\.go/ }));
      expect(filePath()).toBe('retry.go');
    });

    it('opens the changed test from the tests of its code file with its diff', async () => {
      show();
      await userEvent
        .setup()
        .click(await screen.findByRole('button', { name: 'Open the test code' }));
      expect(filePath()).toBe(testPath);
      expect(screen.getByRole('button', { name: 'Diff' })).toBeInTheDocument();
    });

    it('opens a comment on the changed test in the test file with its diff', async () => {
      show({ threadId: 3, nonce: 1 });
      await waitFor(() => expect(filePath()).toBe(testPath));
      expect(screen.getByRole('button', { name: 'Diff' })).toBeInTheDocument();
    });
  });

  it('shows the count of uncovered lines only in the diff that marks them', async () => {
    const file = changeFile({
      uncovered: [
        [5, 5],
        [20, 20],
      ],
    });
    installBridge({
      'changes.get': () => changesView({ workspaces: [workspace({ changes: [change([file])] })] }),
      'files.read': () => ({ content: fileContent }),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    expect(await screen.findByText('2 uncovered lines')).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Whole file' }));
    expect(screen.queryByText('2 uncovered lines')).toBeNull();
  });

  it('keeps the coverage key when Whole file falls back to the diff', async () => {
    const file = changeFile({ uncovered: [[5, 5]] });
    installBridge({
      'changes.get': () => changesView({ workspaces: [workspace({ changes: [change([file])] })] }),
      'files.read': () => {
        throw new Error('Cannot read source');
      },
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await screen.findByTitle(/No test ran this line/);
    await userEvent.click(screen.getByRole('button', { name: 'Whole file' }));
    expect(screen.getByTitle(/No test ran this line/)).toBeVisible();
    expect(screen.getByText('1 uncovered line')).toBeVisible();
  });

  it('jumps to the chosen open comment even when its file is folded', async () => {
    const path = 'internal/generated.go';
    const view = changesView({
      workspaces: [
        workspace({
          changes: [change([changeFile(), changeFile({ path, role: 'generated' })])],
          diff: [diffFile(), diffFile({ path })],
        }),
      ],
      threads: [
        thread({ id: 1, path, fromLine: null, toLine: null }),
        thread({ id: 2, path, fromLine: 19, toLine: 20 }),
        thread({ id: 3, path, resolved: true }),
      ],
    });
    installBridge({
      'changes.get': () => view,
      'files.read': () => ({ content: fileContent }),
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '2 open comments' }));
    const nav = within(screen.getByRole('navigation', { name: 'Changed files' }));
    expect(nav.getByRole('button', { name: /generated.go.*Whole file/ })).toBeVisible();
    await user.click(nav.getByRole('button', { name: /generated.go.*Lines 19-20/ }));
    const target = await screen.findByRole('region', { name: /Comment.*Lines 19-20/ });
    await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(target));
    expect(target).toHaveFocus();
    expect(nav.getByTitle('2 open comments')).toBeVisible();
    act(() =>
      client.setQueryData(keys.changes('s1'), {
        ...view,
        threads: view.threads.map((item) => ({ ...item, resolved: true })),
      }),
    );
    await waitFor(() => expect(nav.queryByRole('button', { name: /open comments?/ })).toBeNull());
  });

  it('shows the row of the open file again when a comment on it is opened from a folded group', async () => {
    const pullRequest = {
      number: 7,
      url: 'https://github.com/a/b/pull/7',
      state: 'merged' as const,
    };
    const folders = [
      workspace({ root: '/work/open', pullRequest: { ...pullRequest, state: 'open' } }),
      workspace({ root: '/work/first', pullRequest }),
      workspace({ root: '/work/second', pullRequest }),
    ];
    const threads = [thread({ id: 1, root: '/work/first' })];
    installBridge({
      'changes.get': () => changesView({ workspaces: folders, threads }),
      'files.read': () => ({ content: fileContent }),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '1 open comment' }));
    const comment = screen.getByRole('button', { name: /retry.go.*Line 20/ });
    const current = () => document.querySelector('[data-file-key][aria-current="true"]');
    await user.click(comment);
    expect(current()).toHaveAttribute('data-file-key', fileKey('/work/first', 'retry.go'));
    await user.click(screen.getByRole('button', { name: 'Fold 2 merged' }));
    expect(current()).toBeNull();
    await user.click(comment);
    expect(current()).toHaveAttribute('data-file-key', fileKey('/work/first', 'retry.go'));
  });

  it('keeps the reply draft when switching between an oversized diff and the whole file', async () => {
    const sent = Promise.withResolvers<ReturnType<typeof thread>>();
    installBridge({
      'changes.get': () =>
        changesView({
          workspaces: [workspace({ diff: [diffFile({ tooLarge: true, hunks: [] })] })],
          threads: [thread()],
        }),
      'files.read': () => ({ content: fileContent }),
      'threads.reply': () => sent.promise,
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '1 open comment' }));
    await user.click(screen.getByRole('button', { name: /retry.go.*Line 20/ }));
    const comment = await screen.findByRole('region', { name: /Comment.*Line 20/ });
    await waitFor(() => expect(comment).toHaveFocus());
    const reply = () => screen.getByRole('textbox', { name: 'Reply to the session' });
    await user.type(reply(), 'What about the retry limit?');
    await user.click(screen.getByRole('button', { name: 'Whole file' }));
    await screen.findByRole('button', { name: 'Select line 20' });
    expect(reply()).toHaveValue('What about the retry limit?');
    await user.click(screen.getByRole('button', { name: 'Diff' }));
    expect(reply()).toHaveValue('What about the retry limit?');
    await user.type(reply(), '{Enter}');
    await user.click(screen.getByRole('button', { name: 'Whole file' }));
    await act(async () => sent.resolve(thread()));
    expect(reply()).toHaveValue('');
  });

  it('prevents a duplicate reply and shows a send error after the thread moves', async () => {
    const sent = Promise.withResolvers<ReturnType<typeof thread>>();
    const send = vi.fn(() => sent.promise);
    installBridge({
      'changes.get': () => changesView({ threads: [thread({ fromLine: 10, toLine: 10 })] }),
      'files.read': () => ({ content: fileContent }),
      'threads.reply': send,
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    const user = userEvent.setup();
    const reply = () => screen.getByRole('textbox', { name: 'Reply to the session' });
    await screen.findByRole('button', { name: 'Select line 20' });
    await user.type(reply(), 'Why here?{Enter}');
    await user.click(screen.getByRole('button', { name: 'Whole file' }));
    await screen.findByRole('button', { name: 'Select line 10' });
    await user.type(reply(), '{Enter}');
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => sent.reject(new Error('Reply failed')));
    expect(await screen.findByText('Reply failed')).toBeVisible();
    expect(reply()).toHaveValue('Why here?');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'false');
  });

  it('marks comments waiting for a session reply and opens them even without a diff', async () => {
    const waiting = thread({
      path: 'old.go',
      messages: [
        {
          id: 1,
          threadId: 1,
          author: 'you',
          authorName: 'You',
          body: 'Why retry?',
          at: 1,
          postedToHost: false,
          fromTranscript: false,
        },
      ],
    });
    installBridge({
      'changes.get': () => changesView({ threads: [waiting, thread({ id: 2 })] }),
      'files.read': () => ({ content: fileContent }),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '2 open comments' }));
    const entry = screen.getByRole('button', { name: /old.go.*Line 20.*Waiting.*Why retry/ });
    const first = screen.getByRole('button', { name: /retry.go.*Line 20/ });
    expect(first.compareDocumentPosition(entry)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await user.click(entry);
    expect(await screen.findByText('This file has no changes now.')).toBeVisible();
    expect(await screen.findByRole('region', { name: /Comment.*Line 20/ })).toBeVisible();
  });

  it('scrolls to a requested thread once, and not again on a data update', async () => {
    const view = changesView({ threads: [thread({ id: 7 })] });
    installBridge({
      'changes.get': () => view,
      'files.read': () => ({ content: fileContent }),
    });
    const onFocusHandled = vi.fn();
    const { client } = renderWithQueries(
      <ChangesView
        sessionId="s1"
        focus={{ threadId: 7, nonce: 1 }}
        onFocusHandled={onFocusHandled}
      />,
    );
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(onFocusHandled).toHaveBeenCalled();

    const updated = { ...view, threads: [thread({ id: 7 }), thread({ id: 8, toLine: 5 })] };
    act(() => client.setQueryData(keys.changes('s1'), updated));
    await frames();
    expect(document.getElementById('thread-8')).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['/work/repo', '/work/repo/child/.././retry.go'],
    ['/work/repo', '/work/other/../repo//retry.go'],
    ['C:\\work\\repo', 'c:/work/REPO/child\\..\\.\\Retry.go'],
    ['C:\\work\\repo', 'C:/../../work/repo/retry.go'],
    ['\\\\files\\team\\repo', '//FILES/team/../../repo/./retry.go'],
  ])('resolves dot segments for %s before choosing the workspace for %s', async (root, path) => {
    const { request } = installBridge({
      'changes.get': () =>
        changesView({
          workspaces: [
            workspace({ root: root + '/child', sessionId: 'child' }),
            workspace({ root }),
          ],
        }),
      'files.read': () => ({ content: fileContent }),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={{ path, nonce: 1 }} />);
    await screen.findByRole('button', { name: 'Diff' });
    expect(request).toHaveBeenCalledWith('files.read', { sessionId: 's1', root, path: 'retry.go' });
  });

  it('keeps the threads of an unchanged file in the deepest matching worktree', async () => {
    const root = '/work/widgets-api/child';
    const child = workspace({ root, sessionId: 'child', changes: [] });
    const { request } = installBridge({
      'changes.get': () =>
        changesView({
          workspaces: [workspace(), child],
          threads: [thread({ id: 7, root, sessionId: 'child', path: 'guide.txt' })],
        }),
      'files.read': () => ({ content: 'Guide contents' }),
    });
    renderWithQueries(
      <ChangesView sessionId="s1" focus={{ path: root + '/guide.txt', nonce: 1 }} />,
    );
    await screen.findByText('Guide contents');
    expect(document.getElementById('thread-7')).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('files.read', {
      sessionId: 'child',
      root,
      path: 'guide.txt',
    });
  });

  it.each(['too_large', 'invalid'])(
    'offers an external action for an oversized preview (%s)',
    async (code) => {
      installBridge({
        'changes.get': () => changesView(),
        'files.read': () => {
          throw new RpcError('big.txt is too large to show', code);
        },
      });
      const open = vi.spyOn(window.sessionhub!, 'openPath');
      renderWithQueries(<ChangesView sessionId="s1" focus={{ path: 'big.txt', nonce: 1 }} />);
      await screen.findByText('big.txt is too large to show');
      await userEvent.click(screen.getByRole('button', { name: 'Open externally' }));
      expect(open).toHaveBeenCalledWith('s1', '/work/widgets-api/big.txt');
    },
  );

  it('opens a file of a child session for the session that shows the changes', async () => {
    installBridge({
      'changes.get': () => changesView({ workspaces: [workspace({ sessionId: 'child' })] }),
      'files.read': () => {
        throw new RpcError('big.txt is too large to show', 'too_large');
      },
    });
    const open = vi.spyOn(window.sessionhub!, 'openPath');
    renderWithQueries(<ChangesView sessionId="s1" focus={{ path: 'big.txt', nonce: 1 }} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open externally' }));
    expect(open.mock.calls).toEqual([['s1', '/work/widgets-api/big.txt']]);
  });

  it('keeps a rejected path out of the external file handler', async () => {
    installBridge({
      'changes.get': () => changesView(),
      'files.read': () => {
        throw new RpcError('the path leaves the folder', 'invalid');
      },
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={{ path: '../secret.txt', nonce: 1 }} />);
    await screen.findByText('the path leaves the folder');
    expect(screen.queryByRole('button', { name: 'Open externally' })).toBeNull();
  });

  it.each([
    ['archive.bin', 'modified', '\0data'],
    ['large.txt', 'added', 'x'.repeat(1_000_001)],
    ['huge.txt', 'added', null],
  ] as const)(
    'offers external access for %s when its diff has no preview',
    async (path, status, content) => {
      installBridge({
        'changes.get': () =>
          changesView({
            workspaces: [
              workspace({
                changes: [change([changeFile({ path })])],
                diff: [diffFile({ path, status, binary: true, hunks: [] })],
              }),
            ],
          }),
        'files.read': () => {
          if (content === null) throw new RpcError(path + ' is too large to show', 'too_large');
          return { content };
        },
      });
      const open = vi.spyOn(window.sessionhub!, 'openPath');
      renderWithQueries(<ChangesView sessionId="s1" focus={{ path, nonce: 1 }} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Open externally' }));
      expect(open).toHaveBeenCalledWith('s1', '/work/widgets-api/' + path);
    },
  );

  it.each(['guide.txt', 'retry.go'])(
    'waits for Changes to be visible before scrolling %s once',
    async (path) => {
      let load!: (value: { content: string }) => void;
      installBridge({
        'changes.get': () => changesView(),
        'files.read': () =>
          new Promise((resolve) => {
            load = resolve;
          }),
      });
      const show = (visible: boolean) => (
        <ChangesView sessionId="s1" visible={visible} focus={{ path, line: 20, nonce: 1 }} />
      );
      const { rerender } = renderWithQueries(show(true));
      await waitFor(() => expect(load).toBeDefined());
      rerender(show(false));
      await act(async () => load({ content: fileContent }));
      await frames();
      expect(scrollIntoView).not.toHaveBeenCalled();
      rerender(show(true));
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
      expect((scrollIntoView.mock.contexts[0] as HTMLElement).getAttribute('data-line')).toBe('20');
      rerender(show(false));
      rerender(show(true));
      await frames();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    },
  );

  describe('a file request with a line', () => {
    const show = (line: number | undefined) => {
      installBridge({
        'changes.get': () => changesView(),
        'files.read': () => ({ content: fileContent }),
      });
      renderWithQueries(
        <ChangesView
          sessionId="s1"
          focus={{ path: '/work/widgets-api/retry.go', ...(line ? { line } : {}), nonce: 1 }}
        />,
      );
    };
    const scrolledLine = () =>
      (scrollIntoView.mock.contexts.at(-1) as HTMLElement | undefined)?.getAttribute('data-line');

    it('centers a linked line in an unchanged file and preserves the surrounding text', async () => {
      installBridge({
        'changes.get': () => changesView(),
        'files.read': () => ({ content: fileContent }),
      });
      renderWithQueries(
        <ChangesView sessionId="s1" focus={{ path: 'guide.txt', line: 12, nonce: 1 }} />,
      );
      await waitFor(() => expect(scrolledLine()).toBe('12'));
      const target = scrollIntoView.mock.contexts.at(-1) as HTMLElement;
      expect(target.textContent).toBe('line 12');
      expect(target.closest('pre')?.textContent).toBe(fileContent);
    });

    it('offers the desktop file handler for an unchanged binary file', async () => {
      installBridge({
        'changes.get': () => changesView(),
        'files.read': () => ({ content: '\0binary' }),
      });
      const open = vi.spyOn(window.sessionhub!, 'openPath');
      renderWithQueries(<ChangesView sessionId="s1" focus={{ path: 'archive.bin', nonce: 1 }} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Open externally' }));
      expect(open).toHaveBeenCalledWith('s1', '/work/widgets-api/archive.bin');
    });

    it('scrolls to a line that the diff shows, and keeps the diff', async () => {
      show(20);
      await waitFor(() => expect(scrolledLine()).toBe('20'));
      expect(screen.getByRole('button', { name: 'Diff' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('shows the whole file for a line that the diff hides, and scrolls to it', async () => {
      show(12);
      await waitFor(() => expect(scrolledLine()).toBe('12'));
      expect(screen.getByRole('button', { name: 'Whole file' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });

    it('scrolls nowhere without a line', async () => {
      show(undefined);
      await screen.findByRole('button', { name: 'Diff' });
      await frames();
      expect(scrollIntoView).not.toHaveBeenCalled();
    });
  });

  it.each(['retry.go', '.\\RETRY.go', 'c:/Work/widgets-api/Retry.go'])(
    'shows the diff of a file in a Windows folder for the path %s',
    async (path) => {
      const shown = changesView();
      installBridge({
        'changes.get': () => ({
          ...shown,
          workspaces: shown.workspaces.map((each) => ({ ...each, root: 'C:\\work\\widgets-api' })),
        }),
        'files.read': () => ({ content: fileContent }),
      });
      renderWithQueries(<ChangesView sessionId="s1" focus={{ path, line: 20, nonce: 1 }} />);
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      expect(screen.getByRole('button', { name: 'Diff' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByText(/no changes now/)).toBeNull();
    },
  );

  it('scrolls to a thread that arrived while the view was hidden', async () => {
    let current = changesView();
    installBridge({
      'changes.get': () => current,
      'files.read': () => ({ content: fileContent }),
    });
    const onFocusHandled = vi.fn();
    const { client, rerender, findByRole } = renderWithQueries(
      <ChangesView sessionId="s1" focus={null} />,
    );
    await findByRole('button', { name: 'Select line 5' });
    rerender(<ChangesView sessionId="s1" focus={null} visible={false} />);
    current = changesView({ threads: [thread({ id: 7 })] });
    await act(() => client.invalidateQueries({ queryKey: ['changes'] }));
    rerender(
      <ChangesView
        sessionId="s1"
        focus={{ threadId: 7, nonce: 1 }}
        onFocusHandled={onFocusHandled}
        visible
      />,
    );
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(onFocusHandled).toHaveBeenCalled();
  });

  it('uses up a focus request when the refetch for it fails, so it does not scroll later', async () => {
    let fail = false;
    installBridge({
      'changes.get': () => {
        if (fail) throw new Error('The daemon stopped');
        return changesView();
      },
      'files.read': () => ({ content: fileContent }),
    });
    const onFocusHandled = vi.fn();
    const { client, rerender, findByRole, findByText } = renderWithQueries(
      <ChangesView sessionId="s1" focus={null} />,
    );
    await findByRole('button', { name: 'Select line 5' });
    rerender(<ChangesView sessionId="s1" focus={null} visible={false} />);
    await act(() => client.invalidateQueries({ queryKey: ['changes'] }));
    fail = true;
    rerender(
      <ChangesView
        sessionId="s1"
        focus={{ threadId: 7, nonce: 1 }}
        onFocusHandled={onFocusHandled}
        visible
      />,
    );
    await findByText('The daemon stopped');
    await waitFor(() => expect(onFocusHandled).toHaveBeenCalled());
  });

  it('scrolls to a thread once its file has loaded, not before', async () => {
    let load = (_: { content: string }) => {};
    installBridge({
      'changes.get': () => changesView({ threads: [thread({ id: 7 })] }),
      'files.read': () => new Promise((resolve) => (load = resolve)),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={{ threadId: 7, nonce: 1 }} />);
    await waitFor(() => expect(document.getElementById('thread-7')).toBeInTheDocument());
    await frames();
    expect(scrollIntoView).not.toHaveBeenCalled();
    await act(async () => load({ content: fileContent }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
  });

  it('waits for the file of a workspace that another session owns before it scrolls', async () => {
    let load = (_: { content: string }) => {};
    installBridge({
      'changes.get': () => changesView({ sessionId: 'parent', threads: [thread({ id: 7 })] }),
      'files.read': () => new Promise((resolve) => (load = resolve)),
    });
    renderWithQueries(<ChangesView sessionId="parent" focus={{ threadId: 7, nonce: 1 }} />);
    await waitFor(() => expect(document.getElementById('thread-7')).toBeInTheDocument());
    await frames();
    expect(scrollIntoView).not.toHaveBeenCalled();
    await act(async () => load({ content: fileContent }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
  });

  it('drops a scroll request when the owner picks another file before the thread loads', async () => {
    let loadFirst = (_: { content: string }) => {};
    let first = true;
    installBridge({
      'changes.get': () =>
        changesView({
          workspaces: [
            workspace({
              diff: [diffFile(), diffFile({ path: 'other.go' })],
              changes: [change([changeFile(), changeFile({ path: 'other.go' })])],
            }),
          ],
          threads: [thread({ id: 7 })],
        }),
      'files.read': ({ path }: { path: string }) => {
        if (path === 'retry.go' && first) {
          first = false;
          return new Promise((resolve) => (loadFirst = resolve));
        }
        return { content: fileContent };
      },
    });
    const { client, findByRole } = renderWithQueries(
      <ChangesView sessionId="s1" focus={{ threadId: 7, nonce: 1 }} />,
    );
    const user = userEvent.setup();
    await user.click(await findByRole('button', { name: /other\.go/ }));
    await act(async () => loadFirst({ content: fileContent }));
    await user.click(await findByRole('button', { name: /retry\.go/ }));
    await act(() => client.invalidateQueries({ queryKey: keys.allFiles }));
    await frames();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('waits for the inline comment when a linked test loads just before a frame', async () => {
    const read = Promise.withResolvers<{ content: string }>();
    const testPath = 'retry_test.go';
    const file = changeFile({
      tests: [{ testPath, notes: [], check: 'unchecked', checkedAt: null }],
    });
    installBridge({
      'changes.get': () =>
        changesView({
          workspaces: [workspace({ changes: [change([file])] })],
          threads: [thread({ path: testPath, fromLine: 3, toLine: 3 })],
        }),
      'files.read': ({ path }) => (path === testPath ? read.promise : { content: fileContent }),
    });
    const stepped = steppedFrames();
    try {
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      const user = userEvent.setup();
      await screen.findByRole('button', { name: 'Select line 5' });
      await user.click(screen.getByRole('button', { name: '1 open comment' }));
      await user.click(screen.getByRole('button', { name: /retry_test.go.*Line 3/ }));
      const unsubscribe = client.getQueryCache().subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'success') stepped.step();
      });
      await act(async () => read.resolve({ content: fileContent }));
      unsubscribe();
      await screen.findByRole('button', { name: 'Select line 3' });
      await stepped.runUntilIdle();
      const comment = screen.getByRole('region', { name: /Comment.*Line 3/ });
      expect(comment).toHaveFocus();
      const scrolled = scrollIntoView.mock.contexts.filter((element) => element === comment);
      expect(scrolled).toHaveLength(1);
    } finally {
      stepped.restore();
    }
  });

  it.each(['discussion', 'back button'])(
    'keeps focus on the %s without scrolling when a linked test recovers',
    async (target) => {
      let failRead = true;
      const testFile = changeFile({
        tests: [{ testPath: 'retry_test.go', notes: [], check: 'unchecked', checkedAt: null }],
      });
      installBridge({
        'changes.get': () =>
          changesView({
            workspaces: [workspace({ changes: [change([testFile])] })],
            threads: [thread({ id: 7, path: 'retry_test.go', fromLine: 3, toLine: 3 })],
          }),
        'files.read': ({ path }: { path: string }) => {
          if (path === 'retry_test.go' && failRead) throw new Error('The file is gone');
          // A read that takes a moment, as a real one does.
          return new Promise((resolve) => setTimeout(() => resolve({ content: fileContent }), 20));
        },
      });
      const stepped = steppedFrames();
      try {
        const { client, findByText } = renderWithQueries(
          <ChangesView sessionId="s1" focus={{ threadId: 7, nonce: 1 }} />,
        );
        await findByText('The file is gone');
        await stepped.runUntilIdle();
        const discussion = () => screen.getByRole('region', { name: /Comment.*Line 3/ });
        expect(scrollIntoView.mock.contexts).toEqual([discussion()]);
        const back = screen.getByRole('button', { name: /Back to retry\.go/ });
        const control =
          target === 'discussion'
            ? within(discussion()).getByRole('button', { name: 'Resolve' })
            : back;
        control.focus();
        expect(control).toHaveFocus();
        scrollIntoView.mockClear();
        failRead = false;
        await act(() => client.invalidateQueries({ queryKey: keys.allFiles }));
        await screen.findByRole('button', { name: 'Select line 3' });
        await stepped.runUntilIdle();
        expect(target === 'discussion' ? discussion() : back).toHaveFocus();
        expect(scrollIntoView).not.toHaveBeenCalled();
      } finally {
        stepped.restore();
      }
    },
  );

  it('keeps a reply draft to a review thread when another copy of it takes replies, and names the view', async () => {
    const message = (id: number, author: 'host' | 'you', body: string) => ({
      id,
      threadId: 7,
      author,
      authorName: author,
      body,
      at: id,
      postedToHost: false,
      fromTranscript: false,
    });
    const review = (sessionId: string, firstReply: boolean) =>
      thread({
        id: 7,
        sessionId,
        host: {
          host: 'github',
          hostName: 'GitHub',
          prUrl: 'https://github.com/acme/app/pull/2',
          threadId: 'T1',
          outdated: false,
        },
        // A message that the owner wrote to another copy, whose session stopped.
        messages: [message(1, 'host', 'Why?'), message(2, 'you', 'Fix it')],
        firstReply,
      });
    let view = changesView({ sessionId: 'parent', threads: [review('child-b', true)] });
    const { request } = installBridge({
      'changes.get': () => view,
      'files.read': () => ({ content: fileContent }),
      'threads.reply': () => review('child-c', false),
    });
    const { client, findByRole } = renderWithQueries(
      <ChangesView sessionId="parent" focus={null} />,
    );
    const user = userEvent.setup();
    await user.type(
      await findByRole('textbox', { name: 'Ask the session about this review comment' }),
      'Look again',
    );
    view = changesView({ sessionId: 'parent', threads: [review('child-c', false)] });
    act(() => client.setQueryData(keys.changes('parent'), view));
    const field = await findByRole('textbox', { name: 'Reply to the session' });
    expect(field).toHaveValue('Look again');
    await user.type(field, '{Enter}');
    expect(request).toHaveBeenCalledWith('threads.reply', {
      threadId: 7,
      body: 'Look again',
      sessionId: 'parent',
    });
  });

  describe('with the keyboard', () => {
    const move = (step: Move) => {
      let claimed = false;
      act(() => {
        claimed = claimMove(document.activeElement!, step);
      });
      return claimed;
    };
    const show = async () => {
      installBridge({
        'changes.get': () => changesView({ threads: [thread({ id: 7 })] }),
        'files.read': () => ({ content: fileContent }),
      });
      renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      await screen.findByRole('button', { name: 'Select line 20' });
    };
    const selectedFile = () => document.querySelector<HTMLElement>('nav [aria-current="true"]')!;

    it('moves from the selected row to the file with Shift Left and back with Shift Right', async () => {
      await show();
      act(() => selectedFile().focus());
      expect(move('left')).toBe(true);
      expect(screen.getByRole('article').contains(document.activeElement)).toBe(true);
      expect(move('right')).toBe(true);
      expect(selectedFile()).toHaveFocus();
    });

    it('returns to the folded group that holds the file with Shift Right', async () => {
      await show();
      const head = document.querySelector<HTMLElement>('nav [data-group-head][data-current]')!;
      await userEvent.setup().click(within(head).getByRole('button', { name: /^Fold / }));
      act(() => screen.getByRole('button', { name: 'Diff' }).focus());
      expect(move('right')).toBe(true);
      expect(head.querySelector('[data-group-title]')).toHaveFocus();
    });

    it('returns to the folded generated files with Shift Right', async () => {
      const generated = 'internal/generated.go';
      installBridge({
        'changes.get': () =>
          changesView({
            workspaces: [
              workspace({
                diff: [diffFile(), diffFile({ path: generated })],
                changes: [
                  change([changeFile(), changeFile({ path: generated, role: 'generated' })]),
                ],
              }),
            ],
          }),
        'files.read': () => ({ content: fileContent }),
      });
      renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      const user = userEvent.setup();
      const section = await screen.findByRole('button', { name: '1 generated or mechanical file' });
      await user.click(section);
      await user.click(document.querySelector('[data-file-key*="generated.go"]')!);
      await user.click(section);
      act(() => screen.getByRole('button', { name: 'Diff' }).focus());
      expect(move('right')).toBe(true);
      expect(section).toHaveFocus();
    });

    it('reaches the comment form of the selected lines with Shift Down, not its text box', async () => {
      await show();
      act(() => screen.getByRole('button', { name: 'Select line 4' }).focus());
      await userEvent.setup().keyboard('{Enter}');
      expect(screen.getByRole('button', { name: 'Select line 4' })).toHaveFocus();
      expect(move('down')).toBe(true);
      expect(screen.getByRole('group', { name: 'Comment on the selected lines' })).toHaveFocus();
    });

    it('walks to the whole-file comment form with Shift Down, not into its text box', async () => {
      await show();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Comment on file' }));
      act(() => screen.getByRole('button', { name: 'Diff' }).focus());
      expect(move('down')).toBe(true);
      expect(move('down')).toBe(true);
      expect(screen.getByRole('group', { name: 'Comment on the whole file' })).toHaveFocus();
    });

    it('walks the file header, the file actions, the code and each thread with Shift Down', async () => {
      await show();
      act(() => screen.getByRole('button', { name: 'Diff' }).focus());
      expect(move('down')).toBe(true);
      expect(screen.getByRole('button', { name: 'Comment on file' })).toHaveFocus();
      expect(move('down')).toBe(true);
      expect(screen.getByRole('button', { name: 'Select line 4' })).toHaveFocus();
      expect(move('down')).toBe(true);
      expect(document.getElementById('thread-7')).toHaveFocus();
      expect(move('right')).toBe(true);
      expect(selectedFile()).toHaveFocus();
    });
  });
});

describe('on-demand patches', () => {
  const listed = (version = 'a', pending = false) =>
    changesView({
      workspaces: [
        workspace({
          detailsPending: pending,
          diff: [
            diffFile({ hunks: [], patchVersion: version }),
            diffFile({ path: 'second.go', hunks: [], patchVersion: 'b' }),
          ],
          changes: [change([changeFile(), changeFile({ path: 'second.go' })])],
        }),
      ],
    });

  it('lets the owner pick another file while metadata and the first patch are loading', async () => {
    const first = Promise.withResolvers<ReturnType<typeof diffFile>>();
    const details = Promise.withResolvers<ReturnType<typeof listed>>();
    const patch = vi.fn(({ path }: { path: string }) =>
      path === 'retry.go' ? first.promise : diffFile({ path, hunks: [diffFile().hunks[1]!] }),
    );
    installBridge({
      'changes.get': ({ mode }) => (mode === 'details' ? details.promise : listed('a', true)),
      'changes.patch': patch,
      'files.read': () => ({ content: fileContent }),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    const next = await screen.findByRole('button', { name: /second.go/ });
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    fireEvent.click(next);
    await screen.findByRole('button', { name: 'Select line 20' });
    await act(async () => {
      first.resolve(diffFile());
      details.resolve(listed());
    });
    expect(screen.queryByRole('button', { name: 'Select line 5' })).toBeNull();
    expect(next).toHaveAttribute('aria-current', 'true');
    expect(patch).toHaveBeenCalledTimes(2);
  });

  it('refreshes only the selected patch whose version changed', async () => {
    let version = 'a';
    const patch = vi.fn(({ path }: { path: string }) => diffFile({ path }));
    installBridge({
      'changes.get': () => listed(version),
      'changes.patch': patch,
      'files.read': () => ({ content: fileContent }),
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await screen.findByRole('button', { name: 'Select line 5' });
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    expect(patch).toHaveBeenCalledTimes(1);
    version = 'edited';
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch).toHaveBeenLastCalledWith({
      sessionId: 's1',
      root: '/work/widgets-api',
      path: 'retry.go',
      version: 'edited',
    });
  });

  it('keeps a line draft while an edit to the open file reloads its patch', async () => {
    const replacement = Promise.withResolvers<ReturnType<typeof diffFile>>();
    let version = 'a';
    installBridge({
      'changes.get': () => listed(version),
      'changes.patch': ({ version }) => (version === 'a' ? diffFile() : replacement.promise),
      'files.read': () => ({ content: fileContent }),
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    const input = () => screen.getByRole('textbox', { name: /on line 5/ });
    await user.type(input(), 'Save this draft');
    version = 'edited';
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    await screen.findByText(/Loading diff/);
    expect(input()).toHaveValue('Save this draft');
    await act(async () => replacement.resolve(diffFile()));
    await waitFor(() => expect(screen.queryByText(/Loading diff/)).toBeNull());
    expect(input()).toHaveValue('Save this draft');
  });

  it('reads a new summary after an edit races the selection, without losing the target line', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const refresh = Promise.withResolvers<ReturnType<typeof listed>>();
    let version = 'initial';
    const get = vi.fn(() => (version === 'initial' ? listed(version) : refresh.promise));
    installBridge({
      'changes.get': get,
      'changes.patch': ({ version: asked }) => {
        if (asked === 'initial') {
          version = 'edited';
          throw new RpcError('changed', 'outdated');
        }
        return diffFile();
      },
      'files.read': () => ({ content: fileContent }),
    });
    renderWithQueries(
      <ChangesView sessionId="s1" focus={{ path: 'retry.go', line: 5, nonce: 1 }} />,
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await frames();
    expect(scroll).not.toHaveBeenCalled();
    await act(async () => refresh.resolve(listed('edited')));
    await screen.findByRole('button', { name: 'Select line 5' });
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(scroll.mock.contexts[0]).toHaveAttribute('data-line', '5');
    expect(screen.getByRole('button', { name: 'Diff' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('changed')).toBeNull();
  });

  it('uses the full legacy view when the daemon has no patch method', async () => {
    const { request } = installBridge({
      'changes.get': () => changesView(),
      'files.read': () => ({ content: fileContent }),
    });
    window.sessionhub!.daemonInfo = async () => ({ app: '0.2.0', daemon: '0.1.0', features: [] });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await screen.findByRole('button', { name: 'Select line 5' });
    expect(request).toHaveBeenCalledWith('changes.get', { sessionId: 's1' });
    expect(request.mock.calls.some(([method]) => method === 'changes.patch')).toBe(false);
  });

  it('only offers a line reply once its initial patch places the thread', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof diffFile>>();
    installBridge({
      'changes.get': () => ({ ...listed(), threads: [thread()] }),
      'changes.patch': () => pending.promise,
      'files.read': () => ({ content: fileContent }),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await screen.findByText(/Loading diff/);
    expect(screen.queryByRole('textbox', { name: 'Reply to the session' })).toBeNull();
    await act(async () => pending.resolve(diffFile()));
    const reply = await screen.findByRole('textbox', { name: 'Reply to the session' });
    await userEvent.type(reply, 'Keep this reply');
    expect(reply).toHaveValue('Keep this reply');
    expect(screen.queryByText(/Comments on lines that the diff does not show/)).toBeNull();
  });

  it.each([
    ['Diff', 'regular', 'link'],
    ['Whole file', 'regular', 'link'],
    ['Whole file', 'link', 'regular'],
  ] as const)(
    'keeps %s comments and replies while the %s to %s patch loads and fails',
    async (mode, original, replacement) => {
      let version: string = original;
      const pending = Promise.withResolvers<ReturnType<typeof diffFile>>();
      installBridge({
        'changes.get': () => {
          const list = listed(version);
          if (version === 'link') list.workspaces[0]!.diff[0]!.symlink = true;
          return { ...list, threads: [thread({ fromLine: 14, toLine: 14 })] };
        },
        'changes.patch': () => (version === replacement ? pending.promise : diffFile()),
        'files.read': () => ({
          content:
            version === replacement ? 'short replacement' : fileContent.replace('line 12', version),
        }),
      });
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      client.setQueryDefaults(keys.patches, { retryDelay: 0 });
      const user = userEvent.setup();
      const name = mode === 'Diff' ? /12 unchanged lines/ : 'Whole file';
      await user.click(await screen.findByRole('button', { name }));
      await user.click(await screen.findByRole('button', { name: 'Select line 12' }));
      const comment = screen.getByRole('textbox', { name: /on line 12/ });
      const reply = screen.getByRole('textbox', { name: 'Reply to the session' });
      await user.type(comment, 'My comment');
      await user.type(reply, 'My reply');
      const checkDrafts = () => {
        expect(comment).toBeInTheDocument();
        expect(comment).toHaveValue('My comment');
        expect(reply).toBeInTheDocument();
        expect(reply).toHaveValue('My reply');
      };
      version = replacement;
      await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
      await screen.findByText(/Loading diff/);
      const key = keys.file(
        's1',
        '/work/widgets-api',
        'retry.go',
        'head',
        'files',
        replacement === 'link' ? null : replacement,
      );
      await waitFor(() => expect(client.getQueryData(key)).toBe('short replacement'));
      checkDrafts();
      expect(document.querySelector('[data-line="12"]')).toHaveTextContent(original);
      await act(async () => pending.reject(new Error('Cannot refresh patch')));
      expect(await screen.findByText(/Cannot refresh patch/)).toHaveTextContent('last loaded');
      checkDrafts();
      version = 'recovered';
      await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
      await waitFor(() =>
        expect(document.querySelector('[data-line="12"]')).toHaveTextContent('recovered'),
      );
      checkDrafts();
    },
  );

  it.each(['Diff', 'Whole file'])(
    'shows a dangling symlink patch after replacing a regular file open in %s',
    async (mode) => {
      let link = false;
      const replacement = changedLine(1);
      replacement.lines = [{ kind: 'add', text: 'missing-target', newNo: 1, oldNo: null }];
      installBridge({
        'changes.get': () => {
          const list = listed(link ? 'link' : 'regular');
          if (link) list.workspaces[0]!.diff[0]!.symlink = true;
          return list;
        },
        'changes.patch': () => (link ? diffFile({ hunks: [replacement] }) : diffFile()),
        'files.read': () => {
          if (link) throw new RpcError('Missing target', 'not_found');
          return { content: fileContent };
        },
      });
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      if (mode === 'Whole file') {
        await userEvent.click(await screen.findByRole('button', { name: 'Whole file' }));
        await screen.findByRole('button', { name: 'Select line 12' });
      } else await screen.findByRole('button', { name: /12 unchanged lines/ });
      link = true;
      await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
      if (mode === 'Whole file') {
        await screen.findByText(/last loaded file.*Missing target/);
        expect(document.querySelector('[data-line="12"]')).toHaveTextContent('line 12');
        await userEvent.click(screen.getByRole('button', { name: 'Diff' }));
      }
      await waitFor(() => expect(screen.getByRole('article')).toHaveTextContent('missing-target'));
      expect(screen.queryByRole('button', { name: 'Select line 5' })).toBeNull();
      expect(screen.queryByText(/Showing the last loaded/)).toBeNull();
    },
  );

  it('keeps a Whole file draft when a shorter source arrives before a failed patch', async () => {
    let edited = false;
    const pending = Promise.withResolvers<ReturnType<typeof diffFile>>();
    installBridge({
      'changes.get': () => listed(edited ? 'short' : 'original'),
      'changes.patch': () => (edited ? pending.promise : diffFile()),
      'files.read': () => ({ content: edited ? 'short' : fileContent }),
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    client.setQueryDefaults(keys.patches, { retryDelay: 0 });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Whole file' }));
    await user.click(await screen.findByRole('button', { name: 'Select line 12' }));
    const draft = () => screen.queryByRole('textbox', { name: /on line 12/ });
    await user.type(draft()!, 'Keep this draft');
    edited = true;
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    const key = keys.file('s1', '/work/widgets-api', 'retry.go', 'head', 'files', 'short');
    await waitFor(() => expect(client.getQueryData(key)).toBe('short'));
    await screen.findByText(/Loading diff/);
    expect(draft()).toHaveValue('Keep this draft');
    await act(async () => pending.reject(new Error('Cannot refresh patch')));
    expect(await screen.findByText(/Cannot refresh patch/)).toHaveTextContent('last loaded file');
    expect(draft()).toHaveValue('Keep this draft');
  });

  it.each(['fails', 'succeeds'])(
    'keeps a Whole file draft when the source is too large and the pending patch %s',
    async (outcome) => {
      let version = 'a';
      const pending = Promise.withResolvers<ReturnType<typeof diffFile>>();
      installBridge({
        'changes.get': () => listed(version),
        'changes.patch': () => (version === 'large' ? pending.promise : diffFile()),
        'files.read': () => {
          if (version === 'large') throw new RpcError('retry.go is too large to show', 'too_large');
          return {
            content: version === 'a' ? fileContent : fileContent.replace('line 12', 'updated'),
          };
        },
      });
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      client.setQueryDefaults(keys.patches, { retryDelay: 0 });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Whole file' }));
      await user.click(await screen.findByRole('button', { name: 'Select line 12' }));
      const draft = screen.getByRole('textbox', { name: /on line 12/ });
      await user.type(draft, 'Keep this draft');
      version = 'large';
      await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
      await screen.findByText(/Loading diff/);
      await screen.findByText(/last loaded file.*too large to show/);
      expect(draft).toBeInTheDocument();
      if (outcome === 'fails') {
        await act(async () => pending.reject(new Error('Cannot refresh patch')));
        expect(await screen.findByText(/Cannot refresh patch/)).toHaveTextContent(
          'last loaded file',
        );
      } else {
        await act(async () => pending.resolve(diffFile({ hunks: [changedLine(25)] })));
        await waitFor(() => expect(screen.queryByText(/Loading diff/)).toBeNull());
        expect(draft).toBeInTheDocument();
        expect(screen.getByText(/last loaded file.*too large to show/)).toBeInTheDocument();
        const open = vi.spyOn(window.sessionhub!, 'openPath');
        await user.click(screen.getByRole('button', { name: 'Open externally' }));
        expect(open).toHaveBeenCalledWith('s1', '/work/widgets-api/retry.go');
      }
      expect(draft).toHaveValue('Keep this draft');
      expect(draft).toBeInTheDocument();
      version = 'recovered';
      await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
      await waitFor(() =>
        expect(document.querySelector('[data-line="12"]')).toHaveTextContent('updated'),
      );
      expect(draft).toBeInTheDocument();
      expect(draft).toHaveValue('Keep this draft');
      expect(screen.queryByText(/last loaded file/)).toBeNull();
    },
  );

  it('shows the latest Diff after leaving a Whole file preview that grew too large', async () => {
    let large = false;
    installBridge({
      'changes.get': () => listed(large ? 'large' : 'a'),
      'changes.patch': () => (large ? diffFile({ hunks: [changedLine(25)] }) : diffFile()),
      'files.read': () => {
        if (large) throw new RpcError('retry.go is too large to show', 'too_large');
        return { content: fileContent };
      },
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Whole file' }));
    await screen.findByRole('button', { name: 'Select line 12' });
    large = true;
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    await screen.findByText(/last loaded file.*too large to show/);
    await userEvent.click(screen.getByRole('button', { name: 'Diff' }));
    await screen.findByRole('button', { name: 'Select line 25' });
    expect(screen.queryByRole('button', { name: 'Select line 5' })).toBeNull();
    expect(screen.queryByText(/last loaded/)).toBeNull();
  });

  it('refreshes the whole file when the target of an unchanged symlink changes', async () => {
    const list = listed();
    list.workspaces[0]!.diff[0]!.symlink = true;
    let content = 'original content';
    const patch = vi.fn(() => diffFile());
    installBridge({
      'changes.get': () => list,
      'changes.patch': patch,
      'files.read': () => ({ content }),
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Whole file' }));
    await waitFor(() => expect(screen.getByRole('article')).toHaveTextContent(content));
    content = 'updated content';
    act(() => invalidateTopic(client, 'changes', 's1'));
    await waitFor(() => expect(screen.getByRole('article')).toHaveTextContent(content));
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('keeps the summary counts in the file header when the patch exceeds the size limit', async () => {
    const list = listed();
    Object.assign(list.workspaces[0]!.diff[0]!, { additions: 1, deletions: 1 });
    installBridge({
      'changes.get': () => list,
      'changes.patch': () => diffFile({ tooLarge: true, hunks: [], additions: 0, deletions: 0 }),
      'files.read': () => {
        throw new RpcError('Too large', 'too_large');
      },
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await screen.findByRole('button', { name: 'Open externally' });
    expect(screen.getByRole('article')).toHaveTextContent('+1 -1');
  });

  it('keeps unsent line comments and replies when a replacement patch fails and recovers', async () => {
    let version = 'a';
    const edited = fileContent.replace('line 5', 'new text').replace('line 12', 'new context');
    installBridge({
      'changes.get': () => ({ ...listed(version), threads: [thread()] }),
      'changes.patch': ({ version }) => {
        if (version === 'failed') throw new Error('Cannot refresh patch');
        if (version === 'recovered')
          return diffFile({ hunks: [...diffFile().hunks, changedLine(25)] });
        return diffFile();
      },
      'files.read': () => ({ content: version === 'failed' ? edited : fileContent }),
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    client.setQueryDefaults(keys.patches, { retryDelay: 0 });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /12 unchanged lines/ }));
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    const comment = () => screen.getByRole('textbox', { name: /on line 5/ });
    const reply = () => screen.getByRole('textbox', { name: 'Reply to the session' });
    await user.type(comment(), 'My comment');
    await user.type(reply(), 'My reply');
    version = 'failed';
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    expect(await screen.findByText(/Cannot refresh patch/)).toHaveTextContent('last loaded diff');
    expect(document.querySelector('[data-line="12"]')).toHaveTextContent('line 12');
    await waitFor(() => expect(document.querySelector('[data-line="5"] span')).not.toBeNull(), {
      timeout: 10_000,
    });
    expect(document.querySelector('[data-line="5"]')).toHaveTextContent('line 5');
    expect(comment()).toHaveValue('My comment');
    expect(reply()).toHaveValue('My reply');
    version = 'recovered';
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    await screen.findByRole('button', { name: 'Select line 25' });
    expect(screen.queryByText(/Cannot refresh patch/)).toBeNull();
    expect(comment()).toHaveValue('My comment');
    expect(reply()).toHaveValue('My reply');
  });

  it('keeps a new patch separate from the previous source while the new text loads', async () => {
    const source = Promise.withResolvers<{ content: string }>();
    let version = 'a';
    const next = changedLine(20);
    next.lines[2]!.text = 'edited line';
    const patch = vi.fn(() => diffFile({ hunks: [version === 'a' ? changedLine(5) : next] }));
    installBridge({
      'changes.get': () => listed(version),
      'changes.patch': patch,
      'files.read': () => (version === 'a' ? { content: fileContent } : source.promise),
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await screen.findByRole('button', { name: /24 unchanged lines/ });
    version = 'edited';
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    await frames();
    expect(document.querySelector('[data-line="5"]')).toHaveTextContent('line 5');
    expect(document.querySelector('[data-line="20"]')).toBeNull();
    await act(async () =>
      source.resolve({ content: fileContent.replace('line 20', 'edited line') }),
    );
    await screen.findByRole('button', { name: 'Select line 20' });
    expect(document.querySelector('[data-line="20"]')).toHaveTextContent('edited line');
    expect(document.querySelector('[data-line="5"]')).toBeNull();
  });

  it.each(['patch', 'source'])(
    'retries a failed %s on a same-version Changes notice',
    async (failed) => {
      let available = false;
      const patch = vi.fn(() => {
        if (!available && failed === 'patch') throw new Error('Cannot read diff');
        return diffFile();
      });
      const read = vi.fn(() => {
        if (!available && failed === 'source') throw new Error('Cannot read source');
        return { content: fileContent };
      });
      installBridge({
        'changes.get': () => listed(),
        'changes.patch': patch,
        'files.read': read,
      });
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      client.setQueryDefaults(keys.patches, { retryDelay: 0 });
      if (failed === 'patch') await screen.findByText(/Cannot read diff/);
      else {
        await screen.findByRole('button', { name: 'Select line 5' });
        await userEvent.click(screen.getByRole('button', { name: 'Whole file' }));
        expect(document.querySelector('[data-line="12"]')).toBeNull();
      }
      available = true;
      act(() => invalidateTopic(client, 'changes', 's1'));
      await screen.findByRole('button', {
        name: failed === 'patch' ? 'Select line 5' : 'Select line 12',
      });
      expect(failed === 'patch' ? read : patch).toHaveBeenCalledTimes(1);
    },
  );

  it('waits for the first successful patch before offering file comments or line replies', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const retry = Promise.withResolvers<ReturnType<typeof diffFile>>();
    let recovering = false;
    installBridge({
      'changes.get': () => ({ ...listed(), threads: [thread()] }),
      'changes.patch': () => {
        if (!recovering) throw new Error('Cannot load patch');
        return retry.promise;
      },
      'files.read': () => ({ content: fileContent }),
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    client.setQueryDefaults(keys.patches, { retryDelay: 0 });
    const comment = () => screen.queryByRole('button', { name: 'Comment on file' });
    const reply = () => screen.queryByRole('textbox', { name: 'Reply to the session' });
    await screen.findByText('Cannot load patch');
    expect(comment()).toBeNull();
    expect(reply()).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '1 open comment' }));
    await userEvent.click(screen.getByRole('button', { name: /retry.go.*Line 20/ }));
    const discussion = screen.getByRole('region', { name: /Comment.*Line 20/ });
    await waitFor(() => expect(discussion).toHaveFocus());
    expect(reply()).toBeNull();
    recovering = true;
    act(() => invalidateTopic(client, 'changes', 's1'));
    await screen.findByText(/Loading diff/);
    expect(discussion).toBeVisible();
    expect(discussion).toHaveFocus();
    expect(comment()).toBeNull();
    expect(reply()).toBeNull();
    await act(async () => retry.resolve(diffFile()));
    await screen.findByRole('button', { name: 'Select line 20' });
    expect(screen.getByRole('region', { name: /Comment.*Line 20/ })).toHaveFocus();
    expect(comment()).toBeInTheDocument();
    expect(reply()).toBeInTheDocument();
    expect(screen.queryByText(/Comments on lines that the diff does not show/)).toBeNull();
  });

  it('keeps pending and failed Resolve actions with their own discussion when a patch fails', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const first = Promise.withResolvers<ReturnType<typeof thread>>();
    const second = thread({ id: 2, fromLine: 5, toLine: 5 });
    const resolve = vi.fn(({ threadId }: { threadId: number }) =>
      threadId === 1 ? first.promise : second,
    );
    installBridge({
      'changes.get': () => ({ ...listed(), threads: [thread(), second] }),
      'changes.patch': () => {
        throw new Error('Cannot load patch');
      },
      'files.read': () => ({ content: fileContent }),
      'threads.resolve': resolve,
    });
    const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    client.setQueryDefaults(keys.patches, { retryDelay: 0 });
    await screen.findByText('Cannot load patch');
    const user = userEvent.setup();
    const button = () => screen.getByRole('button', { name: 'Resolve' });
    await user.click(screen.getByRole('button', { name: '2 open comments' }));
    await user.click(screen.getByRole('button', { name: /retry.go.*Line 20/ }));
    await user.click(button());
    await user.click(screen.getByRole('button', { name: /retry.go.*Line 5/ }));
    await user.click(button());
    expect(resolve).toHaveBeenLastCalledWith({ threadId: 2, resolved: true });
    await act(async () => first.reject(new Error('Cannot resolve line 20')));
    expect(screen.queryByText('Cannot resolve line 20')).toBeNull();
    await user.click(screen.getByRole('button', { name: /retry.go.*Line 20/ }));
    expect(screen.getByText('Cannot resolve line 20')).toBeVisible();
    expect(button()).toHaveAttribute('aria-disabled', 'false');
  });

  it.each(['expanded gap', 'whole file'])(
    'keeps a draft in the %s if the replacement source fails but the new patch succeeds',
    async (place) => {
      const retry = Promise.withResolvers<{ content: string }>();
      let version = 'a';
      let recovering = false;
      const next = changedLine(20);
      next.lines[2]!.text = 'edited line';
      installBridge({
        'changes.get': () => listed(version),
        'changes.patch': () =>
          version === 'a' ? diffFile() : diffFile({ hunks: [changedLine(5), next] }),
        'files.read': () => {
          if (version === 'a') return { content: fileContent };
          if (!recovering) throw new Error('Cannot refresh source');
          return retry.promise;
        },
      });
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      const user = userEvent.setup();
      const name = place === 'expanded gap' ? /12 unchanged lines/ : 'Whole file';
      await user.click(await screen.findByRole('button', { name }));
      await user.click(await screen.findByRole('button', { name: 'Select line 12' }));
      const draft = () => screen.queryByRole('textbox', { name: /on line 12/ });
      await user.type(draft()!, 'Keep this draft');
      version = 'edited';
      await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
      expect(await screen.findByText(/Cannot refresh source/)).toHaveTextContent('last loaded');
      expect(draft()).toHaveValue('Keep this draft');
      expect(document.querySelector('[data-line="20"]')).toHaveTextContent('line 20');
      recovering = true;
      act(() => invalidateTopic(client, 'changes', 's1'));
      await frames();
      expect(draft()).toHaveValue('Keep this draft');
      await act(async () =>
        retry.resolve({ content: fileContent.replace('line 20', 'edited line') }),
      );
      await waitFor(() =>
        expect(document.querySelector('[data-line="20"]')).toHaveTextContent('edited line'),
      );
      expect(screen.queryByText(/Cannot refresh source/)).toBeNull();
      expect(draft()).toHaveValue('Keep this draft');
    },
  );

  it.each(['notice', 'reconnect'])(
    'pins a retried source to its original patch during a %s',
    async (event) => {
      const summary = Promise.withResolvers<ReturnType<typeof listed>>();
      let edited = false;
      const updated = fileContent.replace('line 12', 'updated context');
      const read = vi.fn(({ version }: { version?: string }) => {
        if (!edited) throw new Error('Cannot read source');
        if (version === 'a') throw new RpcError('Changed', 'outdated');
        return { content: updated };
      });
      const get = vi.fn(() => (edited ? summary.promise : listed()));
      installBridge({
        'changes.get': get,
        'changes.patch': () => diffFile({ hunks: [changedLine(5)] }),
        'files.read': read,
      });
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      await screen.findByRole('button', { name: 'Select line 5' });
      edited = true;
      act(() => {
        if (event === 'notice') invalidateTopic(client, 'changes', 's1');
        else void client.invalidateQueries();
      });
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ version: 'a' }));
      expect(screen.queryByRole('button', { name: /24 unchanged lines/ })).toBeNull();
      await act(async () => summary.resolve(listed('edited')));
      await userEvent.click(await screen.findByRole('button', { name: /24 unchanged lines/ }));
      expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ version: 'edited' }));
      expect(document.querySelector('[data-line="12"]')).toHaveTextContent('updated context');
      expect(get).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['text', 'tooLarge', 'binary'])(
    'shows the current %s change when the source grows beyond the read limit',
    async (kind) => {
      let large = false;
      const replacement =
        kind === 'text'
          ? diffFile({ hunks: [changedLine(25)] })
          : diffFile({ hunks: [], binary: kind === 'binary', tooLarge: kind === 'tooLarge' });
      installBridge({
        'changes.get': () => listed(large ? 'large' : 'a'),
        'changes.patch': () => (large ? replacement : diffFile()),
        'files.read': () => {
          if (large) throw new RpcError('retry.go is too large to show', 'too_large');
          return { content: fileContent };
        },
      });
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      await screen.findByRole('button', { name: /9 unchanged lines/ });
      large = true;
      await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
      const name = kind === 'text' ? 'Select line 25' : 'Open externally';
      await screen.findByRole('button', { name });
      expect(screen.queryByRole('button', { name: 'Select line 5' })).toBeNull();
      expect(screen.queryByText(/Showing the last loaded/)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Whole file' }));
      expect(screen.getByRole('button', { name: 'Open externally' })).toBeInTheDocument();
    },
  );

  it.each(['edited', 'unchanged'])(
    'refreshes the parent summary once after a successful patch and an outdated source (%s)',
    async (result) => {
      const firstRead = Promise.withResolvers<{ content: string }>();
      let version = 'a';
      const get = vi.fn(() => {
        const view = listed(version);
        view.workspaces[0]!.sessionId = 'child';
        return view;
      });
      const read = vi.fn(({ version }: { version?: string }) =>
        version === 'a' ? firstRead.promise : { content: fileContent },
      );
      installBridge({
        'changes.get': get,
        'changes.patch': ({ version }) =>
          diffFile({ hunks: [changedLine(version === 'a' ? 5 : 25)] }),
        'files.read': read,
      });
      const { client } = renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
      await screen.findByRole('button', { name: 'Select line 5' });
      if (result === 'edited') version = 'edited';
      await act(async () => firstRead.reject(new RpcError('Changed', 'outdated')));
      await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(client.isFetching()).toBe(0));
      if (result === 'edited') {
        await screen.findByRole('button', { name: 'Select line 25' });
        expect(read).toHaveBeenLastCalledWith(
          expect.objectContaining({ sessionId: 'child', version }),
        );
      } else {
        await frames();
        expect(read).toHaveBeenCalledTimes(1);
      }
      expect(get).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['patch', 'source'])(
    'keeps the target in Diff on a frame at the start of an outdated %s refresh',
    async (stale) => {
      const stepped = steppedFrames();
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      const refresh = Promise.withResolvers<ReturnType<typeof listed>>();
      let framesRun = 0;
      const get = vi
        .fn(() => {
          framesRun += stepped.step();
          return refresh.promise;
        })
        .mockResolvedValueOnce(listed());
      installBridge({
        'changes.get': get,
        'changes.patch': ({ version }) => {
          if (stale === 'patch' && version === 'a') throw new RpcError('Changed', 'outdated');
          return diffFile();
        },
        'files.read': ({ version }) => {
          if (stale === 'source' && version === 'a') throw new RpcError('Changed', 'outdated');
          return { content: fileContent };
        },
      });
      try {
        renderWithQueries(
          <ChangesView sessionId="s1" focus={{ path: 'retry.go', line: 5, nonce: 1 }} />,
        );
        await waitFor(() => expect(framesRun).toBeGreaterThan(0));
        expect(scroll).not.toHaveBeenCalled();
        const diff = screen.getByRole('button', { name: 'Diff' });
        expect(diff).toHaveAttribute('aria-pressed', 'true');
        await act(async () => refresh.resolve(listed('edited')));
        await screen.findByRole('button', { name: /9 unchanged lines/ });
        await stepped.runUntilIdle();
        expect(scroll).toHaveBeenCalledTimes(1);
        expect(scroll.mock.contexts[0]).toHaveAttribute('data-line', '5');
        expect(diff).toHaveAttribute('aria-pressed', 'true');
        expect(get).toHaveBeenCalledTimes(2);
      } finally {
        stepped.restore();
      }
    },
  );
});
