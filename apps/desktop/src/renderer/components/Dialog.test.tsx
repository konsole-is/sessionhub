import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Dialog, DialogActions } from './Dialog.tsx';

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

  it('keeps Shift+Tab inside it from the chosen radio button, which Tab reaches first', async () => {
    render(
      <>
        <button type="button">Behind</button>
        <Dialog label="Archive" onClose={vi.fn()}>
          <input type="radio" name="running" aria-label="Keep" defaultChecked />
          <input type="radio" name="running" aria-label="Stop" />
        </Dialog>
      </>,
    );
    const user = userEvent.setup();
    const stop = screen.getByRole('radio', { name: 'Stop' });
    await user.click(stop);
    expect(stop).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    expect(stop).toHaveFocus();
  });

  it('keeps Shift+Tab inside it when a disabled group holds its first controls', async () => {
    render(
      <Dialog label="Archive" onClose={vi.fn()}>
        <fieldset disabled>
          <input type="radio" name="running" aria-label="Keep" defaultChecked />
        </fieldset>
        <button type="button">Cancel</button>
      </Dialog>,
    );
    const user = userEvent.setup();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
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

describe('DialogActions', () => {
  it('wraps in either direction, skipping unavailable choices and the Close button', async () => {
    const user = userEvent.setup();
    const start = vi.fn();
    render(
      <Dialog label="Setup" onClose={vi.fn()}>
        <DialogActions>
          <button>Cancel</button>
          <button disabled>Repair</button>
          <button aria-disabled="true">Connect</button>
          <button onClick={start}>Start</button>
        </DialogActions>
      </Dialog>,
    );
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const launch = screen.getByRole('button', { name: 'Start' });
    await user.keyboard('{ArrowLeft}');
    expect(launch).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(cancel).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(launch).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(cancel).toHaveFocus();
    expect(start).not.toHaveBeenCalled();
    await user.keyboard('{ArrowRight}{Enter}');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('leaves the arrow keys to the text field while editing', async () => {
    render(
      <Dialog label="Project" onClose={vi.fn()}>
        <input aria-label="Name" defaultValue="ab" />
        <DialogActions>
          <button>Cancel</button>
          <button>Create</button>
        </DialogActions>
      </Dialog>,
    );
    await userEvent.setup().keyboard('{End}{ArrowLeft}c');
    expect(screen.getByRole('textbox')).toHaveValue('acb');
  });
});
