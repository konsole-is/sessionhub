import { useEffect } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import type { FileLocation } from '@sessionhub/protocol';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { keys } from '../../api/queries.ts';
import { change, changeFile, changesView, workspace } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { useFileLinks, type FileLinkSource } from './useFileLinks.tsx';

const root = '/work/widgets-api';

let source: FileLinkSource;
function Harness({ onOpenFile }: { onOpenFile?: (path: string, line?: number) => void }) {
  const links = useFileLinks('s1', onOpenFile);
  useEffect(() => {
    source = links.source;
  }, [links.source]);
  return links.dialog;
}

describe('useFileLinks', () => {
  type Locate = (params: {
    paths: string[];
  }) => Array<FileLocation | null> | Promise<Array<FileLocation | null>>;
  let locate: Mock<Locate>;
  let openInEditor: Mock<() => null>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    locate = vi.fn<Locate>(({ paths }) =>
      paths.map((path) =>
        path === 'retry.go' || path === 'docs/notes.md'
          ? { root, path }
          : path === `${root}/retry.go`
            ? { root, path: 'retry.go' }
            : null,
      ),
    );
    openInEditor = vi.fn<() => null>(() => null);
    installBridge({
      'files.locate': locate,
      'files.openInEditor': openInEditor,
      'changes.get': () => changesView(),
    });
  });
  afterEach(() => vi.useRealTimers());

  it('links the paths that name files of the session, and marks the changed ones', async () => {
    renderWithQueries(<Harness />);
    const found = await source.find('t1', 'Edited retry.go:12 and docs/notes.md, not gone.ts');
    expect(found).toEqual([
      { start: 7, end: 18, link: { root, path: 'retry.go', line: 12, changed: true } },
      { start: 23, end: 36, link: { root, path: 'docs/notes.md', line: null, changed: false } },
    ]);
    expect(locate).toHaveBeenCalledWith({
      terminalId: 't1',
      paths: ['retry.go', 'docs/notes.md', 'gone.ts'],
    });
  });

  it('asks the daemon once for a path it saw in the last 5 seconds', async () => {
    renderWithQueries(<Harness />);
    await source.find('t1', 'retry.go');
    await source.find('t1', 'retry.go and gone.ts');
    expect(locate).toHaveBeenCalledTimes(2);
    expect(locate).toHaveBeenLastCalledWith({ terminalId: 't1', paths: ['gone.ts'] });
    vi.setSystemTime(Date.now() + 6000);
    await source.find('t1', 'retry.go');
    expect(locate).toHaveBeenCalledTimes(3);
  });

  it('reads the Changes view again once the daemon says that it changed', async () => {
    let view = changesView();
    installBridge({ 'files.locate': locate, 'changes.get': () => view });
    const { client } = renderWithQueries(<Harness />);
    expect((await source.find('t1', 'docs/notes.md'))[0]!.link.changed).toBe(false);
    view = changesView({
      workspaces: [
        workspace({ changes: [change([changeFile(), changeFile({ path: 'docs/notes.md' })])] }),
      ],
    });
    await act(() => client.invalidateQueries({ queryKey: keys.changes('s1') }));
    expect((await source.find('t1', 'docs/notes.md'))[0]!.link.changed).toBe(true);
  });

  it('requests only the file list for resolved links and skips it when no file exists', async () => {
    const { request } = installBridge({
      'files.locate': locate,
      'changes.get': () => changesView(),
    });
    renderWithQueries(<Harness />);
    await source.find('t1', 'gone.ts');
    expect(request.mock.calls.map(([method]) => method)).toEqual(['files.locate']);
    expect((await source.find('t1', 'retry.go'))[0]!.link.changed).toBe(true);
    expect(request.mock.calls.filter(([method]) => method.startsWith('changes.'))).toEqual([
      ['changes.get', { sessionId: 's1', mode: 'summary' }],
    ]);
  });

  it('links nothing when the daemon cannot locate the paths', async () => {
    locate.mockRejectedValue(new Error('no terminal t1'));
    renderWithQueries(<Harness />);
    expect(await source.find('t1', 'retry.go')).toEqual([]);
  });

  it('finds the file of a file URL', async () => {
    renderWithQueries(<Harness />);
    expect(await source.findUrl('t1', `file://${root}/retry.go#L4`)).toEqual({
      root,
      path: 'retry.go',
      line: 4,
      changed: true,
    });
    expect(await source.findUrl('t1', 'https://example.com/retry.go')).toBeNull();
  });

  it('shows a changed file in the Changes tab, at its line', () => {
    const onOpenFile = vi.fn();
    renderWithQueries(<Harness onOpenFile={onOpenFile} />);
    act(() => source.open({ root, path: 'retry.go', line: 12, changed: true }));
    expect(onOpenFile).toHaveBeenCalledWith(`${root}/retry.go`, 12);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before it opens another file in the editor, at line 1 for a path without a line', async () => {
    renderWithQueries(<Harness onOpenFile={vi.fn()} />);
    act(() => source.open({ root, path: 'docs/notes.md', line: null, changed: false }));
    expect(screen.getByText('Open docs/notes.md in your editor?')).toBeTruthy();
    expect(openInEditor).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Open' })));
    expect(openInEditor).toHaveBeenCalledWith({
      sessionId: 's1',
      root,
      path: 'docs/notes.md',
      line: 1,
    });
    expect(screen.queryByText('Open docs/notes.md in your editor?')).toBeNull();
  });

  it('opens nothing when the owner cancels the prompt', () => {
    renderWithQueries(<Harness />);
    act(() => source.open({ root, path: 'docs/notes.md', line: 3, changed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Open docs/notes.md in your editor?')).toBeNull();
    expect(openInEditor).not.toHaveBeenCalled();
  });
});
