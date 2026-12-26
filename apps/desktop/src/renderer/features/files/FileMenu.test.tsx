import { useContext, useMemo } from 'react';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FileLocation } from '@sessionhub/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { changesView } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SharedFileContext } from '../overview/FilePage.tsx';
import { FileMenuContext, FileMenuProvider, type FileMenuActions } from './FileMenu.tsx';
import type { FileLink } from './linked-file.ts';

const root = '/work/widgets-api';
const at = { x: 10, y: 20 };
const link = (patch: Partial<FileLink> = {}): FileLink => ({
  root,
  path: 'docs/plan.md',
  line: null,
  changed: false,
  ...patch,
});

let menu: FileMenuActions;
const read = vi.fn();
const showChanges = vi.fn();
let locations: Array<FileLocation | null>;
let openInEditor: () => null;

function Opener() {
  const actions = useContext(FileMenuContext)!;
  return <button onClick={() => (menu = actions)}>Link</button>;
}

function Harness({ sessionId = 's1', reading }: { sessionId?: string; reading?: string }) {
  const reader = useMemo(
    () => ({ open: read, file: reading ? { path: reading, line: null } : null, source: null }),
    [reading],
  );
  return (
    <SharedFileContext value={reader}>
      <FileMenuProvider sessionId={sessionId} onShowChanges={showChanges}>
        <Opener />
      </FileMenuProvider>
    </SharedFileContext>
  );
}

async function setup() {
  const view = renderWithQueries(<Harness />);
  await userEvent.click(screen.getByRole('button', { name: 'Link' }));
  const place = vi.spyOn(window.sessionhub!, 'openPathIn');
  return { ...view, place };
}
const labels = () => screen.getAllByRole('menuitem').map((item) => item.textContent.trim());

