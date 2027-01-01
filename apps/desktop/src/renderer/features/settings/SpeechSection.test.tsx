import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, FEATURES } from '@sessionhub/protocol';
import type { DaemonInfo, SpeechModelInfo } from '../../../shared/bridge.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { fakeSpeech } from '../../test/speech.ts';
import { SettingsView } from './SettingsView.tsx';
import { findTab, tabButton } from './settingsTestSetup.tsx';

const daemonWith = (features: string[]): DaemonInfo => ({
  app: '0.0.0',
  daemon: '0.0.0',
  features,
});

const setup = async (
  models: SpeechModelInfo[] = [],
  daemonInfo: () => Promise<DaemonInfo> = async () => daemonWith([...FEATURES]),
  platform = 'linux',
) => {
  const bridge = installBridge({ 'config.get': () => defaultConfig() });
  window.sessionhub!.daemonInfo = daemonInfo;
  window.sessionhub!.platform = platform;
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
    await user.click(await within(choice).findByRole('radio', { name }));
    expect(saveConfig.mock.calls.at(-1)![0].speech).toMatchObject({ model });
  });

  it('asks for a restart instead of offering Parakeet Ultra when the daemon does not know it', async () => {
    await setup([], async () => daemonWith([]));
    const choice = screen.getByRole('radiogroup', { name: 'Speech model' });
    expect(await screen.findByText(/Restart the daemon to get Parakeet Ultra/)).toBeInTheDocument();
    expect(within(choice).queryByRole('radio', { name: /Parakeet Ultra/ })).not.toBeInTheDocument();
    expect(within(choice).getAllByRole('radio')).toHaveLength(2);
  });

  it('shows no restart hint when the daemon knows Parakeet Ultra', async () => {
    await setup();
    expect(await screen.findByRole('radio', { name: /Parakeet Ultra/ })).toBeInTheDocument();
    expect(screen.queryByText(/Restart the daemon/)).not.toBeInTheDocument();
  });

  it.each([
    ['has not answered yet', () => new Promise<never>(() => {})],
    ['cannot be asked', () => Promise.reject(new Error('no answer'))],
    [
      'was never connected',
      () => Promise.resolve({ app: '0.0.0', daemon: null, features: [] as string[] }),
    ],
  ])('neither offers Parakeet Ultra nor asks for a restart when the daemon %s', async (_, info) => {
    const daemonInfo = vi.fn(info);
    await setup([], daemonInfo);
    await waitFor(() => expect(daemonInfo).toHaveBeenCalled());
    await screen.findByText(/No model is downloaded/);
    expect(screen.getAllByRole('radio', { name: /Moonshine|Parakeet/ })).toHaveLength(2);
    expect(screen.queryByText(/Restart the daemon/)).not.toBeInTheDocument();
  });

  it('offers Parakeet Ultra when a slow daemon answers that it knows it', async () => {
    const answer = Promise.withResolvers<DaemonInfo>();
    await setup([], () => answer.promise);
    expect(screen.queryByText(/Restart the daemon/)).not.toBeInTheDocument();
    answer.resolve(daemonWith([...FEATURES]));
    expect(await screen.findByRole('radio', { name: /Parakeet Ultra/ })).toBeInTheDocument();
  });

  it('mutes other apps by default and saves when the owner turns it off', async () => {
    const { user, saveConfig } = await setup();
    const mute = await screen.findByRole('switch', { name: 'Mute other apps while you speak' });
    expect(mute).toBeChecked();
    await user.click(mute);
    expect(saveConfig.mock.calls.at(-1)![0].speech.muteOthers).toBe(false);
  });

  it.each([
    ['the daemon does not know the setting', 'linux', FEATURES.filter((f) => f !== 'mute-others')],
    ['the system is not Linux', 'darwin', [...FEATURES]],
  ])('offers no mute of other apps when %s', async (_, platform, features) => {
    await setup([], async () => daemonWith(features), platform);
    await screen.findByRole('radio', { name: /Parakeet Ultra/ });
    expect(screen.queryByRole('switch', { name: /Mute other apps/ })).not.toBeInTheDocument();
  });

  it('shows up in a search for Parakeet Ultra', async () => {
    const { user } = await setup();
    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'parakeet ultra');
    expect(screen.getByRole('region', { name: 'Speech model' })).toBeVisible();
    expect(tabButton('Speech')).toHaveAccessibleDescription('1 match');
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
