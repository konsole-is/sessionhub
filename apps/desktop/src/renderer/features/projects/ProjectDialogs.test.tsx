import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RpcError, type Project, type RestartStatus } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import {
  AddToProjectDialog,
  DeleteProjectDialog,
  NewProjectDialog,
  RenameProjectDialog,
} from './ProjectDialogs.tsx';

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

describe('RenameProjectDialog', () => {
  const open = (rename: () => null) => {
    const { request } = installBridge({
      'projects.rename': rename,
      'restart.status': () => restart,
    });
    const onClose = vi.fn();
    renderWithQueries(<RenameProjectDialog project={project} onClose={onClose} />);
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Project name' });
    return { request, onClose, field, user: userEvent.setup() };
  };

  it('replaces the selected name with the typed one on Enter, then closes', async () => {
    const { request, onClose, field, user } = open(() => null);
    expect(field).toHaveFocus();
    expect(field).toHaveValue('Session export');
    await user.keyboard(' Backup {Enter}');
    expect(request).toHaveBeenCalledWith('projects.rename', { projectId: 'p1', name: 'Backup' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes without a request when the name stays the same', async () => {
    const { request, onClose, user } = open(() => null);
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalledWith('projects.rename', expect.anything());
  });

  it('does not accept an empty name', async () => {
    const { request, onClose, field, user } = open(() => null);
    await user.clear(field);
    await user.type(field, '  {Enter}');
    expect(screen.getByRole('button', { name: 'Rename' })).toHaveAttribute('aria-disabled', 'true');
    expect(onClose).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalledWith('projects.rename', expect.anything());
  });

  it('stays open with the typed name when the daemon does not know the request', async () => {
    const { onClose, field, user } = open(() => {
      throw new RpcError('unknown method projects.rename', 'unknown_method');
    });
    await user.keyboard('Backup{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This daemon cannot rename projects yet. Restart the daemon',
    );
    expect(field).toHaveValue('Backup');
    expect(onClose).not.toHaveBeenCalled();
  });
});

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
