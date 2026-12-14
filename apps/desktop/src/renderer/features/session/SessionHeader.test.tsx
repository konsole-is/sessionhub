import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { SessionHeader } from './SessionHeader.tsx';

describe('SessionHeader', () => {
  it('asks before it archives a live session', async () => {
    const { request } = installBridge({ 'sessions.archive': () => null });
    render(<SessionHeader session={session({ state: 'working' })} childCount={0} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive this session?' });
    expect(request).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    expect(request).toHaveBeenCalledWith('sessions.archive', { sessionId: 's1' });
  });

  it('names the sessions that archiving also stops', async () => {
    installBridge();
    render(<SessionHeader session={session({ state: 'ended' })} childCount={2} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Archive' }));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Archiving also stops and archives every session that this session started.',
    );
  });

  it('archives an ended session without children at once', async () => {
    const { request } = installBridge({ 'sessions.archive': () => null });
    render(<SessionHeader session={session({ state: 'ended' })} childCount={0} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Archive' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('sessions.archive', { sessionId: 's1' });
  });

  it('renames from the keyboard, and Escape cancels the rename', async () => {
    const { request } = installBridge({ 'sessions.rename': () => null });
    render(<SessionHeader session={session()} childCount={0} />);
    const user = userEvent.setup();
    screen.getByRole('button', { name: /Add retries/ }).focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Control>}a{/Control}Other title{Escape}');
    expect(request).not.toHaveBeenCalled();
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
    render(<SessionHeader session={session()} childCount={0} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stop' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The daemon stopped');
  });

  it('renames while another header action runs', async () => {
    const { request } = installBridge({
      'sessions.stop': () => new Promise(() => {}),
      'sessions.rename': () => null,
    });
    render(<SessionHeader session={session()} childCount={0} />);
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
    render(<SessionHeader session={session()} childCount={0} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Add retries/ }));
    await user.keyboard('{Control>}a{/Control}Retry restores{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('The title is too long');
    expect(screen.getByRole('textbox', { name: 'Session title' })).toHaveValue('Retry restores');
  });

  it('names the title button as a rename', () => {
    installBridge();
    render(<SessionHeader session={session()} childCount={0} />);
    expect(screen.getByRole('button', { name: 'Rename Add retries' })).toBeInTheDocument();
  });

  it('keeps the focus on an action button while its request runs', async () => {
    installBridge({ 'sessions.stop': () => new Promise(() => {}) });
    render(<SessionHeader session={session()} childCount={0} />);
    const stop = screen.getByRole('button', { name: 'Stop' });
    await userEvent.setup().click(stop);
    expect(stop).toHaveFocus();
    expect(stop).toHaveAttribute('aria-disabled', 'true');
  });
});
