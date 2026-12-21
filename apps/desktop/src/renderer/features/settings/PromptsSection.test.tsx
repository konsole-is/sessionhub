import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from './SettingsView.tsx';

const saved = [
  { name: 'Ship it', text: 'Merge when clean.' },
  { name: 'Review loop', text: 'Run the review loop.' },
];

const setup = async (prompts: Config['prompts'] = saved) => {
  const bridge = installBridge({ 'config.get': () => ({ ...defaultConfig(), prompts }) });
  renderWithQueries(<SettingsView onClose={vi.fn()} initialSection="prompts" />);
  await screen.findByRole('textbox', { name: 'Name of prompt 1' });
  return { ...bridge, user: userEvent.setup() };
};

const lastSaved = (saveConfig: ReturnType<typeof installBridge>['saveConfig']) =>
  saveConfig.mock.calls.at(-1)![0].prompts;

describe('PromptsSection', () => {
  it('shows each prompt with its name and text, and the key that opens the bar', async () => {
    await setup();
    expect(screen.getByRole('textbox', { name: 'Name of prompt 2' })).toHaveValue('Review loop');
    expect(screen.getByRole('textbox', { name: 'Text of prompt 1' })).toHaveValue(
      'Merge when clean.',
    );
    expect(screen.getByText(/opens the prompt bar/)).toHaveTextContent('Alt P');
  });

  it('fits the name field to its narrow column instead of aligning it to the right', async () => {
    await setup();
    const name = screen.getByRole('textbox', { name: 'Name of prompt 1' });
    expect(name.closest('[data-setting]')!.className).toMatch(/wide/);
  });

  it('saves a changed name when the field loses the focus', async () => {
    const { saveConfig, user } = await setup();
    const name = screen.getByRole('textbox', { name: 'Name of prompt 1' });
    await user.clear(name);
    await user.type(name, 'Merge');
    await user.tab();
    await waitFor(() =>
      expect(lastSaved(saveConfig)).toEqual([{ ...saved[0], name: 'Merge' }, saved[1]]),
    );
  });

  it('keeps line breaks in a text', async () => {
    const { saveConfig, user } = await setup();
    const text = screen.getByRole('textbox', { name: 'Text of prompt 2' });
    await user.type(text, '{Enter}Then merge.');
    await user.tab();
    await waitFor(() =>
      expect(lastSaved(saveConfig)[1]!.text).toBe('Run the review loop.\nThen merge.'),
    );
  });

  it('keeps an edit that saves on blur when Add comes right after it', async () => {
    const { saveConfig, user } = await setup();
    await user.type(screen.getByRole('textbox', { name: 'Name of prompt 2' }), ' now');
    await user.click(screen.getByRole('button', { name: 'Add prompt' }));
    await waitFor(() =>
      expect(lastSaved(saveConfig)).toEqual([
        saved[0],
        { ...saved[1], name: 'Review loop now' },
        { name: '', text: '' },
      ]),
    );
  });

  it('locks Add, Move and Delete until a change to the list is saved', async () => {
    const { saveConfig, user } = await setup();
    let finish!: () => void;
    saveConfig.mockImplementationOnce(
      (config) => new Promise((resolve) => (finish = () => resolve({ saved: true, config }))),
    );
    await user.click(screen.getByRole('button', { name: 'Delete prompt 1' }));
    await user.click(screen.getByRole('button', { name: 'Delete prompt 2' }));
    await user.click(screen.getByRole('button', { name: 'Add prompt' }));
    expect(screen.getByRole('textbox', { name: 'Name of prompt 2' })).toHaveAttribute('readonly');
    await act(async () => finish());
    expect(saveConfig).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Add prompt' })).toHaveAttribute(
      'aria-disabled',
      'false',
    );
  });

  it('does not save a read-only field again when it loses the focus during a move', async () => {
    const { saveConfig, user } = await setup();
    let finish!: () => void;
    saveConfig.mockImplementationOnce(
      (config) => new Promise((resolve) => (finish = () => resolve({ saved: true, config }))),
    );
    await user.type(screen.getByRole('textbox', { name: 'Text of prompt 1' }), ' now');
    await user.click(screen.getByRole('button', { name: 'Move prompt 1 down' }));
    await user.click(screen.getByRole('textbox', { name: 'Text of prompt 1' }));
    await user.click(document.body);
    await act(async () => finish());
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(saveConfig).toHaveBeenCalledTimes(2);
    expect(lastSaved(saveConfig)).toEqual([
      saved[1],
      { ...saved[0], text: `${saved[0]!.text} now` },
    ]);
  });

  it('adds an empty prompt at the end', async () => {
    const { saveConfig, user } = await setup();
    await user.click(screen.getByRole('button', { name: 'Add prompt' }));
    expect(lastSaved(saveConfig)).toEqual([...saved, { name: '', text: '' }]);
  });

  it('moves a prompt up and down, and cannot move past the ends', async () => {
    const { saveConfig, user } = await setup();
    expect(screen.getByRole('button', { name: 'Move prompt 1 up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move prompt 2 down' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move prompt 2 up' }));
    expect(lastSaved(saveConfig)).toEqual([saved[1], saved[0]]);
  });

  it('deletes a prompt', async () => {
    const { saveConfig, user } = await setup();
    await user.click(screen.getByRole('button', { name: 'Delete prompt 1' }));
    expect(lastSaved(saveConfig)).toEqual([saved[1]]);
  });
});
