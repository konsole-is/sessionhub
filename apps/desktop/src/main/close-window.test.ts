import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloseWindow, OnceNotice, type CloseActions } from './close-window.ts';

function setup(over: Partial<CloseActions> = {}) {
  let seen = false;
  const actions = {
    quitting: () => false,
    tray: async () => true,
    working: () => 2,
    noticeSeen: () => seen,
    showNotice: vi.fn(() => (seen = true)),
    hide: vi.fn(),
    close: vi.fn(),
    ...over,
  };
  const window = new CloseWindow(actions);
  /** A close by the user. Resolves whether the window may close at once. */
  const close = async () => {
    const event = { preventDefault: vi.fn() };
    await window.closing(event);
    return event.preventDefault.mock.calls.length === 0;
  };
  return { actions, window, close, skipNotice: () => (seen = true) };
}

describe('CloseWindow', () => {
  it('shows the notice at the first close and hides the window at the second', async () => {
    const { actions, close } = setup();
    expect(await close()).toBe(false);
    expect(actions.showNotice).toHaveBeenCalledExactlyOnceWith({ tray: true, working: 2 });
    expect(actions.hide).not.toHaveBeenCalled();
    await close();
    expect(actions.showNotice).toHaveBeenCalledOnce();
    expect(actions.hide).toHaveBeenCalledOnce();
    expect(actions.close).not.toHaveBeenCalled();
  });

  it('closes the window without a tray, after the notice when an agent works', async () => {
    const { actions, close } = setup({ tray: async () => false });
    await close();
    expect(actions.showNotice).toHaveBeenCalledExactlyOnceWith({ tray: false, working: 2 });
    await close();
    expect(actions.close).toHaveBeenCalledOnce();
    expect(actions.hide).not.toHaveBeenCalled();
    // The close that this asked for passes.
    expect(await close()).toBe(true);
  });

  it('keeps the notice for later when no agent works and there is no tray', async () => {
    const { actions, close } = setup({ tray: async () => false, working: () => 0 });
    await close();
    expect(actions.showNotice).not.toHaveBeenCalled();
    expect(actions.close).toHaveBeenCalledOnce();
  });

  it('goes on with the close when the page cannot show the notice', async () => {
    const { actions, close } = setup({ showNotice: () => false });
    await close();
    expect(actions.hide).toHaveBeenCalledOnce();
  });

  it('never holds back a quit', async () => {
    let quitting = true;
    const { actions, close } = setup({ quitting: () => quitting });
    expect(await close()).toBe(true);
    expect(actions.showNotice).not.toHaveBeenCalled();

    // A quit that comes while the app looks for the tray ends the window too.
    quitting = false;
    const late = setup({
      quitting: () => quitting,
      tray: async () => {
        quitting = true;
        return true;
      },
    });
    late.skipNotice();
    await late.close();
    expect(late.actions.hide).not.toHaveBeenCalled();
  });

  it('knows that the window is in the tray until it shows again', async () => {
    const { window, close } = setup();
    await close();
    expect(window.inTray).toBe(false);
    await close();
    expect(window.inTray).toBe(true);
    window.shown();
    expect(window.inTray).toBe(false);
  });

  it('drops a close when the owner opens the window before the tray answers', async () => {
    const { actions, window, close, skipNotice } = setup();
    skipNotice();
    const closing = close();
    window.shown();
    await closing;
    expect(actions.hide).not.toHaveBeenCalled();
    expect(window.inTray).toBe(false);
  });

  it('decides a newer close by its own answer about the tray', async () => {
    const answers: ((tray: boolean) => void)[] = [];
    const { actions, window, close, skipNotice } = setup({
      tray: () => new Promise((resolve) => answers.push(resolve)),
    });
    skipNotice();
    const older = close();
    window.shown();
    const newer = close();
    answers[0]!(true);
    await older;
    expect(actions.hide).not.toHaveBeenCalled();
    answers[1]!(false);
    await newer;
    expect(actions.hide).not.toHaveBeenCalled();
    expect(actions.close).toHaveBeenCalledOnce();
  });

  it('handles two quick closes as one', async () => {
    const { actions, close, skipNotice } = setup();
    skipNotice();
    await Promise.all([close(), close()]);
    expect(actions.hide).toHaveBeenCalledOnce();
  });
});

describe('OnceNotice', () => {
  let folder: string;
  beforeEach(() => (folder = mkdtempSync(join(tmpdir(), 'notice-'))));
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('remembers across starts that the notice showed', () => {
    const file = join(folder, 'close-notice.json');
    const notice = new OnceNotice(file);
    expect(notice.seen).toBe(false);
    notice.mark();
    expect(notice.seen).toBe(true);
    expect(new OnceNotice(file).seen).toBe(true);
  });

  it('shows once for each start when it cannot save', () => {
    const file = join(folder, 'missing', 'close-notice.json');
    const notice = new OnceNotice(file);
    notice.mark();
    expect(notice.seen).toBe(true);
    expect(new OnceNotice(file).seen).toBe(false);
  });
});
