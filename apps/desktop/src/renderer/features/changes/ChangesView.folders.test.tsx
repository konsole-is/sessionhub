import type { Thread, Workspace } from '@sessionhub/protocol';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateTopic } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import {
  change,
  changeFile,
  changesByFolder,
  changesView,
  diffFile,
  fileContent,
  thread,
  workspace,
} from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ChangesView } from './ChangesView.tsx';
import type { ThreadFocus } from './focus.ts';

type State = NonNullable<Workspace['pullRequest']>['state'];

/** A folder with one changed file, `<name>.go`, and a pull request called "PR <name>". */
const folder = (
  name: string,
  number: number,
  patch: Partial<Workspace> = {},
  state: State = 'open',
) =>
  workspace({
    root: `/work/${name}`,
    name,
    branch: name,
    diff: [diffFile({ path: `${name}.go` })],
    changes: [{ ...change([changeFile({ path: `${name}.go` })]), title: `Group ${name}` }],
    pullRequest: { number, url: `https://example.com/${number}`, state, title: `PR ${name}` },
    ...patch,
  });

/** Renders the tab for `folders`. The files of a folder arrive when the test calls `arrive`. */
function show(
  folders: Workspace[],
  { focus = null as ThreadFocus | null, held = true, threads = [] as Thread[] } = {},
) {
  let current = folders;
  const gates = new Map<string, PromiseWithResolvers<void>>();
  const gate = (root: string) => {
    if (!gates.has(root)) gates.set(root, Promise.withResolvers());
    return gates.get(root)!;
  };
  const asked: string[] = [];
  installBridge({
    'changes.get': changesByFolder(
      () => changesView({ workspaces: current, threads }),
      (root, mode) => {
        if (mode === 'summary') asked.push(root.replace('/work/', ''));
        return held ? gate(root).promise : undefined;
      },
    ),
    'files.read': () => ({ content: fileContent }),
  });
  const rendered = renderWithQueries(<ChangesView sessionId="s1" focus={focus} />);
  // The query client reports new data on a later tick.
  const settle = (end: () => void) =>
    act(async () => {
      end();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  return {
    ...rendered,
    asked,
    arrive: (name: string) => settle(() => gate(`/work/${name}`).resolve()),
    fail: (name: string) =>
      settle(() => gate(`/work/${name}`).reject(new Error(`cannot read ${name}`))),
    change: (next: Workspace[]) => {
      current = next;
      act(() => invalidateTopic(rendered.client, 'changes', 's1'));
    },
  };
}

const heading = (name: string) => screen.findByRole('button', { name: `PR ${name}` });
const section = async (name: string) => (await heading(name)).closest('section')!;
const row = (name: string) => screen.queryByRole('button', { name: new RegExp(`^${name}\\.go`) });
const titles = () =>
  [...document.querySelectorAll('section [data-group-title]')]
    .map((title) => title.textContent)
    .filter((title) => !title!.startsWith('Group'));

describe('ChangesView, one folder at a time', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('shows every heading before any file, and a placeholder in the section that it opens at', async () => {
    const { arrive } = show([folder('api', 1), folder('web', 2)]);
    await heading('web');
    expect(within(await section('api')).getByRole('status')).toHaveAccessibleName(
      'Loading the files',
    );
    expect(within(await section('web')).queryByRole('status')).toBeNull();
    expect(screen.getByRole('status', { name: 'Loading the file' })).toBeVisible();
    await arrive('api');
    expect(row('api')).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps the file on screen when a folder that comes later arrives first', async () => {
    const { arrive } = show([folder('api', 1), folder('web', 2)]);
    await heading('web');
    await arrive('web');
    expect(row('web')).toBeNull();
    await arrive('api');
    expect(row('api')).toHaveAttribute('aria-current', 'true');
  });

  it('reads at most four folders at a time, and a folder that the owner opens before the others', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const { asked, arrive } = show(names.map((name, index) => folder(name, index + 1)));
    await userEvent.click(await screen.findByRole('button', { name: 'Unfold PR g' }));
    expect(asked).toEqual(['a', 'b', 'c', 'd']);
    await arrive('b');
    expect(asked).toEqual(['a', 'b', 'c', 'd', 'g']);
  });

  it('opens the next file of a folder that loads after a click on its name', async () => {
    const { arrive } = show([folder('api', 1), folder('web', 2)]);
    await arrive('api');
    await userEvent.click(await heading('web'));
    expect(within(await section('web')).getByRole('status')).toBeVisible();
    expect(row('api')).toHaveAttribute('aria-current', 'true');
    await arrive('web');
    await waitFor(() => expect(row('web')).toHaveAttribute('aria-current', 'true'));
  });

  it('leaves the file that the owner picked after a click on a folder that still loads', async () => {
    const two = [changeFile({ path: 'api.go' }), changeFile({ path: 'other.go' })];
    const { arrive } = show([folder('api', 1, { changes: [change(two)] }), folder('web', 2)]);
    await arrive('api');
    await userEvent.click(await heading('web'));
    await userEvent.click(row('other')!);
    await arrive('web');
    expect(row('other')).toHaveAttribute('aria-current', 'true');
  });

  it('keeps a section open that the owner opened, also when all its files are reviewed', async () => {
    const reviewed = { changes: [change([changeFile({ path: 'web.go', reviewed: true })])] };
    const { arrive } = show([folder('api', 1), folder('web', 2, reviewed)]);
    await arrive('api');
    await userEvent.click(await screen.findByRole('button', { name: 'Unfold PR web' }));
    await arrive('web');
    expect(screen.getByRole('button', { name: 'Fold PR web' })).toBeVisible();
  });

  it('shows an error in the section of its folder only', async () => {
    const { arrive, fail } = show([folder('api', 1), folder('web', 2)]);
    await heading('web');
    await fail('api');
    await arrive('web');
    expect(await section('api')).toHaveTextContent('not loaded');
    await waitFor(() => expect(row('web')).toHaveAttribute('aria-current', 'true'));
    await userEvent.click(await screen.findByRole('button', { name: 'Unfold PR api' }));
    expect(await section('api')).toHaveTextContent('cannot read api');
  });

  it('loads merged pull requests only when the owner opens their heading', async () => {
    const { asked } = show(
      [folder('api', 1), folder('old', 2, {}, 'merged'), folder('older', 3, {}, 'merged')],
      { held: false },
    );
    const merged = await screen.findByRole('button', { name: '2 merged' });
    await waitFor(() => expect(row('api')).toBeVisible());
    expect(asked).toEqual(['api']);
    await userEvent.click(merged);
    await waitFor(() => expect(asked).toEqual(['api', 'old', 'older']));
  });

  describe('branches that another folder contains', () => {
    const inside = (name: string) =>
      folder(name, 0, { pullRequest: null, containedIn: '/work/whole' });
    const whole = folder('whole', 0, { pullRequest: null });

    it('share one heading after the open work, and load when the owner opens it', async () => {
      const { asked } = show([inside('part'), inside('piece'), whole], { held: false });
      const shared = await screen.findByRole('button', { name: '2 already in another branch' });
      await waitFor(() => expect(row('whole')).toHaveAttribute('aria-current', 'true'));
      expect(asked).toEqual(['whole']);
      expect(document.querySelector('[title="/work/part"]')).toBeNull();
      await userEvent.click(shared);
      expect(document.querySelector('[title="/work/part"]')).toHaveTextContent('in whole');
      await waitFor(() => expect(asked).toEqual(['whole', 'part', 'piece']));
    });

    it('keep their section when there is only one', async () => {
      show([folder('api', 1), inside('part'), whole], { held: false });
      await waitFor(() => expect(row('api')).toBeVisible());
      expect(document.querySelector('[title="/work/part"]')).toHaveTextContent('in whole');
      expect(screen.queryByRole('button', { name: /already in another branch/ })).toBeNull();
    });

    it('open for a link to one of their files', async () => {
      show([inside('part'), inside('piece'), whole], {
        held: false,
        focus: { path: '/work/piece/piece.go', nonce: 1 },
      });
      await waitFor(() => expect(row('piece')).toHaveAttribute('aria-current', 'true'));
    });
  });

  it('opens at a merged pull request when no other folder has changes', async () => {
    const empty = { diff: [], changes: [], pullRequest: null };
    show(
      [folder('main', 0, empty), folder('old', 2, {}, 'merged'), folder('older', 3, {}, 'merged')],
      {
        held: false,
      },
    );
    await waitFor(() => expect(row('old')).toHaveAttribute('aria-current', 'true'));
  });

  it('opens a linked file as soon as its own folder arrives', async () => {
    const { arrive } = show([folder('api', 1), folder('web', 2)], {
      focus: { path: '/work/web/web.go', nonce: 1 },
    });
    await heading('web');
    await arrive('web');
    await waitFor(() => expect(row('web')).toHaveAttribute('aria-current', 'true'));
  });

  it('opens a comment on an unchanged test at its code file once the folder arrives', async () => {
    const code = changeFile({
      path: 'web.go',
      tests: [{ testPath: 'web_test.go', notes: [], check: 'confirmed', checkedAt: 1 }],
    });
    const { arrive } = show([folder('api', 1), folder('web', 2, { changes: [change([code])] })], {
      threads: [thread({ root: '/work/web', path: 'web_test.go' })],
    });
    await arrive('api');
    await userEvent.click(await screen.findByRole('button', { name: /1 open comment/ }));
    await userEvent.click(screen.getByTitle('web/web_test.go'));
    expect(row('api')).toHaveAttribute('aria-current', 'true');
    await arrive('web');
    expect(await screen.findByRole('button', { name: /Back to web\.go/ })).toBeVisible();
  });

  it('keeps the files of a folder on screen while a change reloads it', async () => {
    const before = [folder('api', 1), folder('web', 2)];
    const { change: update } = show(before, { held: false });
    await waitFor(() => expect(row('api')).toBeVisible());
    const files = [changeFile({ path: 'api.go' }), changeFile({ path: 'new.go' })];
    update([folder('api', 1, { changes: [change(files)] }), before[1]!]);
    expect(row('api')).toBeVisible();
    await waitFor(() => expect(row('new')).toBeVisible());
    expect(row('api')).toHaveAttribute('aria-current', 'true');
  });

  it('puts a landed branch after the open work once every folder arrived', async () => {
    const none = { pullRequest: null };
    const landed = [{ ...change([changeFile({ path: 'done.go' })]), kind: 'landed' as const }];
    const { arrive } = show([
      folder('api', 1),
      folder('done', 0, { ...none, changes: landed, isGit: true }),
      folder('open', 0, none),
    ]);
    await heading('api');
    await arrive('api');
    await arrive('done');
    const folders = () =>
      [...document.querySelectorAll('section p[title]')].map((line) => line.getAttribute('title'));
    expect(folders()).toEqual(['/work/api', '/work/done', '/work/open']);
    await arrive('open');
    await waitFor(() => expect(folders()).toEqual(['/work/api', '/work/open', '/work/done']));
    expect(titles()[0]).toBe('PR api');
  });

  it('reads every folder at once from a daemon that cannot read one alone', async () => {
    const view = changesView({ workspaces: [folder('api', 1), folder('web', 2)] });
    const { request } = installBridge({
      'changes.get': () => view,
      'files.read': () => ({ content: fileContent }),
    });
    window.sessionhub!.daemonInfo = async () => ({
      app: '0.2.0',
      daemon: '0.1.0',
      features: ['changes-summary'],
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={null} />);
    await waitFor(() => expect(row('api')).toBeVisible());
    expect(request.mock.calls.filter(([method]) => method === 'changes.get')).toEqual([
      ['changes.get', { sessionId: 's1', mode: 'summary' }],
    ]);
  });
});
