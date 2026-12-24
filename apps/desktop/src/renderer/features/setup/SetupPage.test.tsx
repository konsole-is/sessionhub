import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defaultConfig, type Config, type InstallStatus } from '@sessionhub/protocol';
import { expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import {
  claudeConnected,
  codexAbsent,
  codexConnected,
  integrationAnswers,
} from '../../stories/integrations.ts';
import type { AgentStatus } from './agents.ts';
import { SetupPage, type SetupScreen } from './SetupPage.tsx';

const missing = (status: InstallStatus): InstallStatus => ({ ...status, available: false });
const gemini = (state: Partial<AgentStatus> = {}) =>
  ({ ...claudeConnected, agent: 'gemini', configDir: '/gemini', ...state }) as InstallStatus;

/** Opens setup at `startAt`. `config` is the configuration on disk, which each save changes. */
function open(
  startAt: SetupScreen,
  handlers: Parameters<typeof installBridge>[0] = {},
  config: Partial<Config> = {},
) {
  let current: Config = { ...defaultConfig(), ...config };
  const fake = installBridge({
    'config.get': () => current,
    'setup.folders': () =>
      current.roots.map((path) => ({
        path,
        configured: true,
        exists: true,
        repositories: 2,
        added: 2,
      })),
    'setup.github': () => ({ state: 'ready', detail: 'octocat' }),
    ...handlers,
  });
  fake.saveConfig.mockImplementation(async (next) => {
    current = next;
    return { saved: true, config: next };
  });
  const bridge = window.sessionhub!;
  renderWithQueries(
    <SetupPage
      startAt={startAt}
      onClose={vi.fn()}
      onOpenLauncher={vi.fn()}
      onStartTour={vi.fn()}
    />,
  );
  return { ...fake, bridge, user: userEvent.setup() };
}
const button = (name: string) => screen.findByRole('button', { name });
const row = (name: string) => screen.findByRole('group', { name });

it('makes the only agent that it finds the default agent, with one save', async () => {
  const { saveConfig } = open(
    'agents',
    integrationAnswers([missing(claudeConnected), codexConnected]),
  );
  expect(await screen.findByText(/New sessions start Codex/)).toBeVisible();
  expect(saveConfig).toHaveBeenCalledOnce();
  expect(saveConfig.mock.calls[0]![0].defaultAgent).toBe('codex');
  expect(screen.getByText(/only with Claude Code as the default agent/)).toBeVisible();
});

it('keeps a default agent that it does not know', async () => {
  const { saveConfig } = open(
    'agents',
    integrationAnswers([missing(claudeConnected), codexConnected]),
    { defaultAgent: 'my-agent' },
  );
  expect(within(await row('Codex')).getByText('Connected')).toBeVisible();
  expect(saveConfig).not.toHaveBeenCalled();
});

it('asks for a default agent when the default one is missing and two others are found', async () => {
  const { saveConfig, user } = open(
    'agents',
    integrationAnswers([missing(claudeConnected), codexConnected, gemini()]),
  );
  expect(await screen.findByText(/Claude Code is the default agent, but/)).toBeVisible();
  expect(saveConfig).not.toHaveBeenCalled();
  await user.click(screen.getByRole('radio', { name: 'Gemini' }));
  expect(saveConfig.mock.calls[0]![0].defaultAgent).toBe('gemini');
  await waitFor(() => expect(screen.queryByText(/is the default agent, but/)).toBeNull());
});

it('says how to approve the hooks after it connected Codex', async () => {
  const { user } = open('agents', integrationAnswers([claudeConnected, codexAbsent]));
  await user.click(await button('Connect Codex'));
  expect(await screen.findByText('/hooks', {}, { timeout: 3000 })).toBeVisible();
  expect(within(await row('Codex')).getByText('Connected')).toBeVisible();
});

it('shows Gemini only when the daemon lists it, and how to sign in to Google', async () => {
  const signedOut = gemini({ auth: 'signed-out', loginCommand: '/opt/agy' });
  open('agents', integrationAnswers([claudeConnected, codexConnected, signedOut]));
  const shown = within(await row('Gemini'));
  expect(shown.getByText('Not signed in')).toBeVisible();
  expect(shown.getByText('/opt/agy login')).toBeVisible();
});

it('shows no Gemini from a daemon that does not list it', async () => {
  open('agents', integrationAnswers([claudeConnected, codexConnected]));
  await row('Codex');
  expect(screen.queryByText('Gemini')).toBeNull();
});

it('finds an agent that the user installed, after the daemon restarted', async () => {
  let installed = false;
  const { bridge, user } = open('agents', {
    'install.status': () => [installed ? claudeConnected : missing(claudeConnected)],
  });
  const states = new Set<Parameters<typeof bridge.onConnection>[0]>();
  bridge.onConnection = (listener) => {
    listener('connected');
    states.add(listener);
    return () => void states.delete(listener);
  };
  bridge.lookAgain = async () => true;
  await user.click(await button('Look again'));
  expect(await button('Looking…')).toBeDisabled();
  installed = true;
  for (const state of ['connecting', 'connected'] as const)
    for (const listener of states) listener(state);
  expect(within(await row('Claude Code')).getByText('Not found')).toBeVisible();
  expect(await screen.findByText('Connected')).toBeVisible();
});

it('says why Look again cannot look while a session runs', async () => {
  const { bridge, user } = open('agents', integrationAnswers([missing(claudeConnected)]));
  bridge.lookAgain = async () => false;
  await user.click(await button('Look again'));
  expect(await screen.findByText(/Close it, then look again/)).toBeVisible();
});

it('saves a picked folder and shows its count', async () => {
  const { bridge, saveConfig, user } = open('folders', {}, { roots: ['~/Documents'] });
  bridge.pickFolder = async () => '/work';
  expect(await screen.findByText('2 repositories in total')).toBeVisible();
  await user.click(await button('Choose a folder'));
  expect(await screen.findByText('4 repositories in total')).toBeVisible();
  expect(within(await row('/work')).getByText('2 repositories')).toBeVisible();
  expect(saveConfig.mock.calls.at(-1)![0].roots).toEqual(['~/Documents', '/work']);
});

it('counts a folder that the user picked while the first count ran', async () => {
  let finishFirst = () => {};
  let calls = 0;
  const { bridge, user } = open(
    'folders',
    {
      'setup.folders': async () => {
        const { roots } = (await window.sessionhub!.request('config.get', {}))!;
        if (++calls === 1) await new Promise<void>((resolve) => void (finishFirst = resolve));
        return roots.map((path) => ({
          path,
          configured: true,
          exists: true,
          repositories: 2,
          added: 2,
        }));
      },
    },
    { roots: ['~/Documents'] },
  );
  bridge.pickFolder = async () => '/work';
  await waitFor(() => expect(calls).toBe(1));
  await user.click(await button('Choose a folder'));
  await row('/work');
  finishFirst();
  expect(await screen.findByText('4 repositories in total')).toBeVisible();
});

it('counts a repository of two folders once in the total', async () => {
  open(
    'folders',
    {
      'setup.folders': () => [
        { path: '~/code', configured: true, exists: true, repositories: 2, added: 2 },
        { path: '~/code/api', configured: true, exists: true, repositories: 1, added: 0 },
      ],
    },
    { roots: ['~/code', '~/code/api'] },
  );
  expect(await screen.findByText('2 repositories in total')).toBeVisible();
  expect(within(await row('~/code/api')).getByText('1 repository')).toBeVisible();
});

it('says so when no folder holds a repository', async () => {
  open('folders', {
    'setup.folders': () => [
      { path: '~/Documents', configured: true, exists: true, repositories: 0, added: 0 },
      { path: '~/code', configured: false, exists: true, repositories: 3, added: 3 },
    ],
  });
  expect(await screen.findByText(/found no repository yet/)).toBeVisible();
  expect(await button('Add ~/code')).toBeVisible();
});

it('leaves auto-fix off until the user turns it on', async () => {
  const { saveConfig, user } = open('recommended');
  const autoFix = await screen.findByRole('switch', { name: /review feedback/ });
  expect(autoFix).not.toBeChecked();
  expect(saveConfig).not.toHaveBeenCalled();
  await user.click(autoFix);
  expect(saveConfig.mock.calls[0]![0].reviews.autoFix).toBe(true);
});

it('gives the command to sign in to GitHub, and reads the state again', async () => {
  let state: 'signed_out' | 'ready' = 'signed_out';
  const { user } = open('recommended', { 'setup.github': () => ({ state, detail: 'octocat' }) });
  expect(await screen.findByText('gh auth login')).toBeVisible();
  state = 'ready';
  await user.click(await button('Look again'));
  expect(await screen.findByText(/Signed in as octocat/)).toBeVisible();
});

it('shows the folders without counts and no GitHub part with an older daemon', async () => {
  const older = async () => ({ app: '0.0.0', daemon: '0.0.0', features: [] });
  const { bridge, request, user } = open('folders', {}, { roots: ['~/Documents'] });
  bridge.daemonInfo = older;
  expect(await row('~/Documents')).toBeVisible();
  await user.click(await button('Continue'));
  await screen.findByRole('switch', { name: /review feedback/ });
  await waitFor(() => expect(screen.queryByText('GitHub CLI (gh)')).toBeNull());
  expect(request.mock.calls.map(([method]) => method)).not.toContain('setup.github');
});
