import { prItem, issueItem, issueDetail, pullRequestDetail } from '../../test/git.ts';
import type { ContextType } from 'react';
import { NavigationContext } from '../../navigation.ts';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PlanChangeResult, ProjectView as ProjectData } from '@sessionhub/protocol';
import { invalidateTopic } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { pendingChange, projectStep, projectView, session, touch } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ProjectView } from './ProjectView.tsx';

const sessions = [
  session({ id: 's1', title: 'Export API', projectId: 'p1' }),
  session({ id: 's2', title: 'Export (Sam)', projectId: 'p1' }),
  session({ id: 's3', title: 'Plain work', projectId: null }),
];

const heldPlan = (patch: Partial<ProjectData> = {}) =>
  projectView({
    project: {
      id: 'p1',
      name: 'Session export',
      summary: 'Export a session to one JSON file.',
      ownerId: 'owner',
      createdAt: 0,
      updatedAt: 0,
    },
    steps: [
      projectStep({ id: 'st1', title: 'Export command', state: 'doing', sessionId: 's2' }),
      projectStep({ id: 'st2', title: 'Export button', state: 'next', sessionId: 's1' }),
    ],
    sessionIds: ['s1', 's2'],
    repositories: [
      { name: 'sessionhub', path: '/work/sessionhub' },
      { name: 'sessionhub-site', path: '/work/sessionhub-site' },
    ],
    ...patch,
  });

const show = (handlers: Parameters<typeof installBridge>[0]) => {
  const onOpenSession = vi.fn();
  const bridge = installBridge(handlers);
  const rendered = renderWithQueries(
    <ProjectView projectId="p1" sessions={sessions} onOpenSession={onOpenSession} />,
  );
  return { ...bridge, ...rendered, onOpenSession, user: userEvent.setup() };
};

const stopped: PlanChangeResult = {
  applied: false,
  pending: pendingChange({ id: 'c1', touches: [touch()] }),
};

/** Chooses the All chip of the Repositories panel, which opens on the pull requests. */
const showAllRepositories = async () =>
  userEvent.click(
    within(await screen.findByRole('region', { name: 'Repositories' })).getByRole('button', {
      name: 'All',
    }),
  );

