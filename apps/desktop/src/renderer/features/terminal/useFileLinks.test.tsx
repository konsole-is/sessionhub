import { useEffect } from 'react';
import { act } from '@testing-library/react';
import type { FileLocation } from '@sessionhub/protocol';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { keys } from '../../api/queries.ts';
import { change, changeFile, changesByFolder, changesView, workspace } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { FileMenuContext, type FileMenuActions } from '../files/FileMenu.tsx';
import { useFileLinks, type FileLinkSource } from './useFileLinks.tsx';

const root = '/work/widgets-api';

let source: FileLinkSource;
function Harness() {
  const links = useFileLinks('s1');
  useEffect(() => {
    source = links;
  }, [links]);
  return null;
}

describe('useFileLinks', () => {
  type Locate = (params: {
    paths: string[];
  }) => Array<FileLocation | null> | Promise<Array<FileLocation | null>>;
  let locate: Mock<Locate>;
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
    installBridge({
      'files.locate': locate,
      'changes.get': () => changesView(),
    });
  });
  afterEach(() => vi.useRealTimers());

  it('links the paths that name files, and marks the changed ones', async () => {
    renderWithQueries(<Harness />);
    const found = await source.find('t1', 'Edited retry.go:12 and docs/notes.md, not gone.ts');
    expect(found).toEqual([
      { start: 7, end: 18, link: { root, path: 'retry.go', line: 12, changed: true } },
      { start: 23, end: 36, link: { root, path: 'docs/notes.md', line: null, changed: false } },
    ]);
    expect(locate).toHaveBeenCalledWith({
      terminalId: 't1',
      paths: ['retry.go', 'docs/notes.md', 'gone.ts'],
      outside: true,
    });
  });

  it('asks the daemon once for a path it saw in the last 5 seconds', async () => {
    renderWithQueries(<Harness />);
    await source.find('t1', 'retry.go');
    await source.find('t1', 'retry.go and gone.ts');
    expect(locate).toHaveBeenCalledTimes(2);
    expect(locate).toHaveBeenLastCalledWith({
      terminalId: 't1',
      paths: ['gone.ts'],
      outside: true,
    });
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

  it('requests only the folder of a resolved link, and nothing when no file exists', async () => {
    const { request } = installBridge({
      'files.locate': locate,
      'changes.get': () => changesView(),
    });
    renderWithQueries(<Harness />);
    await source.find('t1', 'gone.ts');
    expect(request.mock.calls.map(([method]) => method)).toEqual(['files.locate']);
    expect((await source.find('t1', 'retry.go'))[0]!.link.changed).toBe(true);
    expect(request.mock.calls.filter(([method]) => method.startsWith('changes.'))).toEqual([
      ['changes.get', { sessionId: 's1', mode: 'summary', roots: [root] }],
    ]);
  });

  it('marks the changed files of the other folders when one folder does not load', async () => {
    const files = ['/work/broken/a.go', `${root}/retry.go`];
    installBridge({
      'files.locate': () => [
        { root: '/work/broken', path: 'a.go' },
        { root, path: 'retry.go' },
      ],
      'changes.get': changesByFolder(
        () => changesView({ workspaces: [workspace(), workspace({ root: '/work/broken' })] }),
        (folder) => {
          if (folder === '/work/broken') throw new Error('git could not read this folder');
        },
      ),
    });
    renderWithQueries(<Harness />);
    const found = await source.find('t1', files.join(' and '));
    expect(found.map(({ link }) => link.changed)).toEqual([false, true]);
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

  it('links a file outside the folders of the session, and never marks it as changed', async () => {
    locate.mockReturnValue([{ root: '/home/me', path: 'retry.go', outside: true }]);
    renderWithQueries(<Harness />);
    expect((await source.find('t1', '~/retry.go'))[0]!.link).toEqual({
      root: '/home/me',
      path: 'retry.go',
      outside: true,
      line: null,
      changed: false,
    });
  });

  it('asks where to open a file, at the place of the click', async () => {
    const showFound = vi.fn<FileMenuActions['showFound']>();
    renderWithQueries(
      <FileMenuContext
        value={{ show: vi.fn(), showFound, showPath: vi.fn(), readOutside: vi.fn() }}
      >
        <Harness />
      </FileMenuContext>,
    );
    const link = { root, path: 'retry.go', line: 12, changed: true };
    source.open(link, { x: 4, y: 8 });
    expect(showFound).toHaveBeenCalledWith(expect.any(Promise), { x: 4, y: 8 });
    expect(await showFound.mock.lastCall![0]).toBe(link);
  });
});
