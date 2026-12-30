import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import type { SpeechModelInfo } from '../../../shared/bridge.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { fakeSpeech } from '../../test/speech.ts';
import { SettingsView } from './SettingsView.tsx';
import { findTab, tabButton } from './settingsTestSetup.tsx';

const setup = async (models: SpeechModelInfo[] = []) => {
  const bridge = installBridge({ 'config.get': () => defaultConfig() });
  const speech = fakeSpeech(models);
  window.sessionhub!.speech = speech.speech;
  renderWithQueries(<SettingsView onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(await findTab('Speech'));
  return { ...bridge, speech, user };
};

describe('SpeechSection', () => {
  it.each([
    [/Parakeet TDT 0.6B/, 'parakeet-tdt-0.6b'],
    [/Parakeet Ultra/, 'parakeet-ultra'],
  ])('saves the model %s that the owner picks', async (name, model) => {
    const { user, saveConfig } = await setup();
    const choice = screen.getByRole('radiogroup', { name: 'Speech model' });
    expect(within(choice).getByRole('radio', { name: /Moonshine base/ })).toBeChecked();
    await user.click(within(choice).getByRole('radio', { name }));
    expect(saveConfig.mock.calls.at(-1)![0].speech).toEqual({ model });
  });

  it('lists each downloaded model with its size in MB', async () => {
    await setup([{ id: 'moonshine-base', bytes: 287_573_614 }]);
    const list = await screen.findByRole('list', { name: 'Downloaded models' });
    expect(within(list).getByText('Moonshine base')).toBeInTheDocument();
    expect(within(list).getByText('288 MB')).toBeInTheDocument();
  });

  it('says when no model is downloaded', async () => {
    await setup();
    expect(await screen.findByText(/No model is downloaded/)).toBeInTheDocument();
  });

  it('deletes a model and lists the models again', async () => {
    const { user, speech } = await setup([
      { id: 'moonshine-base', bytes: 287_573_614 },
      { id: 'parakeet-tdt-0.6b', bytes: 661_312_526 },
    ]);
    await user.click(await screen.findByRole('button', { name: 'Delete Parakeet TDT 0.6B' }));
    expect(speech.speech.deleteModel).toHaveBeenCalledWith('parakeet-tdt-0.6b');
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Delete Parakeet TDT 0.6B' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Delete Moonshine base' })).toBeInTheDocument();
  });

  it('shows why a delete failed', async () => {
    const { user, speech } = await setup([{ id: 'moonshine-base', bytes: 1_000_000 }]);
    speech.speech.deleteModel.mockRejectedValueOnce(new Error('The folder is in use.'));
    await user.click(await screen.findByRole('button', { name: 'Delete Moonshine base' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The folder is in use.');
  });

  it('shows why the models could not be listed', async () => {
    const { speech } = await setup();
    speech.speech.listModels.mockRejectedValue(new Error('Speech to text is not available yet.'));
    await userEvent.setup().click(tabButton('General'));
    await userEvent.setup().click(tabButton('Speech'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Speech to text is not available yet.',
    );
  });
});
