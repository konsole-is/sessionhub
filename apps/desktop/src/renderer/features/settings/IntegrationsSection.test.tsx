import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { InstallStatus } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { IntegrationsSection } from './IntegrationsSection.tsx';

const works = { available: true, managed: true, hooks: true, mcp: true, skills: true };
const claude: InstallStatus = { ...works, configDir: '/claude' };
const codex: InstallStatus = { ...works, agent: 'codex', configDir: '/codex' };
const none = { managed: false, hooks: false, mcp: false, skills: false };

const row = (name: string) => screen.findByRole('group', { name });
const buttons = (element: HTMLElement) =>
  within(element)
    .queryAllByRole('button')
    .map((button) => button.textContent);

it('offers only the changes that the state of each integration allows', async () => {
  installBridge({
    'install.status': () => [
      claude,
      { ...codex, ...none },
      { ...codex, mcp: false, configDir: '/work' },
    ],
  });
  renderWithQueries(<IntegrationsSection />);
  expect(buttons(await row('Claude Code in /claude'))).toEqual(['Remove']);
  expect(buttons(await row('Codex in /codex'))).toEqual(['Connect']);
  const partial = await row('Codex in /work');
  expect(buttons(partial)).toEqual(['Repair', 'Remove']);
  expect(partial).toHaveTextContent('Missing or out of date: MCP server.');
});

it('removes only the chosen integration, and says so', async () => {
  const user = userEvent.setup();
  let current = codex;
  const { request } = installBridge({
    'install.status': () => [claude, current],
    'install.remove': () => (current = { ...codex, ...none }),
  });
  renderWithQueries(<IntegrationsSection />);
  const element = await row('Codex in /codex');
  await user.click(within(element).getByRole('button', { name: 'Remove Codex' }));
  expect(await within(element).findByRole('status')).toHaveTextContent('Removed.');
  expect(request).toHaveBeenCalledWith('install.remove', { agent: 'codex', configDir: '/codex' });
  expect(element).toHaveTextContent('Not connected');
  expect(await row('Claude Code in /claude')).toHaveTextContent('Connected');
});

it.each([
  ['the removal', undefined, 'status', 'Removed.'],
  ['what the removal left behind', 'hooks.json was edited.', 'alert', 'hooks.json was edited.'],
])(
  'keeps %s on screen for a folder that the daemon no longer lists',
  async (_, problem, role, text) => {
    const user = userEvent.setup();
    const custom: InstallStatus = { ...codex, configDir: '/work' };
    let listed = [claude, custom];
    installBridge({
      'install.status': () => listed,
      'install.remove': () => {
        listed = [claude];
        return { ...custom, ...none, ...(problem ? { problem } : {}) };
      },
    });
    renderWithQueries(<IntegrationsSection />);
    const remove = within(await row('Codex in /work')).getByRole('button', {
      name: 'Remove Codex',
    });
    await user.click(remove);
    expect(await screen.findByRole(role)).toHaveTextContent(text);
    expect(buttons(await row('Codex in /work'))).toEqual(['Connect']);
  },
);

it.each([
  ['Connect', none],
  ['Repair', { ...works, skills: false }],
] as const)('offers %s for Gemini separately from sign-in', async (verb, state) => {
  const user = userEvent.setup();
  const target = { agent: 'gemini', configDir: '/gemini/config' } as const;
  const connected: InstallStatus = { ...target, ...works, auth: 'signed-out' };
  let current: InstallStatus = { ...connected, ...state };
  const { request } = installBridge({
    'install.status': ({ agent }) => (agent === 'gemini' ? [current] : [codex]),
    'install.run': () => (current = connected),
    'install.remove': () => (current = { ...connected, ...none }),
  });
  renderWithQueries(<IntegrationsSection />);
  const element = await row('Gemini in /gemini/config');
  expect(element).toHaveTextContent('agy login');
  await user.click(within(element).getByRole('button', { name: verb + ' Gemini' }));
  expect(await within(element).findByText('Connected')).toBeVisible();
  expect(request).toHaveBeenCalledWith('install.run', target);
  await user.click(within(element).getByRole('button', { name: 'Remove Gemini' }));
  expect(await within(element).findByText('Not connected')).toBeVisible();
  expect(request).toHaveBeenCalledWith('install.remove', target);
});
