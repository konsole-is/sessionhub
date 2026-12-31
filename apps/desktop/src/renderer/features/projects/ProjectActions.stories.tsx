import type { Meta, StoryObj } from '@storybook/react-vite';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { defaultConfig } from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import { session } from '../../stories/fixtures.ts';
import type { StoryHandlers } from '../../stories/storyBridge.ts';
import { Launcher } from '../launcher/Launcher.tsx';
import { Sidebar } from '../sidebar/Sidebar.tsx';
import { groupSessions } from '../sidebar/grouping.ts';
import { DeleteProjectDialog, RenameProjectDialog } from './ProjectDialogs.tsx';
import { ProjectView } from './ProjectView.tsx';
import { storyProject, storySessions } from './storyData.ts';

const { project, repositories } = storyProject;
const handlers: StoryHandlers = {
  'config.get': () => defaultConfig(),
  'install.status': () => [],
  'projects.list': () => [project],
  'projects.get': () => storyProject,
  'projects.rename': () => null,
  'projects.delete': () => null,
  'restart.status': () => ({ safe: true, midTurn: [], background: [], live: [], needsReopen: [] }),
  'launcher.search': ({ query }) =>
    repositories
      .filter((repo) => repo.path.includes(query))
      .map((repo) => ({ ...repo, kind: 'repo', detail: repo.path })),
};

type Action = 'launch' | 'rename' | 'delete' | null;

function Preview({ initial }: { initial: Action }) {
  const client = useQueryClient();
  const [action, setAction] = useState(initial);
  const [sessions, setSessions] = useState(storySessions);
  const [deleted, setDeleted] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const current = sessions.find((row) => row.id === selected);
  const openProject = !deleted && !current;
  const launch = () => setAction('launch');
  const rename = () => setAction('rename');
  const remove = () => setAction('delete');
  const close = () => setAction(null);

  useEffect(() => {
    client.setQueryData(keys.projects, deleted ? [] : [project]);
    if (deleted) client.removeQueries({ queryKey: keys.project(project.id) });
    else
      client.setQueryData(keys.project(project.id), {
        ...storyProject,
        sessionIds: sessions.filter((row) => row.projectId === project.id).map((row) => row.id),
      });
  }, [client, deleted, sessions]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!action && event.ctrlKey && event.code === 'Space') {
        event.preventDefault();
        setAction('launch');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [action]);

  return (
    <div style={{ display: 'flex', height: '100vh' }}>
      <Sidebar
        width={260}
        grouped={groupSessions(sessions, deleted ? [] : [project])}
        selectedId={selected}
        selectedProjectId={openProject ? project.id : null}
        onSelect={setSelected}
        onOpenProject={() => setSelected(null)}
        onRenameProject={rename}
        onDeleteProject={remove}
        onOpenLauncher={launch}
        onOpenRestart={() => {}}
        onOpenSettings={() => {}}
      />
      {openProject ? (
        <ProjectView
          projectId={project.id}
          sessions={sessions}
          onOpenSession={setSelected}
          onRenameProject={rename}
          onDeleteProject={remove}
        />
      ) : (
        <div style={{ margin: 'auto', textAlign: 'center' }}>
          <h2>{current?.title ?? 'Project deleted'}</h2>
          <p>
            {current
              ? current.projectId
                ? project.name
                : 'No project'
              : 'Your sessions are still in the sidebar.'}
          </p>
          <Button onClick={launch}>Open a repo</Button>{' '}
          <Button
            onClick={() => {
              setDeleted(false);
              setSelected(null);
              setSessions(storySessions);
              setAction(initial);
            }}
          >
            Reset preview
          </Button>
        </div>
      )}
      {action === 'launch' && (
        <Launcher
          initialProjectId={openProject ? project.id : (current?.projectId ?? null)}
          onClose={close}
          onStart={(start) => {
            const row = session({
              id: 'preview-' + sessions.length,
              title: start.name,
              cwd: start.cwd,
              projectId: start.projectId ?? null,
            });
            setSessions([...sessions, row]);
            setSelected(row.id);
            close();
          }}
        />
      )}
      {action === 'rename' && <RenameProjectDialog project={project} onClose={close} />}
      {action === 'delete' && (
        <DeleteProjectDialog
          project={project}
          count={sessions.filter((row) => row.projectId === project.id).length}
          onClose={close}
          onDeleted={() => {
            setSessions(sessions.map((row) => ({ ...row, projectId: null })));
            setDeleted(true);
            setSelected(null);
            close();
          }}
        />
      )}
    </div>
  );
}

const meta = {
  title: 'Projects/Project actions',
  parameters: { bridge: { handlers } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const NewSession: Story = { render: () => <Preview initial="launch" /> };
export const DeleteProject: Story = { render: () => <Preview initial="delete" /> };
export const Overview: Story = { render: () => <Preview initial={null} /> };
