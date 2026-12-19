import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RpcError, type Project, type RestartStatus } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { AddToProjectDialog, DeleteProjectDialog, NewProjectDialog } from './ProjectDialogs.tsx';

const unknown = () => {
  throw new RpcError('unknown method projects.create', 'unknown_method');
};
const restart: RestartStatus = {
  safe: true,
  midTurn: [],
  background: [],
  live: [],
  needsReopen: [],
};
const project: Project = {
  id: 'p1',
  name: 'Session export',
  summary: '',
  ownerId: 'owner',
  createdAt: 1,
  updatedAt: 1,
};

describe('project dialogs on a daemon without projects', () => {
  it('points at the restart button when New project fails', async () => {
    installBridge({ 'projects.create': unknown, 'restart.status': () => restart });
    renderWithQueries(<NewProjectDialog onClose={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole('dialog', { name: 'New project' });
    await user.type(within(dialog).getByLabelText('Project name'), 'Export');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This daemon does not know projects yet. Restart the daemon with the restart button at the bottom of the sidebar. Then try again.',
    );
  });

  it('names the command when the daemon has no restart button either', async () => {
    installBridge({ 'projects.create': unknown });
    renderWithQueries(<NewProjectDialog onClose={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole('dialog', { name: 'New project' });
    await user.type(within(dialog).getByLabelText('Project name'), 'Export');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This daemon does not know projects yet. Run sessionhub daemon stop to start the daemon of the app. Its sessions stop with it. Then try again.',
    );
  });

  it('points at the restart button when Add to project fails', async () => {
    installBridge({
      'projects.addSession': () => {
        throw new RpcError('unknown method projects.addSession', 'unknown_method');
      },
      'restart.status': () => restart,
    });
    renderWithQueries(
      <AddToProjectDialog session={session()} projects={[project]} onClose={vi.fn()} />,
    );
    const dialog = screen.getByRole('dialog');
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This daemon does not know projects yet. Restart the daemon with the restart button',
    );
  });

  it('names the unsupported delete action when the daemon already has projects', async () => {
    installBridge({
      'projects.delete': () => {
        throw new RpcError('unknown method projects.delete', 'unknown_method');
      },
      'restart.status': () => restart,
    });
    renderWithQueries(
      <DeleteProjectDialog project={project} count={1} onClose={vi.fn()} onDeleted={vi.fn()} />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Delete project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This daemon cannot delete projects yet. Restart the daemon',
    );
  });

  it('shows any other error as the daemon sent it', async () => {
    installBridge({
      'projects.create': () => {
        throw new RpcError('The name is taken', 'conflict');
      },
      'restart.status': () => restart,
    });
    renderWithQueries(<NewProjectDialog onClose={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole('dialog', { name: 'New project' });
    await user.type(within(dialog).getByLabelText('Project name'), 'Export');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The name is taken');
  });
});