describe('FileMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    locations = [{ root, path: 'docs/plan.md' }];
    openInEditor = vi.fn(() => null);
    installBridge({
      'files.locate': () => locations,
      'files.openInEditor': () => openInEditor(),
      'changes.get': () => changesView(),
    });
  });

  it.each([
    [link(), ['Read here', 'Open in editor', 'Show in folder']],
    [link({ changed: true }), ['Read here', 'See in Changes', 'Open in editor', 'Show in folder']],
    [
      link({ path: 'out/report.html' }),
      ['Read here', 'Open in browser', 'Open in editor', 'Show in folder'],
    ],
    [link({ path: 'chart.png' }), ['Open', 'Show in folder']],
  ])('offers only the places that fit the file %#', async (file, expected) => {
    await setup();
    act(() => menu.show(file, at));
    expect(labels()).toEqual(expected);
  });

  it('reads the file, or shows its changes at the line', async () => {
    await setup();
    const file = link({ changed: true, line: 12 });
    act(() => menu.show(file, at));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Read here' }));
    expect(read).toHaveBeenCalledWith({ path: `${root}/docs/plan.md`, line: 12 }, true);
    expect(screen.queryByRole('menu')).toBeNull();
    act(() => menu.show(file, at));
    await userEvent.click(screen.getByRole('menuitem', { name: 'See in Changes' }));
    expect(showChanges).toHaveBeenCalledWith(`${root}/docs/plan.md`, 12);
  });

  it('opens the browser and the folder at the full path', async () => {
    const { place } = await setup();
    const file = link({ path: 'out/report.html' });
    act(() => menu.show(file, at));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Open in browser' }));
    expect(place).toHaveBeenLastCalledWith('browser', `${root}/out/report.html`);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    act(() => menu.show(file, at));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Show in folder' }));
    expect(place).toHaveBeenLastCalledWith('folder', `${root}/out/report.html`);
  });

  it('stays open with the reason when the desktop cannot open a picture', async () => {
    const { place } = await setup();
    place.mockRejectedValue(new Error('no app for this file'));
    const onChosen = vi.fn();
    act(() => menu.show(link({ path: 'chart.png' }), at, undefined, onChosen));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Open' }));
    expect(place).toHaveBeenCalledWith('viewer', `${root}/chart.png`);
    expect(await screen.findByText('no app for this file')).toBeVisible();
    expect(onChosen).not.toHaveBeenCalled();
  });

  it('opens a file outside the session in the editor through the app, at its line', async () => {
    const { place } = await setup();
    act(() => menu.show(link({ root: '/', path: 'notes.md', outside: true, line: 3 }), at));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Open in editor' }));
    expect(place).toHaveBeenCalledWith('editor', '/notes.md', 3);
    expect(openInEditor).not.toHaveBeenCalled();
  });

  it.each([
    ['Open', link({ path: 'chart.png' })],
    ['Open in browser', link({ path: 'report.html' })],
    ['Open in editor', link({ root: '/', path: 'notes.md', outside: true })],
    ['Show in folder', link()],
  ])('does not %s once the daemon refuses the file', async (name, file) => {
    const { place } = await setup();
    act(() => menu.show(file, at));
    locations = [null];
    await userEvent.click(screen.getByRole('menuitem', { name }));
    expect(await screen.findByText('File unavailable. It may have moved.')).toBeVisible();
    expect(place).not.toHaveBeenCalled();
  });

  it('stays open with the reason when a place fails', async () => {
    openInEditor = () => {
      throw new Error('the editor command is empty');
    };
    await setup();
    act(() => menu.show(link(), at));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Open in editor' }));
    expect(await screen.findByText('the editor command is empty')).toBeVisible();
    expect(screen.getByRole('menu')).toBeVisible();
  });

  it('stays open with the reason when the app cannot open an outside file', async () => {
    const { place } = await setup();
    place.mockRejectedValue(new Error('the editor command is empty'));
    const onChosen = vi.fn();
    const file = link({ root: '/', path: 'notes.md', outside: true });
    act(() => menu.show(file, at, undefined, onChosen));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Open in editor' }));
    expect(await screen.findByText('the editor command is empty')).toBeVisible();
    expect(onChosen).not.toHaveBeenCalled();
  });

  it('leaves the menu of another file open when a slow place opens', async () => {
    const { place } = await setup();
    const started = Promise.withResolvers<void>();
    place.mockReturnValue(started.promise);
    act(() => menu.show(link(), at));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Show in folder' }));
    await userEvent.keyboard('{Escape}');
    act(() => menu.show(link({ path: 'docs/other.md' }), at));
    await act(async () => started.resolve());
    expect(screen.getByRole('menu', { name: 'Open other.md' })).toBeVisible();
  });

  it('works with the keyboard, and gives the focus back on Escape', async () => {
    await setup();
    act(() => menu.show(link({ changed: true }), at));
    expect(screen.getByRole('menuitem', { name: 'Read here' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'See in Changes' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Link' })).toHaveFocus();
    act(() => menu.show(link({ changed: true }), at));
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(showChanges).toHaveBeenCalledOnce();
  });

  it('closes on a click outside', async () => {
    await setup();
    act(() => menu.show(link(), at));
    await userEvent.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('counts a file as opened only once the owner chose a place', async () => {
    await setup();
    const onChosen = vi.fn();
    await act(() => menu.showPath({ path: 'docs/plan.md', line: null }, at, onChosen));
    expect(onChosen).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Read here' }));
    expect(onChosen).toHaveBeenCalledOnce();
  });

  it('lets the reader say that a file is missing', async () => {
    locations = [null];
    await setup();
    const file = { path: 'docs/gone.md', line: null };
    await act(() => menu.showPath(file, at));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(read).toHaveBeenCalledWith(file, true);
  });

  it('shows the menu of a file that is found later', async () => {
    await setup();
    const found = Promise.withResolvers<FileLink>();
    const shown = menu.showFound(found.promise, at);
    // The owner still holds the link key of the click.
    await userEvent.keyboard('{Control>}{Control>}');
    await act(async () => {
      found.resolve(link());
      await shown;
    });
    expect(screen.getByRole('menu', { name: 'Open plan.md' })).toBeVisible();
  });

  type Rerender = Awaited<ReturnType<typeof setup>>['rerender'];
  it.each<[string, (rerender: Rerender) => unknown]>([
    ['went to another session', (rerender) => rerender(<Harness sessionId="s2" />)],
    ['opened another file', (rerender) => rerender(<Harness reading="/work/other.md" />)],
    ['clicked elsewhere', () => userEvent.click(document.body)],
    ['pressed a key', () => userEvent.keyboard('{Control>}3{/Control}')],
  ])('opens no menu once the owner %s', async (_, move) => {
    const { rerender } = await setup();
    const found = Promise.withResolvers<FileLink>();
    const shown = menu.showFound(found.promise, at);
    await act(async () => move(rerender));
    await act(async () => {
      found.resolve(link());
      await shown;
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('stays closed when the owner comes back to its session', async () => {
    const view = await setup();
    act(() => menu.show(link(), at));
    view.rerender(<Harness sessionId="s2" />);
    view.rerender(<Harness />);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('reads an outside file here, and leaves a file of the session to the caller', async () => {
    await setup();
    const inside = vi.fn();
    await act(() => menu.readOutside('docs/plan.md', inside));
    expect(inside).toHaveBeenCalledOnce();
    locations = [{ root: '/home/me', path: 'notes.md', outside: true }];
    await act(() => menu.readOutside('/home/me/notes.md', inside));
    expect(read).toHaveBeenCalledWith({ path: '/home/me/notes.md', line: null });
    expect(inside).toHaveBeenCalledOnce();
  });
});
