import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project, ReviewCandidate, Session } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { groupSessions } from './grouping.ts';
import { Sidebar } from './Sidebar.tsx';

const review = session({
  id: 'r1',
  title: 'Review of the lease fix',
  state: 'working',
  review: { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' },
});

const candidate: ReviewCandidate = {
  slug: 'acme/api',
  number: 9,
  url: 'https://github.com/acme/api/pull/9',
  title: 'Fix the cache',
  author: 'sam',
  headRefName: 'fix/cache',
  baseRefName: 'main',
  state: 'open',
  reviewRequested: true,
  repoPath: '/work/api',
};

const show = (
  sessions: Session[],
  onSelect = vi.fn(),
  {
    projects = [],
    onOpenProject = vi.fn(),
  }: { projects?: Project[]; onOpenProject?: () => void } = {},
) => {
  const view = renderWithQueries(
    <Sidebar
      grouped={groupSessions(sessions, projects)}
      selectedId={null}
      onSelect={onSelect}
      onOpenProject={onOpenProject}
      onOpenLauncher={vi.fn()}
      onOpenRestart={vi.fn()}
      onOpenSettings={vi.fn()}
      width={280}
    />,
  );
  return { onSelect, onOpenProject, unmount: view.unmount };
};

describe('Sidebar done children', () => {
  const done = { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };

  it('shows a done child under its active parent with a Stop button that stops it', async () => {
    const { request } = installBridge({ 'sessions.stop': () => null });
    show([
      session({ id: 'parent', title: 'Port the daemon', state: 'working' }),
      session({ id: 'child', title: 'Named pipes', parentId: 'parent', done }),
    ]);
    expect(screen.getByRole('button', { name: /Named pipes.*Done/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop Port the daemon' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Clear the done sessions' }),
    ).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stop Named pipes' }));
    expect(request).toHaveBeenCalledWith('sessions.stop', { sessionId: 'child' });
  });

  it('shows no Stop button on a child that is not done', () => {
    installBridge();
    show([
      session({ id: 'parent', title: 'Port the daemon', state: 'working' }),
      session({ id: 'child', title: 'Named pipes', parentId: 'parent' }),
    ]);
    expect(screen.queryByRole('button', { name: 'Stop Named pipes' })).not.toBeInTheDocument();
  });
});

describe('Sidebar reviews', () => {
  it('lists a review session under Reviews by its pull request, not among the sessions', async () => {
    installBridge();
    const { onSelect } = show([session({ id: 's1', title: 'Plain work' }), review]);
    const reviews = screen.getByRole('list', { name: 'Reviews' });
    const row = within(reviews).getByRole('button', { name: /#7 Renew the lease/ });
    expect(row).toHaveTextContent('acme/api');
    expect(within(reviews).queryByText('Plain work')).not.toBeInTheDocument();
    await userEvent.setup().click(row);
    expect(onSelect).toHaveBeenCalledWith('r1');
  });

  it('opens the picker from the + of Reviews and selects the started review session', async () => {
    const started = session({
      id: 'r2',
      review: { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' },
    });
    const { request } = installBridge({
      'reviews.repositories': () => [],
      'reviews.requested': () => ({ pullRequests: [candidate], incomplete: null }),
      'reviews.start': () => started,
    });
    const { onSelect } = show([]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start a review' }));
    const dialog = screen.getByRole('dialog', { name: 'Start a review' });
    await user.click(within(dialog).getByText('Requested from you'));
    await user.click(await within(dialog).findByText('#9 Fix the cache'));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('r2'));
    expect(request).toHaveBeenCalledWith('reviews.start', { repo: '/work/api', number: 9 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

const exportProject: Project = {
  id: 'p1',
  name: 'Session export',
  summary: '',
  ownerId: 'owner',
  createdAt: 1,
  updatedAt: 1,
};

const projectSessions = [
  session({
    id: 'api',
    title: 'Export API',
    state: 'working',
    projectId: 'p1',
    repository: { name: 'sessionhub', worktree: 'sessionhub-3f2a' },
  }),
  session({ id: 'plain', title: 'Plain work' }),
  session({
    id: 'old',
    title: 'Large export test',
    state: 'ended',
    endedAt: 5,
    projectId: 'p1',
    repository: { name: 'sessionhub-site', worktree: null },
  }),
];

describe('Sidebar projects', () => {
  afterEach(() => localStorage.clear());

  it('lists a project session under its project with its repository, and only there', () => {
    installBridge();
    show(projectSessions, vi.fn(), { projects: [exportProject] });
    const group = screen.getByRole('group', { name: 'Session export' });
    const row = within(group).getByRole('button', { name: /Export API/ });
    expect(row).toHaveTextContent('Working · sessionhub');
    expect(row).not.toHaveTextContent('sessionhub-3f2a');
    expect(within(group).queryByText('Plain work')).not.toBeInTheDocument();
    expect(screen.getAllByText('Export API')).toHaveLength(1);
  });

  it('opens the project on a click on its name', async () => {
    installBridge();
    const { onOpenProject } = show(projectSessions, vi.fn(), { projects: [exportProject] });
    await userEvent.setup().click(screen.getByRole('button', { name: /^Session export/ }));
    expect(onOpenProject).toHaveBeenCalledWith('p1');
  });

  it('starts the Stopped group folded and opens it on click, with Reopen on each row', async () => {
    const { request } = installBridge({ 'sessions.reopen': () => projectSessions[2]! });
    show(projectSessions, vi.fn(), { projects: [exportProject] });
    const group = screen.getByRole('group', { name: 'Session export' });
    const stopped = within(group).getByRole('button', { name: /Stopped/ });
    expect(stopped).toHaveAttribute('aria-expanded', 'false');
    expect(within(group).queryByText('Large export test')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(stopped);
    expect(stopped).toHaveAttribute('aria-expanded', 'true');
    expect(within(group).getByText('Large export test')).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'Reopen Large export test' }));
    expect(request).toHaveBeenCalledWith('sessions.reopen', { sessionId: 'old' });
  });

  it('keeps the fold of a project and of its Stopped group after a restart', async () => {
    installBridge();
    const first = show(projectSessions, vi.fn(), { projects: [exportProject] });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Stopped/ }));
    await user.click(screen.getByRole('button', { name: 'Fold Session export' }));
    expect(screen.queryByText('Export API')).not.toBeInTheDocument();
    first.unmount();
    show(projectSessions, vi.fn(), { projects: [exportProject] });
    expect(screen.queryByText('Export API')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unfold Session export' }));
    expect(screen.getByText('Export API')).toBeInTheDocument();
    expect(screen.getByText('Large export test')).toBeInTheDocument();
  });

  it('gives the focus to the Stopped group when the focused project session ends', async () => {
    installBridge();
    const view = renderWithQueries(
      <Sidebar
        grouped={groupSessions(projectSessions, [exportProject])}
        selectedId={null}
        onSelect={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenRestart={vi.fn()}
        onOpenSettings={vi.fn()}
        width={280}
      />,
    );
    act(() => screen.getByRole('button', { name: /Export API/ }).focus());
    const ended = projectSessions.map((s) =>
      s.id === 'api' ? { ...s, state: 'ended' as const, endedAt: 9 } : s,
    );
    view.rerender(
      <Sidebar
        grouped={groupSessions(ended, [exportProject])}
        selectedId={null}
        onSelect={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenRestart={vi.fn()}
        onOpenSettings={vi.fn()}
        width={280}
      />,
    );
    expect(screen.getByRole('button', { name: /Stopped/ })).toHaveFocus();
  });

  it('gives the focus to the fold button when the focused session joins a folded project', async () => {
    localStorage.setItem('sidebar.project.p1', 'folded');
    installBridge();
    const props = {
      selectedId: null,
      onSelect: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenLauncher: vi.fn(),
      onOpenRestart: vi.fn(),
      onOpenSettings: vi.fn(),
      width: 280,
    };
    const view = renderWithQueries(
      <Sidebar grouped={groupSessions(projectSessions, [exportProject])} {...props} />,
    );
    act(() => screen.getByRole('button', { name: /Plain work/ }).focus());
    const joined = projectSessions.map((s) => (s.id === 'plain' ? { ...s, projectId: 'p1' } : s));
    view.rerender(<Sidebar grouped={groupSessions(joined, [exportProject])} {...props} />);
    expect(screen.getByRole('button', { name: 'Unfold Session export' })).toHaveFocus();
  });

  it('shows no Projects section for a daemon without projects', () => {
    installBridge();
    renderWithQueries(
      <Sidebar
        grouped={groupSessions([session({ id: 'old' })])}
        projectsSupported={false}
        selectedId={null}
        onSelect={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenRestart={vi.fn()}
        onOpenSettings={vi.fn()}
        width={280}
      />,
    );
    expect(screen.queryByRole('button', { name: 'New project' })).not.toBeInTheDocument();
    expect(screen.queryByText('Projects')).not.toBeInTheDocument();
  });

  it('makes a project with the name that the owner gives', async () => {
    const { request } = installBridge({ 'projects.create': () => exportProject });
    show([]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New project' }));
    const dialog = screen.getByRole('dialog', { name: 'New project' });
    await user.type(within(dialog).getByLabelText('Project name'), '  Session export ');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(request).toHaveBeenCalledWith('projects.create', { name: 'Session export' });
  });
});
