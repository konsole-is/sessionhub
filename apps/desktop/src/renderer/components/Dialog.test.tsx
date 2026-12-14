import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog.tsx';

describe('Dialog', () => {
  it('focuses the first control of its content', () => {
    render(
      <Dialog label="Open a repo" onClose={vi.fn()}>
        <input aria-label="Repo" />
      </Dialog>,
    );
    expect(screen.getByRole('textbox', { name: 'Repo' })).toHaveFocus();
  });

  it('focuses itself when its content has no control', () => {
    render(
      <Dialog label="Safe to restart" onClose={vi.fn()}>
        <p>No session is in the middle of a turn.</p>
      </Dialog>,
    );
    expect(screen.getByRole('dialog', { name: 'Safe to restart' })).toHaveFocus();
  });

  it('closes on Escape, also when the focus left it', () => {
    const onClose = vi.fn();
    render(
      <Dialog label="Restart" onClose={onClose}>
        <p>text</p>
      </Dialog>,
    );
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open on an Escape that an input method uses', () => {
    const onClose = vi.fn();
    render(
      <Dialog label="Open a repo" onClose={onClose}>
        <input aria-label="Repo" />
      </Dialog>,
    );
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes with its Close button', async () => {
    const onClose = vi.fn();
    render(
      <Dialog label="Restart" onClose={onClose}>
        <p>text</p>
      </Dialog>,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps Tab and Shift+Tab inside it', async () => {
    render(
      <>
        <button type="button">Behind</button>
        <Dialog label="Archive" onClose={vi.fn()}>
          <button type="button">Archive</button>
        </Dialog>
      </>,
    );
    const user = userEvent.setup();
    const archive = screen.getByRole('button', { name: 'Archive' });
    const close = screen.getByRole('button', { name: 'Close' });
    expect(archive).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab();
    expect(archive).toHaveFocus();
    await user.tab({ shift: true });
    expect(close).toHaveFocus();
  });

  it('gives the focus back when it closes', () => {
    render(<button type="button">Open</button>);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    const { unmount } = render(
      <Dialog label="Restart" onClose={vi.fn()}>
        <p>text</p>
      </Dialog>,
    );
    unmount();
    expect(opener).toHaveFocus();
  });

  it('ignores Escape, the Close button and a click outside while busy', async () => {
    const onClose = vi.fn();
    render(
      <Dialog label="Archive" onClose={onClose} busy>
        <p>text</p>
      </Dialog>,
    );
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!);
    expect(onClose).not.toHaveBeenCalled();
  });
});
