import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { CloseNoticeDialog, CloseNotices } from './CloseNotice.tsx';

const show = (props: { platform: string; tray: boolean; working: number }) => {
  render(<CloseNoticeDialog {...props} onClose={() => {}} onConfirm={() => {}} />);
  const dialog = screen.getByRole('dialog');
  return dialog.textContent;
};

describe('CloseNotices', () => {
  it('waits for the main process, and closes the window when the user confirms', async () => {
    const { appWindow, noticeClose } = installBridge();
    render(<CloseNotices />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => noticeClose({ tray: true, working: 2 }));
    expect(screen.getByRole('dialog', { name: 'Your 2 agents keep working' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Close window' }));
    expect(appWindow.close).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the window open after Cancel', async () => {
    const { appWindow, noticeClose } = installBridge();
    render(<CloseNotices />);
    act(() => noticeClose({ tray: true, working: 0 }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(appWindow.close).not.toHaveBeenCalled();
  });

  it('goes away when a second close hides the window', () => {
    const { noticeClose, hideWindow } = installBridge();
    render(<CloseNotices />);
    act(() => noticeClose({ tray: true, working: 1 }));
    act(() => hideWindow());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('CloseNoticeDialog', () => {
  it.each([
    ['linux', 'system tray'],
    ['darwin', 'menu bar'],
    ['win32', 'taskbar'],
  ])('names the place of the icon on %s', (platform, place) => {
    const text = show({ platform, tray: true, working: 0 });
    expect(text).toContain(`sessionhub stays in the ${place}`);
    expect(text).toContain(`in the ${place} to open sessionhub again`);
  });

  it('promises notifications only while the app stays in the tray', () => {
    expect(show({ platform: 'linux', tray: true, working: 1 })).toContain(
      'You still get a notification when an agent needs you.',
    );
  });

  it('says without a tray when notifications stop', () => {
    const text = show({ platform: 'linux', tray: false, working: 1 });
    expect(text).toContain('Your agent keeps working');
    expect(text).toContain(
      'While it is closed, you get no notifications, unless the floating panel is open.',
    );
  });
});
