import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { defaultConfig, type ParamsOf } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from './SettingsView.tsx';

const setup = (current = defaultConfig()) => {
  const models = vi.fn(({ agent }: ParamsOf<'agents.models'>) =>
    agent === 'claude'
      ? [{ value: 'sonnet', label: 'Sonnet' }]
      : agent === 'gemini'
        ? [{ value: 'gemini-pro', label: 'Gemini Pro' }]
        : [{ value: 'codex-test', label: 'Codex test' }],
  );
  const { saveConfig } = installBridge({ 'config.get': () => current, 'agents.models': models });
  const user = userEvent.setup();
  renderWithQueries(<SettingsView initialSection="agents" onClose={() => {}} />);
  const expand = async (name: string) => {
    await user.click(await screen.findByRole('button', { name }));
    return within(screen.getByRole('group', { name }));
  };
  return { user, models, expand, saveConfig, saved: () => saveConfig.mock.calls.at(-1)![0].agents };
};

it('loads each list on demand and saves or clears just that agent’s default', async () => {
  const { user, models, expand, saved } = setup();
  await user.type(await screen.findByRole('searchbox'), 'default model');
  expect(models).not.toHaveBeenCalled();
  const claude = await expand('claude');
  const sonnet = await claude.findByRole('option', { name: 'Sonnet' });
  expect(models).toHaveBeenCalledTimes(1);
  const select = claude.getByRole('combobox', { name: 'Default model' });
  await user.selectOptions(select, sonnet);
  expect(saved().claude).toMatchObject({ defaultModel: 'sonnet', model: '--model {model}' });
  const codex = await expand('codex');
  const choice = await codex.findByRole('option', { name: 'Codex test' });
  await user.selectOptions(codex.getByRole('combobox', { name: 'Default model' }), choice);
  expect(saved().codex?.defaultModel).toBe('codex-test');
  expect(saved().claude?.defaultModel).toBe('sonnet');
  await user.selectOptions(select, 'Use agent default');
  expect(saved().claude).not.toHaveProperty('defaultModel');
  expect(saved().codex?.defaultModel).toBe('codex-test');
});

it.each(['codex', 'gemini'])(
  'keeps an unlisted %s ID through failure and retry and allows a custom model',
  async (agent) => {
    const config = defaultConfig();
    config.agents[agent]!.defaultModel = 'previous';
    const { user, expand, models, saveConfig, saved } = setup(config);
    models.mockImplementationOnce(() => {
      throw new Error('CLI missing');
    });
    const group = await expand(agent);
    const retry = await group.findByRole('button', { name: 'Retry' });
    const select = group.getByRole('combobox', { name: 'Default model' });
    expect(select).toHaveDisplayValue('previous');
    await user.click(retry);
    await group.findByRole('option', { name: agent === 'codex' ? 'Codex test' : 'Gemini Pro' });
    expect(select).toHaveDisplayValue('previous');
    await user.selectOptions(select, 'Custom model…');
    expect(saveConfig).not.toHaveBeenCalled();
    const input = group.getByRole('textbox', { name: 'Custom model' });
    await user.clear(input);
    await user.type(input, 'custom/id{Enter}');
    expect(saved()[agent]?.defaultModel).toBe('custom/id');
    expect(select).toHaveDisplayValue('custom/id');
  },
);

it('refreshes the choices when the agent command changes profiles', async () => {
  const { user, expand, models } = setup();
  const claude = await expand('claude');
  await claude.findByRole('option', { name: 'Sonnet' });
  models.mockReturnValueOnce([{ value: 'work', label: 'Work' }]);
  const command = claude.getByRole('textbox', { name: 'Start command' });
  await user.clear(command);
  await user.type(command, 'CLAUDE_CONFIG_DIR=~/work claude{Enter}');
  expect(await claude.findByRole('option', { name: 'Work' })).toBeInTheDocument();
});

it.each(['an older daemon', 'a previous list'])(
  'offers manual entry when a refresh fails after %s',
  async (previous) => {
    const { user, expand, models } = setup();
    if (previous === 'an older daemon')
      vi.spyOn(window.sessionhub!, 'daemonInfo').mockResolvedValueOnce({
        app: '1',
        daemon: '0',
        features: [],
      });
    const first = await expand('claude');
    if (previous === 'an older daemon') await first.findByText(/Restart the daemon/);
    else await first.findByRole('option', { name: 'Sonnet' });
    await user.click(screen.getByRole('button', { name: 'claude' }));
    models.mockImplementationOnce(() => {
      throw new Error('CLI missing');
    });
    const next = await expand('claude');
    await next.findByRole('button', { name: 'Retry' });
    expect(next.queryByRole('option', { name: 'Sonnet' })).toBeNull();
    expect(next.getByRole('option', { name: 'Custom model…' })).toBeInTheDocument();
  },
);
