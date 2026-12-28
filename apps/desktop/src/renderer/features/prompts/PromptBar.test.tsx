import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { PromptBar } from './PromptBar.tsx';

const prompts = [
  { name: 'Ship it', text: 'Review locally, open the PR,\nthen merge.' },
  { name: 'Half typed', text: '' },
  { name: 'Review loop', text: 'Run the review loop.' },
];

const setup = (sent: boolean | Error = true, list = prompts) => {
  const sendPrompt = vi.fn(async () => {
    if (sent instanceof Error) throw sent;
    return sent;
  });
  installBridge({ 'config.get': () => defaultConfig(), 'sessions.sendPrompt': sendPrompt });
  const onClose = vi.fn();
  const onOpenSettings = vi.fn();
  renderWithQueries(
    <PromptBar sessionId="s1" prompts={list} onClose={onClose} onOpenSettings={onOpenSettings} />,
  );
  return { sendPrompt, onClose, onOpenSettings, user: userEvent.setup() };
};

describe('PromptBar', () => {
  it('takes the focus and shows the prompts that have a name and a text', () => {
    setup();
    expect(screen.getByRole('group', { name: 'Saved prompts' })).toHaveFocus();
    expect(screen.getByRole('button', { name: '1Ship it' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '2Review loop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Half typed/ })).toBeNull();
    expect(screen.getByText(/then merge\./)).toBeInTheDocument();
  });

  it('sends the picked prompt with Enter, and closes with the focus back in the terminal', async () => {
    const { sendPrompt, onClose, user } = setup();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByText('Run the review loop.')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(sendPrompt).toHaveBeenCalledWith({
      sessionId: 's1',
      text: 'Run the review loop.',
      submit: true,
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  });

  it('only types the prompt into the input box with Shift+Enter', async () => {
    const { sendPrompt, user } = setup();
    await user.keyboard('2{Shift>}{Enter}{/Shift}');
    expect(sendPrompt).toHaveBeenCalledWith({
      sessionId: 's1',
      text: 'Run the review loop.',
      submit: false,
    });
  });

  it('sends with a click', async () => {
    const { sendPrompt, user } = setup();
    await user.click(screen.getByRole('button', { name: '1Ship it' }));
    expect(sendPrompt).toHaveBeenCalledWith(expect.objectContaining({ submit: true }));
  });

  it('only types the prompt into the input box with a Shift+click', async () => {
    const { sendPrompt, user } = setup();
    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('button', { name: '2Review loop' }));
    expect(sendPrompt).toHaveBeenCalledWith({
      sessionId: 's1',
      text: 'Run the review loop.',
      submit: false,
    });
  });

  it('sends once when Enter comes twice', async () => {
    const { sendPrompt, user } = setup();
    await user.keyboard('{Enter}{Enter}');
    expect(sendPrompt).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['{Enter}', 'send'],
    ['{Shift>}{Enter}{/Shift}', 'insert'],
  ])('keeps the bar open and explains a refused %s action', async (keys, action) => {
    const { onClose, user } = setup(false);
    await user.keyboard(keys);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`Could not ${action} the prompt`);
    expect(alert).toHaveTextContent(/permission request/);
    if (action === 'send') expect(alert).toHaveTextContent(/draft before trying again/);
    expect(alert).not.toHaveTextContent('The agent does not run.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows the message of a request that fails', async () => {
    const { user } = setup(new Error('The daemon is not connected.'));
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('The daemon is not connected.');
  });

  it('ignores the answer of a send that comes after the bar closed', async () => {
    let answer!: (sent: boolean) => void;
    const sendPrompt = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    installBridge({ 'sessions.sendPrompt': sendPrompt });
    const onClose = vi.fn();
    const { unmount } = renderWithQueries(
      <PromptBar sessionId="s1" prompts={prompts} onClose={onClose} onOpenSettings={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => answer(true));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('still closes after StrictMode runs its mount effect twice', async () => {
    installBridge({ 'sessions.sendPrompt': () => true });
    const onClose = vi.fn();
    // StrictMode runs the mount effect twice only at the root of the tree, as main.tsx has it.
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PromptBar sessionId="s1" prompts={prompts} onClose={onClose} onOpenSettings={vi.fn()} />
      </QueryClientProvider>,
      { reactStrictMode: true },
    );
    await userEvent.setup().keyboard('{Enter}');
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  });

  it('sends the picked prompt with Enter after a failed click on another prompt', async () => {
    const { sendPrompt, user } = setup(false);
    await user.click(screen.getByRole('button', { name: '1Ship it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not send/);
    await user.keyboard('{ArrowRight}{Enter}');
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(2));
    expect(sendPrompt).toHaveBeenLastCalledWith({
      sessionId: 's1',
      text: 'Run the review loop.',
      submit: true,
    });
  });

  describe('a prompt longer than the preview box', () => {
    // jsdom has no layout, so the text of "Ship it" is made taller than its box here.
    afterEach(() => vi.restoreAllMocks());
    const cutShipIt = () =>
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.textContent?.includes('then merge.') ? 200 : 0;
      });

    it('opens and closes with Show full prompt, and the bar stays open', async () => {
      cutShipIt();
      const { onClose, sendPrompt, user } = setup();
      await user.click(screen.getByRole('button', { name: 'Show full prompt' }));
      expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      expect(screen.getByText(/then merge\./)).toHaveAttribute('data-full', 'true');
      await user.click(screen.getByRole('button', { name: 'Show less' }));
      expect(screen.getByRole('button', { name: 'Show full prompt' })).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
      expect(sendPrompt).not.toHaveBeenCalled();
    });

    it('reaches the button with Tab, and Enter on it opens the prompt without sending it', async () => {
      cutShipIt();
      const { onClose, sendPrompt, user } = setup();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Show full prompt' })).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      expect(sendPrompt).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('keeps the focus on the button when Enter closes the full prompt', async () => {
      cutShipIt();
      const { sendPrompt, user } = setup();
      await user.tab();
      await user.keyboard('{Enter}{Enter}');
      expect(screen.getByRole('button', { name: 'Show full prompt' })).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
      expect(sendPrompt).not.toHaveBeenCalled();
    });

    it('gives the focus back to the bar when a new pick hides the focused button', async () => {
      cutShipIt();
      const { sendPrompt, onClose, user } = setup();
      await user.tab();
      await user.keyboard('{ArrowRight}');
      expect(screen.queryByRole('button', { name: /Show (full prompt|less)/ })).toBeNull();
      expect(screen.getByRole('group', { name: 'Saved prompts' })).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(sendPrompt).toHaveBeenCalledWith({
        sessionId: 's1',
        text: 'Run the review loop.',
        submit: true,
      });
      await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    });

    it('hides the button for a prompt that fits, and closes the full view on a new pick', async () => {
      cutShipIt();
      const { user } = setup();
      await user.click(screen.getByRole('button', { name: 'Show full prompt' }));
      await user.keyboard('{ArrowRight}');
      expect(screen.getByText('Run the review loop.')).not.toHaveAttribute('data-full');
      expect(screen.queryByRole('button', { name: /Show (full prompt|less)/ })).toBeNull();
    });
  });

  it('closes with Escape and sends nothing', async () => {
    const { sendPrompt, onClose, user } = setup();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledWith(true);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('closes without taking the focus back when the focus leaves it', async () => {
    const { onClose } = setup();
    screen.getByRole('group', { name: 'Saved prompts' }).blur();
    expect(onClose).toHaveBeenCalledWith(false);
  });

  it('links to Settings when no prompt is saved', async () => {
    const { onOpenSettings, user } = setup(true, [{ name: '', text: 'no name' }]);
    expect(screen.getByText(/No saved prompts yet/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add them in Settings' }));
    expect(onOpenSettings).toHaveBeenCalled();
  });
});
