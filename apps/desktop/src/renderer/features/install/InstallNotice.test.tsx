import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import type { InstallStatus } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { IntegrationsSection } from '../settings/IntegrationsSection.tsx';
import { InstallNotice } from './InstallNotice.tsx';

const works = { available: true, managed: true, hooks: true, mcp: true, skills: true };
const claude: InstallStatus = { ...works, configDir: '/claude' };
const codex: InstallStatus = { ...works, agent: 'codex', configDir: '/codex' };
const none = { managed: false, hooks: false, mcp: false, skills: false };

beforeEach(() => localStorage.clear());

const answered = (request: ReturnType<typeof installBridge>['request']) =>
  expect.poll(() => request.mock.results.length).toBeGreaterThan(0);

it('shows nothing when every integration works', async () => {
  const { request } = installBridge({ 'install.status': () => [claude, codex] });
  const { client, container } = renderWithQueries(<InstallNotice />);
  await answered(request);
  await expect.poll(() => client.getQueryData(['install'])).toBeDefined();
  expect(container).toBeEmptyDOMElement();
});

it('offers nothing for an agent that is not on the PATH', async () => {
  installBridge({ 'install.status': () => [{ ...codex, ...none, available: false }] });
  const { client, container } = renderWithQueries(<InstallNotice />);
  await expect.poll(() => client.getQueryData(['install'])).toBeDefined();
  expect(container).toBeEmptyDOMElement();
});

it('connects a detected agent, then says what comes next until the owner closes it', async () => {
  const user = userEvent.setup();
  let current: InstallStatus = { ...codex, ...none };
  const { request } = installBridge({
    'install.status': () => [claude, current],
    'install.run': () => (current = codex),
  });
  renderWithQueries(<InstallNotice />);
  await user.click(await screen.findByRole('button', { name: 'Connect Codex' }));
  expect(request).toHaveBeenCalledWith('install.run', { agent: 'codex', configDir: '/codex' });
  expect(await screen.findByRole('status')).toHaveTextContent('/hooks');
  await user.click(screen.getByRole('button', { name: 'OK' }));
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});

it('shows the problem of an agent that is not connected', async () => {
  const problem = '/codex/config.toml: Invalid TOML document';
  installBridge({ 'install.status': () => [{ ...codex, ...none, problem }] });
  renderWithQueries(<InstallNotice />);
  expect(await screen.findByRole('button', { name: 'Connect Codex' })).toBeVisible();
  expect(screen.getByText(problem)).toBeVisible();
});

it('names what an incomplete integration lacks, and shows why a repair failed', async () => {
  const user = userEvent.setup();
  installBridge({
    'install.status': () => [{ ...claude, skills: false }],
    'install.run': () => {
      throw new Error('settings.json is not valid JSON.');
    },
  });
  renderWithQueries(<InstallNotice />);
  expect(await screen.findByText('Missing or out of date: skills.')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Repair Claude Code' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('settings.json is not valid JSON.');
  expect(screen.getByRole('button', { name: 'Repair Claude Code' })).toBeEnabled();
});

it('drops a failed repair for good once the status changes in another way', async () => {
  const user = userEvent.setup();
  const noSkills: InstallStatus = { ...claude, skills: false };
  let current = noSkills;
  installBridge({
    'install.status': () => [{ ...current }],
    'install.run': () => ({ ...current, problem: 'Permission denied' }),
  });
  const { client } = renderWithQueries(<InstallNotice />);
  const becomes = async (status: InstallStatus) => {
    current = status;
    await client.invalidateQueries({ queryKey: ['install'] });
  };
  await user.click(await screen.findByRole('button', { name: 'Repair Claude Code' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Permission denied');
  await becomes(noSkills);
  expect(screen.getByRole('alert')).toBeVisible();
  await becomes({ ...claude, mcp: false });
  expect(await screen.findByText('Missing or out of date: MCP server.')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await becomes(claude);
  await expect.poll(() => screen.queryByRole('region')).toBeNull();
  await becomes(noSkills);
  expect(await screen.findByText('Missing or out of date: skills.')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('names the folder only when the agent has more than one', async () => {
  const broken = { ...claude, skills: false };
  let listed = [broken, { ...codex, skills: false }];
  installBridge({ 'install.status': () => listed });
  const { client } = renderWithQueries(<InstallNotice />);
  expect(await screen.findAllByRole('region')).toHaveLength(2);
  expect(screen.queryByText('/claude')).not.toBeInTheDocument();
  listed = [broken, { ...broken, configDir: '/claude-work' }];
  await client.invalidateQueries({ queryKey: ['install'] });
  expect(await screen.findByText('/claude-work')).toBeVisible();
  expect(screen.getByText('/claude')).toBeVisible();
});

it('lets one change run at a time, also from Settings', async () => {
  const user = userEvent.setup();
  const repair = Promise.withResolvers<InstallStatus>();
  installBridge({
    'install.status': () => [{ ...claude, skills: false }],
    'install.run': () => repair.promise,
  });
  renderWithQueries(
    <>
      <InstallNotice />
      <IntegrationsSection />
    </>,
  );
  const remove = await screen.findByRole('button', { name: 'Remove Claude Code' });
  const card = within(await screen.findByRole('region', { name: 'Claude Code integration' }));
  await user.click(card.getByRole('button', { name: 'Repair Claude Code' }));
  expect(remove).toBeDisabled();
  repair.resolve({ ...claude, skills: false, problem: 'Permission denied' });
  await expect.poll(() => remove).toBeEnabled();
});

it('remembers that the owner does not want to connect an agent', async () => {
  const user = userEvent.setup();
  installBridge({ 'install.status': () => [{ ...codex, ...none }] });
  const first = renderWithQueries(<InstallNotice />);
  await user.click(await screen.findByRole('button', { name: 'Not now' }));
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
  first.unmount();
  const { client, container } = renderWithQueries(<InstallNotice />);
  await expect.poll(() => client.getQueryData(['install'])).toBeDefined();
  expect(container).toBeEmptyDOMElement();
});
