import type { ComponentProps } from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Composer } from './Composer.tsx';

function setup(onSend = vi.fn(), props: Partial<ComponentProps<typeof Composer>> = {}) {
  render(<Composer placeholder="Reply to the session" onSend={onSend} {...props} />);
  return {
    onSend,
    field: screen.getByRole('textbox', { name: 'Reply to the session' }),
    user: userEvent.setup(),
  };
}

describe('Composer', () => {
  it('sends the text on Enter and clears the field', async () => {
    const { onSend, field, user } = setup();
    await user.type(field, 'Return the error{Enter}');
    expect(onSend).toHaveBeenCalledWith('Return the error');
    expect(field).toHaveValue('');
  });

  it('adds a new line on Shift+Enter instead of sending', async () => {
    const { onSend, field, user } = setup();
    await user.type(field, 'one{Shift>}{Enter}{/Shift}two');
    expect(onSend).not.toHaveBeenCalled();
    expect(field).toHaveValue('one\ntwo');
  });

  it('does not send an empty message', async () => {
    const { onSend, field, user } = setup();
    await user.type(field, '   {Enter}');
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('sends an empty message when the thread allows it', async () => {
    const { onSend, field, user } = setup(vi.fn(), { allowEmpty: true });
    await user.type(field, '{Enter}');
    expect(onSend).toHaveBeenCalledWith('');
  });

  it('keeps the text and shows the reason when sending fails', async () => {
    const { field, user } = setup(
      vi.fn().mockRejectedValue(new Error('the session has no running terminal')),
    );
    await user.type(field, 'Why?{Enter}');
    expect(await screen.findByText('the session has no running terminal')).toBeInTheDocument();
    expect(field).toHaveValue('Why?');
  });

  it('keeps text typed while the message sends', async () => {
    let sent = () => {};
    const { field, user } = setup(
      vi.fn(
        () =>
          new Promise<void>((resolve) => {
            sent = resolve;
          }),
      ),
    );
    await user.type(field, 'Why?{Enter}');
    await user.type(field, ' And how?');
    await act(async () => sent());
    expect(field).toHaveValue('Why? And how?');
  });

  it('shows no reason of its own for a failure without a message', async () => {
    const { field, user } = setup(vi.fn().mockRejectedValue(new Error()));
    await user.type(field, 'Why?{Enter}');
    expect(await screen.findByText('Enter to send, Shift + Enter for newline')).toBeInTheDocument();
    expect(field).toHaveValue('Why?');
  });

  it('sends the text the other way with its second button, as it does with Send', async () => {
    const other = vi.fn().mockRejectedValueOnce(new Error('GitHub is not reachable.'));
    const { onSend, field, user } = setup(vi.fn(), {
      otherSend: { label: 'Reply and settle', onSend: other },
    });
    const button = screen.getByRole('button', { name: 'Reply and settle' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
    expect(other).not.toHaveBeenCalled();
    await user.type(field, ' Fine. ');
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub is not reachable.');
    expect(field).toHaveValue(' Fine. ');
    await user.click(button);
    expect(other).toHaveBeenLastCalledWith('Fine.');
    expect(field).toHaveValue('');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('tells the owner how to send and how to add a line', () => {
    setup();
    expect(screen.getByText('Enter to send, Shift + Enter for newline')).toBeInTheDocument();
  });

  it('keeps the focus on Send while the message sends', async () => {
    const { field, user } = setup(vi.fn(() => new Promise(() => {})));
    await user.type(field, 'Return the error');
    const send = screen.getByRole('button', { name: 'Send' });
    await user.click(send);
    expect(send).toHaveAttribute('aria-disabled', 'true');
    expect(send).not.toBeDisabled();
    expect(send).toHaveFocus();
  });

  it('closes the field from the Close button, also with text in it', async () => {
    const onCancel = vi.fn();
    const { field, user } = setup(vi.fn(), { onCancel });
    await user.type(field, 'Half a thought');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('shows no Close button when the field cannot close', () => {
    setup();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  });
});
