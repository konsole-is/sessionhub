import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { InstallNotice } from './InstallNotice.tsx';

it('repairs and removes the selected Codex home independently of Claude', async () => {
  const user = userEvent.setup();
  const target = { agent: 'codex', configDir: '/custom' } as const;
  let codex = { ...target, hooks: false, skills: true, mcp: true };
  const { request } = installBridge({
    'install.status': () => [{ configDir: '/claude', hooks: false, mcp: false }, codex],
    'install.run': () => (codex = { ...codex, hooks: true }),
    'install.remove': () => (codex = { ...target, hooks: false, skills: false, mcp: false }),
  });
  renderWithQueries(<InstallNotice />);
  await user.click(await screen.findByText('Install integrations'));
  expect(request).toHaveBeenCalledWith('install.status', { agent: 'both' });
  await user.click(screen.getByRole('button', { name: 'Repair Codex' }));
  expect(request).toHaveBeenCalledWith('install.run', target);
  expect(await screen.findByText(/\/hooks/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Remove Codex' }));
  expect(request).toHaveBeenCalledWith('install.remove', target);
});

it('suggests only detected agents that need setup and keeps manual installation available', async () => {
  const user = userEvent.setup();
  const { request } = installBridge({
    'install.status': () => [
      { configDir: '/claude', available: false, hooks: false, mcp: false },
      {
        agent: 'codex',
        configDir: '/codex',
        available: true,
        hooks: false,
        mcp: false,
        skills: false,
      },
    ],
  });
  renderWithQueries(<InstallNotice />);
  expect(await screen.findByText('Codex detected. Install integration?')).toBeVisible();
  expect(request).not.toHaveBeenCalledWith('install.run', expect.anything());
  await user.click(screen.getByText('Install integrations'));
  expect(screen.getByRole('button', { name: 'Install Claude' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Install Codex' })).toBeVisible();
});

it.each(['Claude', 'Codex'])('offers removal of a partial %s installation', async (name) => {
  const target =
    name === 'Codex' ? { agent: 'codex' as const, configDir: '/custom' } : { configDir: '/custom' };
  const status = { ...target, managed: true, hooks: false, mcp: false, skills: false };
  const { request } = installBridge({
    'install.status': () => [status],
    'install.remove': () => status,
  });
  const user = userEvent.setup();
  renderWithQueries(<InstallNotice />);
  await user.click(await screen.findByText('Install integrations'));
  await user.click(screen.getByRole('button', { name: 'Remove ' + name }));
  expect(request).toHaveBeenCalledWith('install.remove', target);
});
