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

/** Renders the tab. `arrive('api')` sends the files of api, and `arrive('api details')` the rest. */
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
        return held ? gate(mode === 'details' ? `${root} details` : root).promise : undefined;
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
    hold: (...names: string[]) => {
      held = true;
      for (const name of names) gates.delete(`/work/${name}`);
    },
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
/** The folders in the order of the file list. */
const folders = () =>
  [...document.querySelectorAll('section p[title]')].map((line) =>
    line.getAttribute('title')!.replace('/work/', ''),
  );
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

  it('opens a folder that the owner clicked before any file showed', async () => {
    const { arrive } = show([folder('api', 1), folder('web', 2)]);
    await userEvent.click(await heading('web'));
    await arrive('api');
    expect(row('api')).toHaveAttribute('aria-current', 'true');
    await arrive('web');
    await waitFor(() => expect(row('web')).toHaveAttribute('aria-current', 'true'));
  });

  it('leaves the file that the owner picked after a click before any file showed', async () => {
    const two = [changeFile({ path: 'api.go' }), changeFile({ path: 'other.go' })];
    const { arrive } = show([folder('api', 1, { changes: [change(two)] }), folder('web', 2)]);
    await userEvent.click(await heading('web'));
    await arrive('api');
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

    it('say which branch has them, also when no folder has a pull request', async () => {
      show([inside('part'), whole], { held: false });
      await waitFor(() => expect(row('whole')).toHaveAttribute('aria-current', 'true'));
      expect(titles()).toEqual(['No pull request yet', 'No pull request yet']);
      expect(document.querySelector('[title="/work/part"]')).toHaveTextContent('in whole');
    });

    it('come before a merged pull request, also when it is the only one', async () => {
      const merged = folder('merged', 9, {}, 'merged');
      show([merged, inside('part'), inside('piece'), whole], { held: false });
      await screen.findByRole('button', { name: '2 already in another branch' });
      expect(titles()).toEqual(['No pull request yet', '2 already in another branch', 'PR merged']);
    });

    it('leave the first place to open work, also when another branch landed', async () => {
      const landed = folder('landed', 0, {
        pullRequest: null,
        isGit: true,
        changes: [{ ...change([changeFile({ path: 'landed.go' })]), kind: 'landed' }],
      });
      const { arrive } = show([landed, inside('part'), whole]);
      await waitFor(() => expect(titles()).toHaveLength(3));
      await arrive('landed');
      await arrive('part');
      expect(document.querySelector('[aria-current]')).toBeNull();
      await arrive('whole');
      await waitFor(() => expect(row('whole')).toHaveAttribute('aria-current', 'true'));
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

  it('scrolls to a linked line also after a change reloaded its folder', async () => {
    const all = [folder('api', 1), folder('web', 2)];
    const { asked, change: update, rerender } = show(all, { held: false });
    await waitFor(() => expect(row('api')).toBeVisible());
    const more = [changeFile({ path: 'web.go' }), changeFile({ path: 'new.go' })];
    update([all[0]!, { ...all[1]!, changes: [change(more)] }]);
    await waitFor(() => expect(asked).toHaveLength(4));
    rerender(
      <ChangesView sessionId="s1" focus={{ path: '/work/web/web.go', line: 20, nonce: 1 }} />,
    );
    await waitFor(() => expect(row('new')).toBeVisible());
    const lines = () =>
      vi
        .mocked(Element.prototype.scrollIntoView)
        .mock.contexts.map((element) => (element as HTMLElement).dataset.line);
    await waitFor(() => expect(lines()).toContain('20'));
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

  it('opens a newer link in place of a comment whose folder still loads', async () => {
    const all = [folder('api', 1), folder('web', 2), folder('lib', 3)];
    const { arrive, rerender } = show(all, {
      threads: [thread({ root: '/work/web', path: 'web.go' })],
    });
    await arrive('api');
    await userEvent.click(await screen.findByRole('button', { name: /1 open comment/ }));
    await userEvent.click(screen.getByTitle('web/web.go'));
    rerender(<ChangesView sessionId="s1" focus={{ path: '/work/lib/lib.go', nonce: 1 }} />);
    await arrive('lib');
    await waitFor(() => expect(row('lib')).toHaveAttribute('aria-current', 'true'));
    await arrive('web');
    expect(row('lib')).toHaveAttribute('aria-current', 'true');
  });

  it('opens a newer comment in place of a link whose folder still loads', async () => {
    const { arrive } = show([folder('api', 1), folder('web', 2), folder('lib', 3)], {
      threads: [thread({ root: '/work/web', path: 'web.go' })],
      focus: { path: '/work/lib/lib.go', nonce: 1 },
    });
    await userEvent.click(await screen.findByRole('button', { name: /1 open comment/ }));
    await userEvent.click(screen.getByTitle('web/web.go'));
    await arrive('web');
    await waitFor(() => expect(row('web')).toHaveAttribute('aria-current', 'true'));
    await arrive('lib');
    expect(row('web')).toHaveAttribute('aria-current', 'true');
  });

  it('opens the folder or the comment that the owner picked last, whichever loads first', async () => {
    const all = ['api', 'web', 'lib', 'docs'].map((name, index) => folder(name, index + 1));
    const { arrive } = show(all, { threads: [thread({ root: '/work/web', path: 'web.go' })] });
    await arrive('api');
    await userEvent.click(await screen.findByRole('button', { name: /1 open comment/ }));
    await userEvent.click(screen.getByTitle('web/web.go'));
    await userEvent.click(await heading('lib'));
    await arrive('web');
    expect(row('api')).toHaveAttribute('aria-current', 'true');
    await arrive('lib');
    await waitFor(() => expect(row('lib')).toHaveAttribute('aria-current', 'true'));
    await userEvent.click(await heading('docs'));
    await userEvent.click(screen.getByTitle('web/web.go'));
    await waitFor(() => expect(row('web')).toHaveAttribute('aria-current', 'true'));
    await arrive('docs');
    expect(row('web')).toHaveAttribute('aria-current', 'true');
  });

  it('leaves the file that the owner picked after a link whose folder still loads', async () => {
    const two = [changeFile({ path: 'api.go' }), changeFile({ path: 'other.go' })];
    const { arrive } = show([folder('api', 1, { changes: [change(two)] }), folder('web', 2)], {
      focus: { path: '/work/web/web.go', nonce: 1 },
    });
    await heading('api');
    await arrive('api');
    await userEvent.click(await screen.findByRole('button', { name: /^other\.go/ }));
    await arrive('web');
    expect(row('other')).toHaveAttribute('aria-current', 'true');
  });

  it.each([
    ['a click', (button: HTMLElement) => userEvent.click(button)],
    [
      'Enter',
      (button: HTMLElement) => {
        button.focus();
        return userEvent.keyboard('{Enter}');
      },
    ],
  ])('opens a folder first after %s on its line, without any pull request', async (how, act) => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    const { asked, arrive } = show(names.map((name) => folder(name, 0, { pullRequest: null })));
    await act(await screen.findByRole('button', { name: /^f\s*· f$/ }));
    await arrive('a');
    expect(asked).toEqual(['a', 'b', 'c', 'd', 'f']);
    await arrive('f');
    await waitFor(() => expect(row('f')).toHaveAttribute('aria-current', 'true'));
    if (how === 'Enter') expect(row('f')).toHaveFocus();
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
    expect(folders()).toEqual(['api', 'done', 'open']);
    await arrive('open');
    await waitFor(() => expect(folders()).toEqual(['api', 'open', 'done']));
    expect(titles()[0]).toBe('PR api');
  });

  it('moves landed branches one time, after the details of every folder, also when they reload', async () => {
    const landed = (name: string) =>
      folder(name, 0, {
        pullRequest: null,
        isGit: true,
        detailsPending: true,
        changes: [{ ...change([changeFile({ path: `${name}.go` })]), kind: 'landed' }],
      });
    const all = [
      folder('api', 1),
      landed('done'),
      folder('open', 0, { pullRequest: null }),
      landed('old'),
      folder('last', 0, { pullRequest: null }),
    ];
    const { arrive, hold, change: update } = show(all);
    await heading('api');
    for (const name of ['api', 'done', 'open', 'old', 'last']) await arrive(name);
    await arrive('done details');
    expect(folders()).toEqual(['api', 'done', 'open', 'old', 'last']);
    await arrive('old details');
    expect(folders()).toEqual(['api', 'open', 'last', 'done', 'old']);
    hold('done details', 'old details');
    update(all);
    await arrive('api');
    expect(folders()).toEqual(['api', 'open', 'last', 'done', 'old']);
  });

  it('moves branches that landed one time when a change reloads every folder', async () => {
    const none = { pullRequest: null, isGit: true };
    const before = [folder('api', 1), ...['b', 'c', 'd'].map((name) => folder(name, 0, none))];
    const { arrive, hold, change: update } = show(before, { held: false });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    hold('api', 'b', 'c', 'd');
    update(
      before.map((item) =>
        ['b', 'c'].includes(item.name)
          ? { ...item, changes: item.changes.map((group) => ({ ...group, kind: 'landed' })) }
          : item,
      ),
    );
    await arrive('b');
    await arrive('d');
    await arrive('api');
    expect(folders()).toEqual(['api', 'b', 'c', 'd']);
    await arrive('c');
    await waitFor(() => expect(folders()).toEqual(['api', 'd', 'b', 'c']));
  });

  it('reloads a section that the owner opened after it loaded before the closed ones', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const all = names.map((name, index) => folder(name, index + 1));
    const { asked, hold, change: update } = show(all, { held: false });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    await waitFor(() => expect(asked).toHaveLength(7));
    await userEvent.click(await screen.findByRole('button', { name: 'Unfold PR g' }));
    hold();
    update(all);
    await waitFor(() => expect(asked).toHaveLength(11));
    expect(asked.slice(7)).toEqual(['g', 'a', 'b', 'c']);
  });

  it('reloads a folder whose group the owner opened before the others, without any pull request', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const all = names.map((name) => folder(name, 0, { pullRequest: null }));
    const { asked, hold, change: update } = show(all, { held: false });
    await waitFor(() => expect(asked).toHaveLength(7));
    await userEvent.click(await screen.findByRole('button', { name: 'Fold Group g' }));
    await userEvent.click(screen.getByRole('button', { name: 'Unfold Group g' }));
    hold();
    update(all);
    await waitFor(() => expect(asked).toHaveLength(11));
    expect(asked.slice(7)).toContain('g');
  });

  it('reloads only the folder that a change names', async () => {
    const { asked, client } = show([folder('api', 1), folder('web', 2)], { held: false });
    await waitFor(() => expect(asked).toEqual(['api', 'web']));
    await waitFor(() => expect(row('api')).toBeVisible());
    act(() => invalidateTopic(client, 'changes', 's1', '/work/web'));
    await waitFor(() => expect(asked).toEqual(['api', 'web', 'web']));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toEqual(['api', 'web', 'web']);
  });

  it('shows why a folder without changes did not load again', async () => {
    const empty = folder('api', 0, { pullRequest: null, isGit: true, diff: [], changes: [] });
    const { hold, fail, change: update } = show([empty], { held: false });
    await screen.findByText('No changes against the base branch.');
    hold('api');
    update([empty]);
    await fail('api');
    expect(await screen.findByText('cannot read api')).toBeVisible();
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
