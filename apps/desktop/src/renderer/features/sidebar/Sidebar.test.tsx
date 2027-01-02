import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, Session } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { pendingQuestion, session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import type { Start } from '../launcher/starts.ts';
import { groupSessions } from './grouping.ts';
import { Sidebar } from './Sidebar.tsx';

const review = session({
  id: 'r1',
  title: 'Review of the lease fix',
  state: 'working',
  review: { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' },
});

const show = (
  sessions: Session[],
  onSelect = vi.fn(),
  {
    projects = [],
    starts = [],
    onOpenProject = vi.fn(),
    offerReviewsTour = false,
    alertedProjects,
    switchTargetId = null,
  }: {
    projects?: Project[];
    starts?: Start[];
    onOpenProject?: () => void;
    offerReviewsTour?: boolean;
    alertedProjects?: Set<string>;
    switchTargetId?: string | null;
  } = {},
) => {
  const onOpenLauncher = vi.fn();
  const view = renderWithQueries(
    <Sidebar
      grouped={groupSessions(sessions, projects)}
      starts={starts}
      selectedId={null}
      switchTargetId={switchTargetId}
      onSelect={onSelect}
      onOpenProject={onOpenProject}
      onOpenLauncher={onOpenLauncher}
      onOpenRestart={vi.fn()}
      onOpenSettings={vi.fn()}
      offerReviewsTour={offerReviewsTour}
      {...(alertedProjects && { alertedProjects })}
      width={280}
    />,
  );
  return { onSelect, onOpenLauncher, onOpenProject, unmount: view.unmount };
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

  describe('groups', () => {
    const report = { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };
    const about = (number: number, title: string) => ({ ...review.review!, number, title });
    const merged = session({
      id: 'r2',
      review: { ...about(8, 'Dark theme'), ended: 'merged' },
    });
    const reported = session({ id: 'r3', review: about(9, 'Fix the cache'), done: report });
    const stopped = session({ id: 'r4', state: 'ended', review: about(10, 'Old login') });
    const section = () => within(screen.getByRole('group', { name: 'Reviews' }));

    it('folds the done and the stopped reviews under a heading with their number', async () => {
      installBridge();
      show([review, merged, reported, stopped]);
      const user = userEvent.setup();
      expect(section().getByRole('button', { name: /#7 Renew the lease/ })).toBeInTheDocument();
      expect(section().queryByText('#8 Dark theme')).not.toBeInTheDocument();
      await user.click(section().getByRole('button', { name: 'Done 2' }));
      expect(section().getByText('#8 Dark theme')).toBeInTheDocument();
      expect(section().getByText('#9 Fix the cache')).toBeInTheDocument();
      expect(section().queryByText('#10 Old login')).not.toBeInTheDocument();
      await user.click(section().getByRole('button', { name: 'Stopped 1' }));
      expect(section().getByText('#10 Old login')).toBeInTheDocument();
    });

    it('shows no heading for a group without reviews', () => {
      installBridge();
      show([review]);
      expect(section().queryByRole('button', { name: /^(Done|Stopped)/ })).not.toBeInTheDocument();
    });

    it('stops a done review from its row', async () => {
      const { request } = installBridge({ 'sessions.stop': () => null });
      show([review, merged]);
      const user = userEvent.setup();
      await user.click(section().getByRole('button', { name: 'Done 1' }));
      await user.click(section().getByRole('button', { name: 'Stop #8 Dark theme' }));
      expect(request).toHaveBeenCalledWith('sessions.stop', { sessionId: 'r2' });
      expect(
        screen.queryByRole('button', { name: 'Stop #7 Renew the lease' }),
      ).not.toBeInTheDocument();
    });

    it('reopens a stopped review from its row', async () => {
      const { request } = installBridge({ 'sessions.reopen': () => stopped });
      show([stopped]);
      const user = userEvent.setup();
      await user.click(section().getByRole('button', { name: 'Stopped 1' }));
      await user.click(section().getByRole('button', { name: 'Reopen #10 Old login' }));
      expect(request).toHaveBeenCalledWith('sessions.reopen', { sessionId: 'r4' });
    });

    it('clears only the done reviews, without asking', async () => {
      const { request } = installBridge({ 'sessions.clearDone': () => 2 });
      show([session({ id: 's1', done: report }), review, merged, reported, stopped]);
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear the done reviews' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(request).toHaveBeenCalledWith('sessions.clearDone', { sessionIds: ['r2', 'r3'] });
    });

    it('leaves the reviews whose pull request ended open with a daemon that cannot clear them', async () => {
      const { request } = installBridge({ 'sessions.clearDone': () => 1 });
      window.sessionhub!.daemonInfo = async () => ({ app: '0.2.0', daemon: '0.1.0', features: [] });
      show([review, merged, reported]);
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear the done reviews' }));
      expect(await section().findByRole('alert')).toHaveTextContent('Restart the daemon');
      expect(request).toHaveBeenCalledWith('sessions.clearDone', { sessionIds: ['r3'] });
      expect(request).not.toHaveBeenCalledWith('sessions.stop', expect.anything());
    });

    it.each([
      { group: 'Done', target: merged, title: '#8 Dark theme' },
      { group: 'Stopped', target: stopped, title: '#10 Old login' },
    ])(
      'marks the folded $group heading while the switcher is on a review in it',
      async ({ group, target, title }) => {
        installBridge();
        show([review, merged, stopped], vi.fn(), { switchTargetId: target.id });
        const heading = section().getByRole('button', { name: `${group} 1` });
        expect(heading).toHaveAttribute('data-switch-target', 'true');
        expect(document.querySelectorAll('[data-switch-target]')).toHaveLength(1);
        await userEvent.setup().click(heading);
        expect(heading).not.toHaveAttribute('data-switch-target');
        const row = section().getByText(title).closest('button');
        expect(row).toHaveAttribute('data-switch-target', 'true');
      },
    );

    it('asks before it archives only the stopped reviews, and names what is lost', async () => {
      const { request } = installBridge({ 'sessions.archiveEnded': () => 1 });
      show([session({ id: 's1', state: 'ended' }), review, stopped]);
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Clear the stopped reviews' }));
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveTextContent('Clear 1 stopped review?');
      expect(dialog).toHaveTextContent('draft comments that you did not send');
      expect(request).not.toHaveBeenCalledWith('sessions.archiveEnded', expect.anything());
      await user.click(within(dialog).getByRole('button', { name: 'Clear' }));
      expect(request).toHaveBeenCalledWith('sessions.archiveEnded', { sessionIds: ['r4'] });
    });

    it('marks the Stopped heading only while a stopped review needs the owner', () => {
      installBridge();
      const mark = () => screen.queryByRole('img', { name: 'A stopped review needs you' });
      const { unmount } = show([stopped]);
      expect(mark()).not.toBeInTheDocument();
      unmount();
      show([{ ...stopped, review: { ...stopped.review!, turn: 'stopped' } }]);
      expect(mark()).toBeInTheDocument();
    });
  });

  it('opens the review picker from the + of Reviews', async () => {
    installBridge();
    const { onOpenLauncher } = show([]);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start a review' }));
    expect(onOpenLauncher).toHaveBeenCalledWith('review');
  });

  it('offers the reviews tour only while it lists no review', () => {
    localStorage.clear();
    installBridge();
    const offer = () => screen.queryByRole('button', { name: 'Take the reviews tour' });
    const { unmount } = show([], vi.fn(), { offerReviewsTour: true });
    expect(offer()).toBeVisible();
    unmount();
    show([review], vi.fn(), { offerReviewsTour: true });
    expect(offer()).toBeNull();
  });

  it('moves the focus to the + of Reviews when the user dismisses the tour', async () => {
    localStorage.clear();
    installBridge();
    show([], vi.fn(), { offerReviewsTour: true });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Dismiss the reviews tour' }));
    expect(screen.getByRole('button', { name: 'Start a review' })).toHaveFocus();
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

const exportStart: Start = {
  key: 'start:1',
  animation: 'matrix',
  name: 'sessionhub',
  cwd: '/work/sessionhub',
  agent: 'claude',
  projectId: 'p1',
  sessionId: null,
  error: null,
  retry: null,
};

describe('Sidebar project menu', () => {
  // jsdom has no popover methods, but it hides an element with the attribute.
  beforeEach(() => {
    HTMLElement.prototype.showPopover = function () {
      this.style.display = 'block';
    };
    HTMLElement.prototype.hidePopover = function () {
      this.style.display = '';
    };
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
  });

  it('opens on Rename, steps to Delete with the arrows, and runs the chosen action', async () => {
    installBridge();
    const onRenameProject = vi.fn();
    const onDeleteProject = vi.fn();
    renderWithQueries(
      <Sidebar
        grouped={groupSessions([], [exportProject])}
        selectedId={null}
        onSelect={vi.fn()}
        onOpenProject={vi.fn()}
        onRenameProject={onRenameProject}
        onDeleteProject={onDeleteProject}
        onOpenLauncher={vi.fn()}
        onOpenRestart={vi.fn()}
        onOpenSettings={vi.fn()}
        width={280}
      />,
    );
    const user = userEvent.setup();
    const row = screen.getByRole('button', { name: /^Session export/ });
    const item = (name: string) => screen.getByRole('menuitem', { name });
    await user.pointer({ keys: '[MouseRight]', target: row });
    expect(item('Rename project')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(item('Delete project')).toHaveFocus();
    await user.keyboard('{ArrowUp}{Enter}');
    expect(onRenameProject).toHaveBeenCalledWith(exportProject);
    expect(onDeleteProject).not.toHaveBeenCalled();
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });
});

describe('Sidebar projects', () => {
  afterEach(() => localStorage.clear());

  it('shows a question beside the working state and counts it for the project', () => {
    installBridge();
    show([{ ...projectSessions[0]!, pendingQuestions: [pendingQuestion()] }], vi.fn(), {
      projects: [exportProject],
    });
    expect(screen.getByText('Working · 1 question · sessionhub')).toBeVisible();
    expect(screen.getByRole('img', { name: 'Needs you' })).toBeVisible();
    expect(screen.getByText('1 session · 1 needs you')).toBeVisible();
  });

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

  it('shows a starting session only in its project, after the active sessions', async () => {
    installBridge();
    const { onSelect } = show(projectSessions, vi.fn(), {
      projects: [exportProject],
      starts: [exportStart],
    });
    const group = screen.getByRole('group', { name: 'Session export' });
    const row = screen.getByRole('button', { name: /sessionhub.*Starting/ });
    expect(group).toContainElement(row);
    const active = within(group).getByRole('button', { name: /Export API/ });
    expect(active.compareDocumentPosition(row)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await userEvent.setup().click(row);
    expect(onSelect).toHaveBeenCalledWith('start:1');
  });

  it('counts a starting session in the line of its project, but not a failed start', () => {
    installBridge();
    const projects = [exportProject];
    const pending = show([], vi.fn(), { projects, starts: [exportStart] });
    expect(screen.getByRole('button', { name: /^Session export/ })).toHaveTextContent('1 session');
    pending.unmount();
    show([], vi.fn(), { projects, starts: [{ ...exportStart, error: 'No such folder' }] });
    expect(screen.getByRole('button', { name: /^Session export/ })).toHaveTextContent(
      'No sessions',
    );
    expect(
      within(screen.getByRole('group', { name: 'Session export' })).getByText('Could not start'),
    ).toBeVisible();
  });

  it('hides a starting session while its project is folded', () => {
    localStorage.setItem('sidebar.project.p1', 'folded');
    installBridge();
    show([], vi.fn(), { projects: [exportProject], starts: [exportStart] });
    expect(screen.queryByRole('button', { name: /Starting/ })).not.toBeInTheDocument();
  });

  it('gives the first Tab stop to a start in a project, which comes before the Active starts', () => {
    installBridge();
    show([], vi.fn(), {
      projects: [exportProject],
      starts: [
        { ...exportStart, key: 'start:2', name: 'website', projectId: undefined },
        exportStart,
      ],
    });
    expect(screen.getByRole('button', { name: /sessionhub.*Starting/ })).toHaveAttribute(
      'tabindex',
      '0',
    );
    expect(screen.getByRole('button', { name: /website.*Starting/ })).toHaveAttribute(
      'tabindex',
      '-1',
    );
  });

  it('keeps the focus on a starting session when its project is deleted', () => {
    installBridge();
    const props = {
      starts: [exportStart],
      selectedId: null,
      onSelect: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenLauncher: vi.fn(),
      onOpenRestart: vi.fn(),
      onOpenSettings: vi.fn(),
      width: 280,
    };
    const view = renderWithQueries(
      <Sidebar grouped={groupSessions([], [exportProject])} {...props} />,
    );
    act(() => screen.getByRole('button', { name: /sessionhub.*Starting/ }).focus());
    view.rerender(<Sidebar grouped={groupSessions([], [])} {...props} />);
    expect(screen.getByRole('button', { name: /sessionhub.*Starting/ })).toHaveFocus();
  });

  it('shows a starting session outside the projects when its project is gone', () => {
    installBridge();
    show([], vi.fn(), {
      projects: [exportProject],
      starts: [{ ...exportStart, projectId: 'deleted' }],
    });
    const row = screen.getByRole('button', { name: /sessionhub.*Starting/ });
    expect(screen.getByRole('group', { name: 'Session export' })).not.toContainElement(row);
  });

  it('marks only the project that has an unread alert', () => {
    installBridge();
    const other = { ...exportProject, id: 'p2', name: 'Restore' };
    show(projectSessions, vi.fn(), {
      projects: [exportProject, other],
      alertedProjects: new Set(['p1']),
    });
    const dot = { name: 'Unread alert' };
    const marked = screen.getByRole('group', { name: 'Session export' });
    expect(within(marked).getByRole('img', dot)).toBeInTheDocument();
    expect(
      within(screen.getByRole('group', { name: 'Restore' })).queryByRole('img', dot),
    ).not.toBeInTheDocument();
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

  const report = { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };
  const doneSession = session({
    id: 'finished',
    title: 'Export docs',
    projectId: 'p1',
    done: report,
  });
  const otherProject: Project = { ...exportProject, id: 'p2', name: 'Themes', createdAt: 2 };

  it('shows no Done or Stopped group while a project has no such session', () => {
    installBridge();
    show([projectSessions[0]!], vi.fn(), { projects: [exportProject] });
    const group = screen.getByRole('group', { name: 'Session export' });
    expect(within(group).queryByRole('button', { name: /^(Done|Stopped|Clear)/ })).toBeNull();
  });

  it('starts the Done group folded and opens it on click, with Stop on each row', async () => {
    const { request } = installBridge({ 'sessions.stop': () => null });
    show([...projectSessions, doneSession], vi.fn(), { projects: [exportProject] });
    const group = screen.getByRole('group', { name: 'Session export' });
    const heading = within(group).getByRole('button', { name: /^Done 1/ });
    expect(heading).toHaveAttribute('aria-expanded', 'false');
    expect(within(group).queryByText('Export docs')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(heading);
    await user.click(within(group).getByRole('button', { name: 'Stop Export docs' }));
    expect(request).toHaveBeenCalledWith('sessions.stop', { sessionId: 'finished' });
  });

  it('clears the done sessions of one project without asking', async () => {
    const { request } = installBridge({ 'sessions.clearDone': () => 1 });
    const elsewhere = session({ id: 'theme', title: 'Dark', projectId: 'p2', done: report });
    const plain = session({ id: 'alone', title: 'Alone', done: report });
    show([...projectSessions, doneSession, elsewhere, plain], vi.fn(), {
      projects: [exportProject, otherProject],
    });
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Clear the done sessions of Session export' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(request).toHaveBeenCalledWith('sessions.clearDone', { sessionIds: ['finished'] });
  });

  it('shows the error of a Clear that failed in the project', async () => {
    installBridge({
      'sessions.clearDone': () => {
        throw new Error('the daemon stops');
      },
    });
    show([doneSession], vi.fn(), { projects: [exportProject] });
    const group = screen.getByRole('group', { name: 'Session export' });
    await userEvent.setup().click(within(group).getByRole('button', { name: /^Clear the done/ }));
    expect(await within(group).findByText('the daemon stops')).toBeInTheDocument();
  });

  it('asks before it archives the stopped sessions of one project', async () => {
    const { request } = installBridge({ 'sessions.archiveEnded': () => 1 });
    const elsewhere = session({ id: 'theme', title: 'Dark', projectId: 'p2', state: 'ended' });
    const plain = session({ id: 'alone', title: 'Alone', state: 'ended' });
    show([...projectSessions, elsewhere, plain], vi.fn(), {
      projects: [exportProject, otherProject],
    });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', { name: 'Clear the stopped sessions of Session export' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Clear 1 stopped session?' });
    expect(dialog).toHaveTextContent('Session export');
    expect(request).not.toHaveBeenCalledWith('sessions.archiveEnded', expect.anything());
    await user.click(within(dialog).getByRole('button', { name: 'Clear' }));
    expect(request).toHaveBeenCalledWith('sessions.archiveEnded', { sessionIds: ['old'] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    ['Stopped', 'Clear the done sessions of Session export', /^Stopped 1/],
    ['fold button', 'Clear the stopped sessions of Session export', 'Fold Session export'],
  ])('gives the focus to the %s after "%s" removed its group', async (_, clear, next) => {
    installBridge({ 'sessions.clearDone': () => 1, 'sessions.archiveEnded': () => 1 });
    const props = {
      selectedId: null,
      onSelect: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenLauncher: vi.fn(),
      onOpenRestart: vi.fn(),
      onOpenSettings: vi.fn(),
      width: 280,
    };
    const isDoneClear = clear.includes('done');
    const before = isDoneClear ? [doneSession] : [projectSessions[2]!];
    const after = isDoneClear
      ? [{ ...doneSession, state: 'ended' as const, done: { ...report, clearedAt: 2 } }]
      : [];
    const view = renderWithQueries(
      <Sidebar grouped={groupSessions(before, [exportProject])} {...props} />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: clear }));
    if (!isDoneClear) {
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    view.rerender(<Sidebar grouped={groupSessions(after, [exportProject])} {...props} />);
    expect(screen.getByRole('button', { name: next })).toHaveFocus();
  });

  it('gives the focus to the Done group when the focused project session is done', () => {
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
    const { done: _done, ...working } = doneSession;
    const view = renderWithQueries(
      <Sidebar grouped={groupSessions([working], [exportProject])} {...props} />,
    );
    act(() => screen.getByRole('button', { name: /Export docs/ }).focus());
    view.rerender(<Sidebar grouped={groupSessions([doneSession], [exportProject])} {...props} />);
    expect(screen.getByRole('button', { name: /^Done 1/ })).toHaveFocus();
  });

  it('gives the focus to the Done group outside the projects when the focused session is in none', () => {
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
    const alone = { ...doneSession, id: 'alone', title: 'Fix typos', projectId: null };
    const { done: _done, ...working } = alone;
    const view = renderWithQueries(
      <Sidebar grouped={groupSessions([doneSession, working], [exportProject])} {...props} />,
    );
    act(() => screen.getByRole('button', { name: /Fix typos/ }).focus());
    view.rerender(
      <Sidebar grouped={groupSessions([doneSession, alone], [exportProject])} {...props} />,
    );
    const project = screen.getByRole('group', { name: exportProject.name });
    expect(within(project).getByRole('button', { name: /^Done 1/ })).not.toHaveFocus();
    expect(screen.getAllByRole('button', { name: /^Done 1/ }).at(-1)).toHaveFocus();
  });

  it('still counts an open done session in the line of its project', () => {
    installBridge();
    show([...projectSessions, doneSession], vi.fn(), { projects: [exportProject] });
    expect(screen.getByRole('button', { name: /^Session export/ })).toHaveTextContent('2 sessions');
  });

  it('keeps the fold of a project and of its groups after a restart', async () => {
    installBridge();
    const sessions = [...projectSessions, doneSession];
    const first = show(sessions, vi.fn(), { projects: [exportProject] });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Done/ }));
    await user.click(screen.getByRole('button', { name: /^Stopped/ }));
    await user.click(screen.getByRole('button', { name: 'Fold Session export' }));
    expect(screen.queryByText('Export API')).not.toBeInTheDocument();
    first.unmount();
    show(sessions, vi.fn(), { projects: [exportProject] });
    expect(screen.queryByText('Export API')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unfold Session export' }));
    expect(screen.getByText('Export API')).toBeInTheDocument();
    expect(screen.getByText('Export docs')).toBeInTheDocument();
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

  it('marks the Projects section as alpha', () => {
    installBridge();
    show([]);
    expect(screen.getByText('Projects')).toContainElement(screen.getByText('Alpha'));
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
