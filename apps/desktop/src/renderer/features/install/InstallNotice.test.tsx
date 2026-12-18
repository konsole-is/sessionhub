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