describe('ProjectView', () => {
  it('shows the name, the summary, the plan and the repositories of the project', async () => {
    show({ 'projects.get': () => heldPlan() });
    const view = await screen.findByRole('region', { name: 'Session export' });
    expect(within(view).getByRole('heading', { name: 'Session export' })).toBeInTheDocument();
    expect(within(view).getByRole('tab', { name: 'Overview' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(within(view).getByText('Export a session to one JSON file.')).toBeInTheDocument();
    const plan = within(view).getByRole('region', { name: 'Plan' });
    expect(within(plan).getByText('Export command')).toBeInTheDocument();
    const repositories = within(view).getByRole('region', { name: 'Repositories' });
    expect(
      within(repositories)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([expect.stringContaining('sessionhub'), expect.stringContaining('sessionhub-site')]);
  });

  it.each([
    ['Pull requests', 71, 'Export API', 's1'],
    ['Issues', 73, 'Export (Sam)', 's2'],
  ] as const)('opens the linked session from the %s filter', async (filter, number, title, id) => {
    const { user, onOpenSession } = show({
      'projects.get': () => heldPlan(),
      'sessions.list': () => sessions,
      'git.get': ({ sessionId }) => ({
        items: sessionId === 's1' ? [prItem(71)] : [issueItem(73, { ownerSessionId: 's2' })],
        hosts: [],
        threads: [],
      }),
    });
    const panel = within(await screen.findByRole('region', { name: 'Repositories' }));
    await user.click(await panel.findByRole('button', { name: filter }));
    expect(await panel.findByRole('link', { name: new RegExp('#' + number) })).toBeVisible();
    const session = await panel.findByRole('button', { name: 'Open session ' + title });
    expect(panel.getByText('Session ·')).toBeVisible();
    await user.click(session);
    expect(onOpenSession).toHaveBeenCalledWith(id);
  });

  it('hides the side panel and its resize handle on Minimize, and shows them again', async () => {
    const { user } = show({ 'projects.get': () => heldPlan() });
    await user.click(await screen.findByRole('button', { name: 'Minimize project panel' }));
    expect(screen.queryByRole('tablist', { name: 'Side column' })).not.toBeInTheDocument();
    expect(screen.queryByRole('separator', { name: 'Project content width' })).toBeNull();
    expect(screen.getByRole('tablist', { name: 'Project views' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show project panel' }));
    expect(screen.getByRole('tablist', { name: 'Side column' })).toBeVisible();
    expect(screen.getByRole('separator', { name: 'Project content width' })).toBeVisible();
  });

  it('marks the project page as alpha', async () => {
    show({ 'projects.get': () => heldPlan() });
    const view = await screen.findByRole('region', { name: 'Session export' });
    expect(within(view).getByText('Alpha')).toBeInTheDocument();
  });

  it('keeps repository filters and expanded groups across panel switches and Back', async () => {
    installBridge({
      'projects.get': () => heldPlan(),
      'sessions.list': () => sessions,
      'git.get': ({ sessionId }) => ({
        items: sessionId === 's1' ? [prItem(71), issueItem(72)] : [],
        hosts: [],
        threads: [],
      }),
    });
    const register = vi.fn<NonNullable<ContextType<typeof NavigationContext>>['register']>(
      () => null,
    );
    const onOpenSession = vi.fn();
    const view = (
      <NavigationContext
        value={{ register, remember: vi.fn(), restoringRepositoryItem: undefined }}
      >
        <ProjectView projectId="p1" sessions={sessions} onOpenSession={onOpenSession} />
      </NavigationContext>
    );
    const { rerender } = renderWithQueries(view);
    const user = userEvent.setup();
    const panel = () => within(screen.getByRole('region', { name: 'Repositories' }));
    const filter = () => panel().getByRole('button', { name: 'Pull requests' });
    await showAllRepositories();
    await user.click(await screen.findByRole('button', { name: /1 PR · 1 issue/ }));
    await user.click(filter());
    await user.click(screen.getByRole('tab', { name: /Artifacts/ }));
    await user.click(screen.getByRole('tab', { name: 'Repositories' }));
    expect(filter()).toHaveAttribute('aria-pressed', 'true');
    await user.click(panel().getByRole('button', { name: 'Open session Export API' }));
    expect(onOpenSession).toHaveBeenCalledWith('s1');
    const saved = register.mock.lastCall![0];
    rerender(<div>Session</div>);
    register.mockReturnValueOnce(saved);
    rerender(view);
    expect(filter()).toHaveAttribute('aria-pressed', 'true');
    await user.click(panel().getByRole('button', { name: 'All' }));
    expect(panel().getByRole('button', { name: /1 PR · 1 issue/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(panel().getByRole('link', { name: /#72/ })).toBeVisible();
  });

  it('keeps a local checkout and its session when another owner has a same-name repository', async () => {
    const path = '/work/other/widgets';
    const members = [
      sessions[0]!,
      session({ id: 's2', title: 'Local work', cwd: path, projectId: 'p1' }),
    ];
    installBridge({
      'projects.get': () => heldPlan({ repositories: [{ name: 'widgets', path }] }),
      'sessions.list': () => members,
      'git.get': ({ sessionId }) => ({
        items: sessionId === 's1' ? [prItem(71)] : [],
        hosts: [],
        threads: [],
      }),
    });
    const onOpenSession = vi.fn();
    renderWithQueries(
      <ProjectView projectId="p1" sessions={members} onOpenSession={onOpenSession} />,
    );
    const panel = within(await screen.findByRole('region', { name: 'Repositories' }));
    await showAllRepositories();
    expect(await panel.findByRole('link', { name: /#71/ })).toBeVisible();
    expect(panel.getByText('acme/widgets')).toBeVisible();
    expect(panel.getByText(path)).toBeVisible();
    await userEvent.setup().click(panel.getByRole('button', { name: 'Local work' }));
    expect(onOpenSession).toHaveBeenCalledWith('s2');
  });

  it('opens each linked worktree under its own same-name checkout', async () => {
    const repositories = ['acme', 'other'].map((owner) => ({
      name: 'widgets',
      path: '/work/' + owner + '/widgets',
    }));
    const members = repositories.map((repo, i) =>
      session({
        id: 's' + (i + 1),
        title: 'Work ' + i,
        projectId: 'p1',
        cwd: '/trees/' + i + '/fix/src',
        repository: { ...repo, worktree: 'fix' },
      }),
    );
    installBridge({
      'projects.get': () => heldPlan({ repositories }),
      'sessions.list': () => members,
    });
    const onOpenSession = vi.fn();
    renderWithQueries(
      <ProjectView projectId="p1" sessions={members} onOpenSession={onOpenSession} />,
    );
    const panel = within(await screen.findByRole('region', { name: 'Repositories' }));
    const user = userEvent.setup();
    for (const [i, repo] of repositories.entries()) {
      const row = within(panel.getByTitle(repo.path));
      const button = row.getByRole('button');
      expect(button).toHaveTextContent(members[i]!.title);
      await user.click(button);
      expect(onOpenSession).toHaveBeenLastCalledWith(members[i]!.id);
    }
  });

  it('keeps same-name project checkouts visible when one has a pull request', async () => {
    show({
      'projects.get': () =>
        heldPlan({
          repositories: [
            { name: 'widgets', path: '/work/acme/widgets' },
            { name: 'widgets', path: '/work/other/widgets' },
          ],
        }),
      'sessions.list': () => sessions,
      'git.get': ({ sessionId }) => ({
        items: sessionId === 's1' ? [prItem(71)] : [],
        hosts: [],
        threads: [],
      }),
    });
    const panel = within(await screen.findByRole('region', { name: 'Repositories' }));
    expect(await panel.findByRole('link', { name: /#71/ })).toBeVisible();
    expect(panel.getByRole('button', { name: 'Pull requests' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(panel.getByText('/work/other/widgets')).toBeVisible();
  });

  it('offers only the sessions of the project in the assign menu', async () => {
    show({ 'projects.get': () => heldPlan() });
    const menu = await screen.findByRole('combobox', { name: 'Session of "Export command"' });
    expect(
      within(menu)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Nobody', 'Export API', 'Export (Sam)']);
  });

  it('shows a step that an agent added, after the daemon says that the project changed', async () => {
    let view = heldPlan();
    const { client } = show({ 'projects.get': () => view });
    await screen.findByText('Export command');
    view = heldPlan({
      steps: [...view.steps, projectStep({ id: 'st3', title: 'Release notes' })],
    });
    act(() => invalidateTopic(client, 'projects'));
    expect(await screen.findByText('Release notes')).toBeInTheDocument();
  });

  it('sends an edit of the summary as one summary change', async () => {
    const changePlan = vi.fn((): PlanChangeResult => ({ applied: true, skipped: [] }));
    const { user } = show({ 'projects.get': () => heldPlan(), 'projects.changePlan': changePlan });
    await user.click(await screen.findByRole('button', { name: 'Edit the summary' }));
    const field = screen.getByRole('textbox', { name: 'Summary' });
    expect(field).toHaveValue('Export a session to one JSON file.');
    await user.clear(field);
    await user.type(field, 'Export and import.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(changePlan).toHaveBeenCalledWith({
      projectId: 'p1',
      changes: [{ kind: 'summary', text: 'Export and import.' }],
    });
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Summary' })).not.toBeInTheDocument(),
    );
  });

  it('keeps the summary editor open with the error of a refused save', async () => {
    const { user } = show({
      'projects.get': () => heldPlan(),
      'projects.changePlan': () => {
        throw new Error('the project is archived');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Edit the summary' }));
    await user.type(screen.getByRole('textbox', { name: 'Summary' }), ' More.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const editor = screen.getByRole('textbox', { name: 'Summary' }).closest('form')!;
    expect(await within(editor).findByRole('alert')).toHaveTextContent('the project is archived');
    expect(screen.getByRole('textbox', { name: 'Summary' })).toHaveValue(
      'Export a session to one JSON file. More.',
    );
  });

  it('keeps the summary editor open with edits typed while the save ran', async () => {
    let finish: () => void = () => {};
    const { user } = show({
      'projects.get': () => heldPlan(),
      'projects.changePlan': () =>
        new Promise<PlanChangeResult>(
          (resolve) => (finish = () => resolve({ applied: true, skipped: [] })),
        ),
    });
    await user.click(await screen.findByRole('button', { name: 'Edit the summary' }));
    const field = screen.getByRole('textbox', { name: 'Summary' });
    await user.type(field, ' More.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.type(field, ' Even more.');
    await act(async () => finish());
    expect(screen.getByRole('textbox', { name: 'Summary' })).toHaveValue(
      'Export a session to one JSON file. More. Even more.',
    );
  });

  it('takes the next plan edit only after the changed plan is read again', async () => {
    let reads = 0;
    let finish: () => void = () => {};
    const { user } = show({
      'projects.get': () => {
        reads += 1;
        if (reads === 1) return heldPlan();
        return new Promise<ProjectData>((resolve) => (finish = () => resolve(heldPlan())));
      },
      'projects.changePlan': (): PlanChangeResult => ({ applied: true, skipped: [] }),
    });
    await user.type(await screen.findByRole('textbox', { name: 'New step' }), 'A{Enter}');
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByRole('button', { name: 'Remove "Export command"' })).toBeDisabled();
    await act(async () => finish());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove "Export command"' })).toBeEnabled(),
    );
  });

  it('opens the stop dialog for a change that touches a held step, and confirms it with a reason', async () => {
    const confirmChange = vi.fn((): PlanChangeResult => ({ applied: true, skipped: [] }));
    const { user } = show({
      'projects.get': () => heldPlan(),
      'projects.changePlan': () => stopped,
      'projects.confirmChange': confirmChange,
    });
    await user.click(await screen.findByRole('button', { name: 'Remove "Export command"' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(
        'Step "Export command" is held by Export (Sam). It is doing: 2 of 3 phases done.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Remove the step "Export command"')).toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Scope cut');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(confirmChange).toHaveBeenCalledWith({ changeId: 'c1', reason: 'Scope cut' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps the dialog open with the new holder when a step got another session before the confirm', async () => {
    const confirmChange = vi.fn((): PlanChangeResult => ({
      applied: false,
      pending: pendingChange({
        id: 'c1',
        touches: [touch({ sessionId: 's1', sessionTitle: 'Export API', phasesDone: 0 })],
      }),
    }));
    const { user } = show({
      'projects.get': () => heldPlan(),
      'projects.changePlan': () => stopped,
      'projects.confirmChange': confirmChange,
    });
    await user.click(await screen.findByRole('button', { name: 'Remove "Export command"' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Scope cut');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(
      await within(dialog).findByText(
        'Step "Export command" is held by Export API. It is doing: 0 of 3 phases done.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/is held by Export \(Sam\)/)).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows the lines of a confirm that no longer applied as a notice', async () => {
    const { user } = show({
      'projects.get': () => heldPlan(),
      'projects.changePlan': () => stopped,
      'projects.confirmChange': () => ({
        applied: true,
        skipped: ['The step "Export command" is gone.'],
      }),
    });
    await user.click(await screen.findByRole('button', { name: 'Remove "Export command"' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Scope cut');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('The step "Export command" is gone.');
    await user.click(within(notice).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('drops a stopped change from the dialog', async () => {
    const dropChange = vi.fn(() => null);
    const { user } = show({
      'projects.get': () => heldPlan(),
      'projects.changePlan': () => stopped,
      'projects.dropChange': dropChange,
    });
    await user.click(await screen.findByRole('button', { name: 'Remove "Export command"' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Drop' }),
    );
    expect(dropChange).toHaveBeenCalledWith({ changeId: 'c1' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the error of a change that the daemon refused', async () => {
    const { user } = show({
      'projects.get': () => heldPlan(),
      'projects.changePlan': () => {
        throw new Error('the step is gone');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Remove "Export button"' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('the step is gone');
  });

  it('lists every pending change, also one that an agent asked, with Confirm and Drop', async () => {
    const confirmChange = vi.fn((): PlanChangeResult => ({ applied: true, skipped: [] }));
    const { user } = show({
      'projects.get': () =>
        heldPlan({
          pending: [
            pendingChange({
              id: 'c2',
              requestedBy: 's1',
              reason: 'The command moves to the next release',
            }),
          ],
        }),
      'projects.confirmChange': confirmChange,
    });
    const waiting = await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    expect(within(waiting).getByText('Asked by Export API')).toBeInTheDocument();
    expect(
      within(waiting).getByText(
        'Step "Export command" is held by Export (Sam). It is doing: 2 of 3 phases done.',
      ),
    ).toBeInTheDocument();
    await user.click(within(waiting).getByRole('button', { name: 'Confirm' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Agreed');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(confirmChange).toHaveBeenCalledWith({ changeId: 'c2', reason: 'Agreed' });
  });

  it('says so when the project cannot be read', async () => {
    show({
      'projects.get': () => {
        throw new Error('unknown project');
      },
    });
    expect(await screen.findByText('unknown project')).toBeInTheDocument();
  });
});

it('tracks live Git states for project phase links even when another session owns the item', async () => {
  const pr = prItem(71, { pullRequest: pullRequestDetail({ state: 'draft' }) });
  const issue = issueItem(73, {
    issue: issueDetail({ state: 'closed', stateReason: 'completed' }),
  });
  const links = [pr, issue].map(({ url, number, kind }) => ({ url, number, kind }));
  const { client } = show({
    'projects.get': () => heldPlan({ steps: [projectStep({ id: 'git', sessionId: 's2', links })] }),
    'git.get': ({ sessionId }) => ({
      items: sessionId === 's1' ? structuredClone([pr, issue]) : [],
      hosts: [],
      threads: [],
    }),
  });
  const plan = within(await screen.findByRole('region', { name: 'Plan' }));
  await waitFor(() =>
    expect(plan.getByRole('link', { name: /#71/ })).toHaveAttribute('data-pr-state', 'draft'),
  );
  expect(plan.getByRole('link', { name: /#73/ })).toHaveAttribute('data-pr-state', 'completed');
  pr.pullRequest = pullRequestDetail({ state: 'merged' });
  act(() => invalidateTopic(client, 'git', 's1'));
  await waitFor(() =>
    expect(plan.getByRole('link', { name: /#71/ })).toHaveAttribute('data-pr-state', 'merged'),
  );
});
