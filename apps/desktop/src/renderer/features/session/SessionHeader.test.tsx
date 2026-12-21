import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { session } from '../../test/fixtures.ts';
import { reviewComment, reviewView } from '../../test/reviews.ts';
import { SessionHeader } from './SessionHeader.tsx';

const shell = () => ({ busy: false, error: null, open: vi.fn() });

/** Opens the More menu and clicks the item whose label starts with the given text. */
const choose = async (user: ReturnType<typeof userEvent.setup>, label: string) => {
  await user.click(screen.getByRole('button', { name: 'More' }));
  await user.click(screen.getByRole('menuitem', { name: new RegExp(`^${label}`) }));
};

describe('SessionHeader', () => {
  const reviewSession = session({
    state: 'working',
    review: { slug: 'acme/widgets-api', number: 171, title: 'Retry restores', author: 'dana' },
  });

  it('warns that archiving a review loses its draft comments', async () => {
    installBridge({
      'reviews.get': () =>
        reviewView({
          comments: [
            reviewComment({ id: 1 }),
            reviewComment({ id: 2 }),
            reviewComment({ id: 3, state: 'proposed', origin: 'agent' }),
            reviewComment({ id: 4, state: 'submitted' }),
          ],
        }),
    });
    renderWithQueries(
      <SessionHeader
        session={reviewSession}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await choose(userEvent.setup(), 'Archive');
    const dialog = await screen.findByRole('dialog', { name: 'Archive this review?' });
    expect(dialog).toHaveTextContent('Its 2 draft comments are not sent and will be lost.');
  });

  it('keeps Archive off until the review loads', async () => {
    const { request } = installBridge({
      'reviews.get': () => new Promise(() => {}),
      'sessions.archive': () => null,
    });
    renderWithQueries(
      <SessionHeader
        session={reviewSession}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await choose(user, 'Archive');
    const archive = within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' });
    expect(archive).toHaveAttribute('aria-disabled', 'true');
    await user.click(archive);
    expect(request).not.toHaveBeenCalledWith('sessions.archive', expect.anything());
  });

  it('warns that drafts may be lost when the review fails to load, and still archives', async () => {
    const { request } = installBridge({
      'reviews.get': () => {
        throw new Error('The daemon stopped');
      },
      'sessions.archive': () => null,
    });
    renderWithQueries(
      <SessionHeader
        session={reviewSession}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await choose(user, 'Archive');
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('The daemon stopped')).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      'sessionhub could not read the review. Its draft comments, if it has any, are not sent and will be lost.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    expect(request).toHaveBeenCalledWith('sessions.archive', {
      sessionId: 's1',
      running: 'archive',
    });
  });

  it('asks as for any session before it archives a review without drafts', async () => {
    installBridge({ 'reviews.get': () => reviewView() });
    renderWithQueries(
      <SessionHeader
        session={reviewSession}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await choose(userEvent.setup(), 'Archive');
    const dialog = await screen.findByRole('dialog', { name: 'Archive Add retries?' });
    expect(dialog).not.toHaveTextContent('draft');
  });

  it('asks before it archives a live session', async () => {
    const { request } = installBridge({ 'sessions.archive': () => null });
    renderWithQueries(
      <SessionHeader
        session={session({ state: 'working' })}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await choose(user, 'Archive');
    const dialog = screen.getByRole('dialog', { name: 'Archive Add retries?' });
    expect(request).not.toHaveBeenCalledWith('sessions.archive', expect.anything());
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    expect(request).toHaveBeenCalledWith('sessions.archive', {
      sessionId: 's1',
      running: 'archive',
    });
  });

  it('starts on Cancel and archives only when Enter selects Archive', async () => {
    const { request } = installBridge({ 'sessions.archive': () => null });
    const user = userEvent.setup();
    renderWithQueries(
      <SessionHeader
        session={session({ state: 'working' })}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await choose(user, 'Archive');
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(dialog.getByRole('button', { name: 'Archive' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(request).not.toHaveBeenCalledWith('sessions.archive', expect.anything());

    await choose(user, 'Archive');
    await user.keyboard('{ArrowRight}{Enter}');
    expect(request).toHaveBeenCalledWith('sessions.archive', {
      sessionId: 's1',
      running: 'archive',
    });
  });

  describe('with sessions below that still run', () => {
    const header = (runningBelow: number) => (
      <SessionHeader
        session={session({ state: 'ended' })}
        childCount={2}
        runningBelow={runningBelow}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />
    );
    const keep = 'Keep them running. They stay in the sidebar without this session.';
    const stop = 'Stop and archive them too.';

    it('changes the running session option with Up and Down without moving the action focus', async () => {
      const { request } = installBridge({ 'sessions.archive': () => null });
      renderWithQueries(header(2));
      const user = userEvent.setup();
      await choose(user, 'Archive');
      const dialog = within(screen.getByRole('dialog'));
      const keepRunning = await dialog.findByRole('radio', { name: keep });
      const stopRunning = dialog.getByRole('radio', { name: stop });
      await user.keyboard('{ArrowDown}');
      expect(stopRunning).toBeChecked();
      expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
      await user.keyboard('{ArrowRight}{ArrowUp}');
      expect(keepRunning).toBeChecked();
      expect(dialog.getByRole('button', { name: 'Archive' })).toHaveFocus();
      expect(request).not.toHaveBeenCalledWith('sessions.archive', expect.anything());
      await user.keyboard('{ArrowDown}{Enter}');
      expect(request).toHaveBeenCalledWith('sessions.archive', {
        sessionId: 's1',
        running: 'archive',
      });
    });

    it('moves from a focused radio to an action without changing the radio choice', async () => {
      const { request } = installBridge({ 'sessions.archive': () => null });
      renderWithQueries(header(2));
      const user = userEvent.setup();
      await choose(user, 'Archive');
      const radio = await screen.findByRole('radio', { name: keep });
      await user.click(radio);
      await user.keyboard('{ArrowLeft}');
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
      await user.tab({ shift: true });
      expect(radio).toHaveFocus();
      await user.keyboard('{ArrowRight}');
      expect(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }),
      ).toHaveFocus();
      expect(radio).toBeChecked();
      await user.keyboard('{Enter}');
      expect(request).toHaveBeenCalledWith('sessions.archive', {
        sessionId: 's1',
        running: 'keep',
      });
    });

    it('says how many run and offers to keep them, which is the default', async () => {
      installBridge();
      renderWithQueries(header(2));
      await choose(userEvent.setup(), 'Archive');
      const dialog = screen.getByRole('dialog');
      expect(await within(dialog).findByRole('radio', { name: keep })).toBeChecked();
      expect(dialog).toHaveTextContent('2 sessions that this session started still run.');
      expect(within(dialog).getByRole('radio', { name: stop })).not.toBeChecked();
    });

    it('says it in the singular for one session', async () => {
      installBridge();
      renderWithQueries(header(1));
      await choose(userEvent.setup(), 'Archive');
      await screen.findByRole('radio', { name: keep });
      expect(screen.getByRole('dialog')).toHaveTextContent(
        '1 session that this session started still runs.',
      );
    });

    it('keeps the running sessions unless the owner chooses to stop them', async () => {
      const { request } = installBridge({ 'sessions.archive': () => null });
      renderWithQueries(header(2));
      const user = userEvent.setup();
      await choose(user, 'Archive');
      await screen.findByRole('radio', { name: keep });
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
      expect(request).toHaveBeenCalledWith('sessions.archive', {
        sessionId: 's1',
        running: 'keep',
      });
    });

    it('offers no choice, and says that it stops them, when the daemon cannot keep them', async () => {
      const { request } = installBridge({ 'sessions.archive': () => null });
      window.sessionhub!.daemonInfo = async () => ({ app: '0.2.0', daemon: '0.1.0', features: [] });
      renderWithQueries(header(2));
      const user = userEvent.setup();
      await choose(user, 'Archive');
      const dialog = screen.getByRole('dialog');
      await within(dialog).findByText(
        '2 sessions that this session started still run. Archiving stops and archives them too, because the daemon that runs is older than the app and cannot keep them.',
      );
      expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
      expect(request).toHaveBeenCalledWith('sessions.archive', {
        sessionId: 's1',
        running: 'archive',
      });
    });

    it('does not archive before it knows whether the daemon can keep them', async () => {
      const { request } = installBridge({ 'sessions.archive': () => null });
      window.sessionhub!.daemonInfo = () => new Promise(() => {});
      renderWithQueries(header(2));
      const user = userEvent.setup();
      await choose(user, 'Archive');
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
      expect(request).not.toHaveBeenCalledWith('sessions.archive', expect.anything());
    });

    it('asks the daemon again after a new connection, and offers the choice when it can keep them', async () => {
      installBridge();
      let connection: (state: 'connected' | 'disconnected') => void = () => {};
      window.sessionhub!.onConnection = (listener) => {
        connection = listener;
        return () => {};
      };
      let features: string[] = [];
      window.sessionhub!.daemonInfo = async () => ({ app: '0.1.0', daemon: '0.1.0', features });
      renderWithQueries(header(2));
      await choose(userEvent.setup(), 'Archive');
      const dialog = screen.getByRole('dialog');
      await within(dialog).findByText(/the daemon that runs is older than the app/);
      features = ['archive-keeps-running'];
      act(() => connection('disconnected'));
      act(() => connection('connected'));
      expect(await within(dialog).findByRole('radio', { name: keep })).toBeChecked();
    });

    it('stops and archives them when the owner chooses that', async () => {
      const { request } = installBridge({ 'sessions.archive': () => null });
      renderWithQueries(header(2));
      const user = userEvent.setup();
      await choose(user, 'Archive');
      const dialog = screen.getByRole('dialog');
      await user.click(await within(dialog).findByRole('radio', { name: stop }));
      await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
      expect(request).toHaveBeenCalledWith('sessions.archive', {
        sessionId: 's1',
        running: 'archive',
      });
    });

    it('offers no choice once the last of them ended', async () => {
      const { request } = installBridge({ 'sessions.archive': () => null });
      const { rerender } = renderWithQueries(header(1));
      const user = userEvent.setup();
      await choose(user, 'Archive');
      rerender(header(0));
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
      expect(request).toHaveBeenCalledWith('sessions.archive', {
        sessionId: 's1',
        running: 'archive',
      });
    });
  });

  it('names the ended sessions that it also archives', async () => {
    installBridge();
    renderWithQueries(
      <SessionHeader
        session={session({ state: 'ended' })}
        childCount={2}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await choose(userEvent.setup(), 'Archive');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'This session ended. Archiving also archives the ended sessions that this session started.',
    );
  });

  it('asks also before it archives an ended session without children', async () => {
    const { request } = installBridge({ 'sessions.archive': () => null });
    renderWithQueries(
      <SessionHeader
        session={session({ state: 'ended' })}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await choose(userEvent.setup(), 'Archive');
    expect(screen.getByRole('dialog', { name: 'Archive Add retries?' })).toBeInTheDocument();
    expect(request).not.toHaveBeenCalledWith('sessions.archive', expect.anything());
  });

  it('renames from the keyboard, and Escape cancels the rename', async () => {
    const { request } = installBridge({ 'sessions.rename': () => null });
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    screen.getByRole('button', { name: /Add retries/ }).focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Control>}a{/Control}Other title{Escape}');
    expect(request).not.toHaveBeenCalledWith('sessions.rename', expect.anything());
    expect(screen.getByRole('button', { name: /Add retries/ })).toHaveFocus();

    await user.keyboard('{Enter}');
    await user.keyboard('{Control>}a{/Control}Retry restores{Enter}');
    expect(request).toHaveBeenCalledWith('sessions.rename', {
      sessionId: 's1',
      title: 'Retry restores',
    });
  });

  it('shows why an action failed', async () => {
    installBridge({
      'sessions.stop': () => {
        throw new Error('The daemon stopped');
      },
    });
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await choose(userEvent.setup(), 'Stop');
    expect(await screen.findByRole('alert')).toHaveTextContent('Stop: The daemon stopped');
  });

  it('renames while another header action runs', async () => {
    const { request } = installBridge({
      'sessions.stop': () => new Promise(() => {}),
      'sessions.rename': () => null,
    });
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await choose(user, 'Stop');
    await user.click(screen.getByRole('button', { name: /Add retries/ }));
    await user.keyboard('{Control>}a{/Control}Retry restores{Enter}');
    expect(request).toHaveBeenCalledWith('sessions.rename', {
      sessionId: 's1',
      title: 'Retry restores',
    });
  });

  it('keeps the typed title when the rename fails', async () => {
    installBridge({
      'sessions.rename': () => {
        throw new Error('The title is too long');
      },
    });
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Add retries/ }));
    await user.keyboard('{Control>}a{/Control}Retry restores{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('The title is too long');
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveValue('Retry restores');
  });

  it('names the title button as a rename', () => {
    installBridge();
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Rename Add retries' })).toBeInTheDocument();
  });

  it('gives the focus back to the More button, and disables the item, while its request runs', async () => {
    installBridge({ 'sessions.stop': () => new Promise(() => {}) });
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await choose(user, 'Stop');
    const more = screen.getByRole('button', { name: 'More' });
    expect(more).toHaveFocus();
    await user.click(more);
    expect(screen.getByRole('menuitem', { name: /^Stop/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('opens the editor and the external terminal from the More menu', async () => {
    const { request } = installBridge({
      'sessions.openInEditor': () => null,
      'terminals.openExternal': () => null,
    });
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await choose(user, 'Open in editor');
    expect(request).toHaveBeenCalledWith('sessions.openInEditor', { sessionId: 's1' });
    await choose(user, 'External terminal');
    expect(request).toHaveBeenCalledWith('terminals.openExternal', { sessionId: 's1' });
  });

  it('starts the rename from the More menu', async () => {
    installBridge();
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await choose(userEvent.setup(), 'Rename');
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveFocus();
  });

  it('offers neither Stop nor Reopen for a session outside sessionhub', async () => {
    installBridge();
    renderWithQueries(
      <SessionHeader
        session={session({ outside: true })}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: /^Stop/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /^Reopen/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Shell/ })).not.toBeInTheDocument();
  });

  it('opens Settings from the last item of the More menu', async () => {
    installBridge();
    const onOpenSettings = vi.fn();
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={onOpenSettings}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getAllByRole('menuitem').at(-1)).toHaveAccessibleName(/^Settings/);
    await user.click(screen.getByRole('menuitem', { name: /^Settings/ }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('opens no Archive confirmation while another action runs', async () => {
    installBridge({ 'sessions.stop': () => new Promise(() => {}) });
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await choose(user, 'Stop');
    await choose(user, 'Archive');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the Archive dialog open on Escape while the archive runs, so its error shows', async () => {
    let fail = (_: Error) => {};
    installBridge({
      'sessions.archive': () => new Promise((_, reject) => (fail = reject)),
    });
    renderWithQueries(
      <SessionHeader
        session={session({ state: 'working' })}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await choose(user, 'Archive');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => fail(new Error('The daemon stopped')));
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(
      'The daemon stopped',
    );
  });

  it('opens the shared shell request from the Shell button and shows its error', async () => {
    installBridge();
    const control = { busy: false, error: 'No shell is configured', open: vi.fn() };
    renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={control}
        onOpenSettings={vi.fn()}
      />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: /Shell/ }));
    expect(control.open).toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Shell: No shell is configured');
  });

  it('shows the typed title until the session reports it', async () => {
    installBridge({ 'sessions.rename': () => null });
    const { rerender } = renderWithQueries(
      <SessionHeader
        session={session()}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Add retries/ }));
    await user.keyboard('{Control>}a{/Control}Retry restores{Enter}');
    await act(async () => {});
    expect(screen.getByRole('heading')).toHaveTextContent('Retry restores');
    rerender(
      <SessionHeader
        session={session({ title: 'Retry restores' })}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(screen.getByRole('heading')).toHaveTextContent('Retry restores');
    rerender(
      <SessionHeader
        session={session({ title: 'Renamed elsewhere' })}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(screen.getByRole('heading')).toHaveTextContent('Renamed elsewhere');
  });

  it('describes the Archive dialog with what archiving does', async () => {
    installBridge();
    renderWithQueries(
      <SessionHeader
        session={session({ state: 'working' })}
        childCount={0}
        runningBelow={0}
        shell={shell()}
        onOpenSettings={vi.fn()}
      />,
    );
    await choose(userEvent.setup(), 'Archive');
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/stops this session/);
  });

  describe('projects', () => {
    const project = {
      id: 'p1',
      name: 'Export',
      summary: '',
      ownerId: 'm1',
      createdAt: 1,
      updatedAt: 1,
    };
    const header = (patch: Parameters<typeof session>[0]) =>
      renderWithQueries(
        <SessionHeader
          session={session(patch)}
          childCount={0}
          runningBelow={0}
          shell={shell()}
          onOpenSettings={vi.fn()}
        />,
      );
    const menuLabels = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: 'More' }));
      return screen.getAllByRole('menuitem').map((item) => item.textContent);
    };

    it('offers Remove from project only for a project session, and sends it', async () => {
      const { request } = installBridge({
        'projects.list': () => [project],
        'projects.removeSession': () => null,
      });
      header({ projectId: 'p1' });
      const user = userEvent.setup();
      const labels = await menuLabels(user);
      expect(labels).toContain('Remove from project');
      expect(labels).not.toContain('Add to project');
      expect(labels).not.toContain('New project from this session');
      await user.click(screen.getByRole('menuitem', { name: 'Remove from project' }));
      expect(request).toHaveBeenCalledWith('projects.removeSession', { sessionId: 's1' });
    });

    it('adds a session outside a project to the project that the owner picks', async () => {
      const { request } = installBridge({
        'projects.list': () => [project],
        'projects.addSession': () => null,
      });
      header({ projectId: null });
      const user = userEvent.setup();
      // The item waits for the list of projects.
      await screen.findByRole('button', { name: 'More' });
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith('projects.list', {}));
      const labels = await menuLabels(user);
      expect(labels).not.toContain('Remove from project');
      await user.click(screen.getByRole('menuitem', { name: 'Add to project' }));
      const dialog = screen.getByRole('dialog', { name: 'Add Add retries to a project' });
      await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Project' }), 'Export');
      await user.click(within(dialog).getByRole('button', { name: 'Add' }));
      expect(request).toHaveBeenCalledWith('projects.addSession', {
        projectId: 'p1',
        sessionId: 's1',
      });
      await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('makes a new project from the session, named after it unless the owner types a name', async () => {
      const { request } = installBridge({
        'projects.list': () => [],
        'projects.create': () => project,
      });
      header({ projectId: null });
      const user = userEvent.setup();
      expect(await menuLabels(user)).not.toContain('Add to project');
      await user.click(screen.getByRole('menuitem', { name: 'New project from this session' }));
      const dialog = screen.getByRole('dialog', { name: 'New project from Add retries' });
      const name = within(dialog).getByRole('textbox', { name: 'Project name' });
      expect(name).toHaveValue('Add retries');
      await user.clear(name);
      await user.type(name, 'Export');
      await user.click(within(dialog).getByRole('button', { name: 'Create' }));
      expect(request).toHaveBeenCalledWith('projects.create', {
        name: 'Export',
        fromSessionId: 's1',
      });
    });

    it('shows no project items for a session from a daemon without projects', async () => {
      installBridge();
      header({});
      const labels = await menuLabels(userEvent.setup());
      expect(labels.some((label) => label?.includes('project'))).toBe(false);
    });
  });
});
