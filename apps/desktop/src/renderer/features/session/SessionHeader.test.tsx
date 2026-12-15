import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { session } from '../../test/fixtures.ts';
import { SessionHeader } from './SessionHeader.tsx';

const shell = () => ({ busy: false, error: null, open: vi.fn() });

describe('SessionHeader', () => {
  it('asks before it archives a live session', async () => {
    const { request } = installBridge({ 'sessions.archive': () => null });
    renderWithQueries(
      <SessionHeader session={session({ state: 'working' })} childCount={0} shell={shell()} />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive this session?' });
    expect(request).not.toHaveBeenCalledWith('sessions.archive', expect.anything());
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    expect(request).toHaveBeenCalledWith('sessions.archive', { sessionId: 's1' });
  });

  it('names the sessions that archiving also stops', async () => {
    installBridge();
    renderWithQueries(
      <SessionHeader session={session({ state: 'ended' })} childCount={2} shell={shell()} />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Archive' }));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Archiving also stops and archives every session that this session started.',
    );
  });

  it('archives an ended session without children at once', async () => {
    const { request } = installBridge({ 'sessions.archive': () => null });
    renderWithQueries(
      <SessionHeader session={session({ state: 'ended' })} childCount={0} shell={shell()} />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Archive' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('sessions.archive', { sessionId: 's1' });
  });

  it('renames from the keyboard, and Escape cancels the rename', async () => {
    const { request } = installBridge({ 'sessions.rename': () => null });
    renderWithQueries(<SessionHeader session={session()} childCount={0} shell={shell()} />);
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
    renderWithQueries(<SessionHeader session={session()} childCount={0} shell={shell()} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stop' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Stop: The daemon stopped');
  });

  it('renames while another header action runs', async () => {
    const { request } = installBridge({
      'sessions.stop': () => new Promise(() => {}),
      'sessions.rename': () => null,
    });
    renderWithQueries(<SessionHeader session={session()} childCount={0} shell={shell()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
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
    renderWithQueries(<SessionHeader session={session()} childCount={0} shell={shell()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Add retries/ }));
    await user.keyboard('{Control>}a{/Control}Retry restores{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('The title is too long');
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveValue('Retry restores');
  });

  it('names the title button as a rename', () => {
    installBridge();
    renderWithQueries(<SessionHeader session={session()} childCount={0} shell={shell()} />);
    expect(screen.getByRole('button', { name: 'Rename Add retries' })).toBeInTheDocument();
  });

  it('keeps the focus on an action button while its request runs', async () => {
    installBridge({ 'sessions.stop': () => new Promise(() => {}) });
    renderWithQueries(<SessionHeader session={session()} childCount={0} shell={shell()} />);
    const stop = screen.getByRole('button', { name: 'Stop' });
    await userEvent.setup().click(stop);
    expect(stop).toHaveFocus();
    expect(stop).toHaveAttribute('aria-disabled', 'true');
  });

  it('opens no Archive confirmation while another action runs', async () => {
    installBridge({ 'sessions.stop': () => new Promise(() => {}) });
    renderWithQueries(<SessionHeader session={session()} childCount={0} shell={shell()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the Archive dialog open on Escape while the archive runs, so its error shows', async () => {
    let fail = (_: Error) => {};
    installBridge({
      'sessions.archive': () => new Promise((_, reject) => (fail = reject)),
    });
    renderWithQueries(
      <SessionHeader session={session({ state: 'working' })} childCount={0} shell={shell()} />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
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
    renderWithQueries(<SessionHeader session={session()} childCount={0} shell={control} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /Shell/ }));
    expect(control.open).toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Shell: No shell is configured');
  });

  it('shows the typed title until the session reports it', async () => {
    installBridge({ 'sessions.rename': () => null });
    const { rerender } = renderWithQueries(
      <SessionHeader session={session()} childCount={0} shell={shell()} />,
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
        shell={shell()}
      />,
    );
    expect(screen.getByRole('heading')).toHaveTextContent('Retry restores');
    rerender(
      <SessionHeader
        session={session({ title: 'Renamed elsewhere' })}
        childCount={0}
        shell={shell()}
      />,
    );
    expect(screen.getByRole('heading')).toHaveTextContent('Renamed elsewhere');
  });

  it('describes the Archive dialog with what archiving does', async () => {
    installBridge();
    renderWithQueries(
      <SessionHeader session={session({ state: 'working' })} childCount={0} shell={shell()} />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Archive' }));
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/stops this session/);
  });
});
