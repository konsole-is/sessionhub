import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  defaultConfig,
  emptyProjectDesign,
  type ProjectAutopilot,
  type ProjectView as ProjectData,
} from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { pendingChange, projectStep, projectView, touch } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { useStarts } from '../launcher/starts.ts';
import { Autopilot } from './Autopilot.tsx';
import { ProjectView } from './ProjectView.tsx';

const settings: ProjectAutopilot = { enabled: false, limit: 2, prompt: null, failures: [] };
const widgets = { name: 'widgets', path: '/work/widgets' };
const docs = projectStep({ id: 'docs', title: 'Docs' });

function Page() {
  const starts = useStarts();
  return <ProjectView projectId="p1" sessions={[]} starts={starts} onOpenSession={vi.fn()} />;
}

function show(
  patch: Partial<ProjectData> = {},
  handlers: Parameters<typeof installBridge>[0] = {},
  older = false,
) {
  let view = projectView({ steps: [docs], repositories: [widgets], autopilot: settings, ...patch });
  const { request } = installBridge({
    'config.get': () => ({ ...defaultConfig(), autopilotPrompt: 'Run tests.' }),
    'projects.get': () => view,
    'projects.setAutopilot': ({ enabled, limit, prompt, decisionMode }) => {
      view = { ...view, autopilot: { enabled, limit, prompt, decisionMode, failures: [] } };
      return view;
    },
    'projects.changePlan': () => ({ applied: true, skipped: [] }),
    ...handlers,
  });
  if (older)
    window.sessionhub!.daemonInfo = async () => ({
      app: '1',
      daemon: '0',
      features: ['start-steps'],
    });
  const { client } = renderWithQueries(<Page />);
  return { client, request, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole('button', { name });
const options = () => screen.findByRole('button', { name: 'Autopilot settings' });
const dependencies = () => screen.findByRole('button', { name: 'Dependencies for "Docs"' });

describe('Project autopilot', () => {
  it('keeps the saved mode when paused before the daemon answers the feature check', async () => {
    const autopilot: ProjectAutopilot = { ...settings, enabled: true, decisionMode: 'autonomous' };
    const view = projectView({ autopilot });
    const { request } = installBridge({
      'config.get': defaultConfig,
      'projects.setAutopilot': () => view,
    });
    window.sessionhub!.daemonInfo = () => new Promise(() => {});
    renderWithQueries(
      <Autopilot
        view={view}
        settings={autopilot}
        open={false}
        onToggle={vi.fn()}
        showStep={vi.fn()}
      />,
    );
    await userEvent.setup().click(button('Pause autopilot'));
    expect(request).toHaveBeenCalledWith(
      'projects.setAutopilot',
      expect.objectContaining({ enabled: false, decisionMode: 'autonomous' }),
    );
  });

  it('defaults to Manual and preserves the saved mode when pausing with unsaved edits', async () => {
    const { user, request } = show();
    await user.click(await options());
    const mode = screen.getByRole('combobox', { name: 'Project decisions' });
    expect(mode).toHaveValue('manual');
    await user.selectOptions(mode, 'delegated');
    await user.click(button('Save changes'));
    await user.click(button('Start autopilot'));
    expect(request).toHaveBeenCalledWith(
      'projects.setAutopilot',
      expect.objectContaining({ enabled: true, decisionMode: 'delegated' }),
    );
    await user.selectOptions(mode, 'autonomous');
    await user.click(button('Pause autopilot'));
    expect(request).toHaveBeenCalledWith(
      'projects.setAutopilot',
      expect.objectContaining({ enabled: false, decisionMode: 'delegated' }),
    );
    await user.click(button('Save changes'));
    expect(request).toHaveBeenCalledWith(
      'projects.setAutopilot',
      expect.objectContaining({ enabled: false, decisionMode: 'autonomous' }),
    );
  });

  it('starts and pauses for this project without taking away manual starts', async () => {
    const { user, request } = show();
    const plan = within(await screen.findByRole('region', { name: 'Plan' }));
    await user.click(await plan.findByRole('button', { name: 'Start autopilot' }));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: true,
      limit: 2,
      prompt: null,
    });
    expect(plan.getByRole('button', { name: 'Start next: Docs' })).toBeEnabled();
    await user.click(await plan.findByRole('button', { name: 'Pause autopilot' }));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: false,
      limit: 2,
      prompt: null,
    });
    expect(await plan.findByRole('button', { name: 'Start autopilot' })).toBeEnabled();
    expect(request).not.toHaveBeenCalledWith('sessions.create', expect.anything());
  });

  it('saves a positive whole limit and project prompt while paused', async () => {
    const { user, request } = show();
    await user.click(await options());
    const limit = screen.getByRole('spinbutton', { name: 'Active session limit' });
    expect(limit).toHaveValue(2);
    await user.clear(limit);
    await user.type(limit, '0');
    expect(button('Save changes')).toBeDisabled();
    await user.clear(limit);
    await user.type(limit, '1.5');
    expect(button('Save changes')).toBeDisabled();
    await user.clear(limit);
    await user.type(limit, '3');
    await user.click(screen.getByRole('checkbox', { name: 'Use default' }));
    await user.type(screen.getByRole('textbox', { name: 'Project prompt' }), 'Write docs.');
    await user.click(button('Save changes'));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: false,
      limit: 3,
      prompt: 'Write docs.',
    });
    await user.click(button('Start autopilot'));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: true,
      limit: 3,
      prompt: 'Write docs.',
    });
  });

  it('keeps an empty override until the owner restores the current default', async () => {
    const { user, request, client } = show({ autopilot: { ...settings, prompt: 'Write docs.' } });
    await user.click(await options());
    const field = screen.getByRole('textbox', { name: 'Project prompt' });
    expect(field).toHaveValue('Write docs.');
    await user.clear(field);
    await user.click(button('Save changes'));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: false,
      limit: 2,
      prompt: '',
    });
    act(() => {
      client.setQueryData(keys.config, { ...defaultConfig(), autopilotPrompt: 'Another default.' });
    });
    expect(screen.getByRole('textbox', { name: 'Project prompt' })).toHaveValue('');
    await user.click(screen.getByRole('checkbox', { name: 'Use default' }));
    await user.click(button('Save changes'));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: false,
      limit: 2,
      prompt: null,
    });
    expect(screen.getByRole('textbox', { name: 'Default prompt' })).toHaveValue('Another default.');
    act(() => {
      client.setQueryData(keys.config, {
        ...defaultConfig(),
        autopilotPrompt: 'New instructions.',
      });
    });
    expect(await screen.findByDisplayValue('New instructions.')).toBeVisible();
  });

  it('can pause immediately without saving an unfinished edit', async () => {
    const { user, request } = show({ autopilot: { ...settings, enabled: true, prompt: '' } });
    await user.click(await options());
    await user.clear(screen.getByRole('spinbutton', { name: 'Active session limit' }));
    await user.click(button('Pause autopilot'));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: false,
      limit: 2,
      prompt: '',
    });
  });

  it('keeps unsaved project instructions while the owner looks at the default', async () => {
    const { user } = show();
    await user.click(await options());
    const inherit = screen.getByRole('checkbox', { name: 'Use default' });
    await user.click(inherit);
    await user.type(screen.getByRole('textbox', { name: 'Project prompt' }), 'Draft text.');
    await user.click(inherit);
    expect(screen.getByRole('textbox', { name: 'Default prompt' })).toHaveValue('Run tests.');
    await user.click(inherit);
    expect(screen.getByRole('textbox', { name: 'Project prompt' })).toHaveValue('Draft text.');
  });

  it('keeps a refused edit so the owner can correct it', async () => {
    const { user } = show(
      {},
      {
        'projects.setAutopilot': () => {
          throw new Error('Try again.');
        },
      },
    );
    await user.click(await options());
    await user.click(screen.getByRole('checkbox', { name: 'Use default' }));
    const field = screen.getByRole('textbox', { name: 'Project prompt' });
    await user.type(field, 'Review it.');
    await user.click(button('Save changes'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again.');
    expect(field).toHaveValue('Review it.');
    expect(button('Save changes')).toBeEnabled();
  });

  it('makes retry explicit when saving while enabled even before a failure arrives', async () => {
    const { user, request } = show({ autopilot: { ...settings, enabled: true } });
    await user.click(await options());
    await user.click(screen.getByRole('checkbox', { name: 'Use default' }));
    await user.click(button('Save and retry failed starts'));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: true,
      limit: 2,
      prompt: '',
    });
  });

  it('names the failed steps and retries only when asked', async () => {
    const { user, request } = show({
      steps: [docs, projectStep({ id: 'tour', title: 'Tour' })],
      autopilot: {
        ...settings,
        enabled: true,
        failures: [{ stepIds: ['docs', 'tour'], message: 'Disk full.' }],
      },
    });
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Docs');
    expect(failure).toHaveTextContent('Tour');
    expect(failure).toHaveTextContent('Disk full.');
    expect(request).not.toHaveBeenCalledWith('projects.setAutopilot', expect.anything());
    await user.click(button('Retry failed starts'));
    expect(request).toHaveBeenCalledWith('projects.setAutopilot', {
      projectId: 'p1',
      enabled: true,
      limit: 2,
      prompt: null,
    });
  });

  it('offers to retry only the steps still free after a grouped launch fails', async () => {
    const autopilot = {
      ...settings,
      enabled: true,
      failures: [{ stepIds: ['removed', 'docs', 'tour'], message: 'Disk full.' }],
    };
    const tour = projectStep({ id: 'tour', title: 'Tour', sessionId: 's1' });
    const { client } = show({ steps: [docs, tour], autopilot });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^Docs did not start\. Disk full\.$/,
    );
    expect(button('Retry failed starts')).toBeEnabled();
    act(() => {
      client.setQueryData(keys.project('p1'), projectView({ steps: [tour], autopilot }));
    });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Retry failed starts' })).toBeNull();
  });

  it('keeps manual starts available without the daemon capability', async () => {
    show({}, {}, true);
    expect(await screen.findByRole('button', { name: 'Start next: Docs' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /autopilot/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /dependencies/i })).toBeNull();
  });
});

describe('Step dependencies', () => {
  it('points to missing declarations even inside closed phases', async () => {
    const links = { sectionIds: [], decisionIds: [], files: [] };
    const { user } = show({
      autopilot: { ...settings, enabled: true },
      design: {
        ...emptyProjectDesign(),
        phases: [
          { id: 'api', title: 'API', stepIds: [], links },
          { id: 'guide', title: 'Guide', stepIds: ['docs'], links },
        ],
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Review dependencies for "Docs"' }));
    expect(await dependencies()).toBeVisible();
  });

  it('confirms independence explicitly for the only checkout', async () => {
    const { user, request } = show();
    await user.click(await options());
    await user.click(await dependencies());
    expect(screen.getByText('No prerequisites')).toBeVisible();
    expect(request).not.toHaveBeenCalledWith('projects.changePlan', expect.anything());
    await user.click(button('Confirm dependencies'));
    expect(request).toHaveBeenCalledWith('projects.changePlan', {
      projectId: 'p1',
      changes: [{ kind: 'declare', stepId: 'docs', waitsFor: [], repository: widgets.path }],
    });
  });

  it('keeps focus on Confirm during a save and ignores a second press', async () => {
    const save = Promise.withResolvers<{ applied: true; skipped: [] }>();
    const change = vi.fn(() => save.promise);
    const { user } = show(
      { autopilot: { ...settings, enabled: true } },
      { 'projects.changePlan': change },
    );
    const toggle = await dependencies();
    await user.click(toggle);
    const confirm = button('Confirm dependencies');
    await user.click(confirm);
    await new Promise(requestAnimationFrame);
    expect(confirm).toHaveFocus();
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Enter}');
    expect(change).toHaveBeenCalledTimes(1);
    save.resolve({ applied: true, skipped: [] });
    await waitFor(() => expect(toggle).toHaveFocus());
  });

  it('returns focus to the same toggle when the plan saves the first repository', async () => {
    let updated = false;
    const { user } = show(
      {},
      {
        'projects.get': () =>
          projectView({
            autopilot: { ...settings, enabled: true },
            repositories: [widgets],
            steps: updated
              ? [{ ...docs, dependenciesDeclared: true, repository: widgets.path }]
              : [docs],
          }),
        'projects.changePlan': () => {
          updated = true;
          return { applied: true, skipped: [] };
        },
      },
    );
    const toggle = await dependencies();
    await user.click(toggle);
    await user.click(button('Confirm dependencies'));
    await screen.findByText(/Confirmed · widgets/);
    await waitFor(() => expect(toggle).toHaveFocus());
  });

  it('requires a new review if another session changes the waits during confirmation', async () => {
    const autopilot = { ...settings, enabled: true };
    const { user, client } = show({ autopilot });
    const toggle = await dependencies();
    await user.click(toggle);
    await user.tab();
    expect(screen.getByRole('combobox', { name: 'Repository' })).toHaveFocus();
    expect(button('Confirm dependencies')).toBeEnabled();
    act(() => {
      client.setQueryData(
        keys.project('p1'),
        projectView({
          autopilot,
          repositories: [widgets],
          steps: [
            projectStep({ id: 'api', title: 'API' }),
            { ...docs, waits: [{ on: 'api', by: null, reason: 'Fields' }] },
          ],
        }),
      );
    });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'false'));
    expect(toggle).toHaveFocus();
    await user.click(toggle);
    const panel = within(screen.getByRole('group', { name: 'Dependencies for "Docs"' }));
    expect(panel.getByText('API')).toBeVisible();
    expect(button('Confirm dependencies')).toBeEnabled();
  });

  it('returns focus from Confirm when another session changes the repository', async () => {
    const autopilot = { ...settings, enabled: true };
    const { user, client } = show({ autopilot });
    const toggle = await dependencies();
    await user.click(toggle);
    await user.tab();
    await user.tab();
    expect(button('Confirm dependencies')).toHaveFocus();
    act(() => {
      client.setQueryData(
        keys.project('p1'),
        projectView({
          autopilot,
          repositories: [widgets],
          steps: [{ ...docs, repository: widgets.path }],
        }),
      );
    });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'false'));
    expect(toggle).toHaveFocus();
  });

  it('leaves focus with the approval when a session holds the step', async () => {
    const view = projectView({
      steps: [{ ...docs, sessionId: 's2' }],
      autopilot: { ...settings, enabled: true },
      repositories: [widgets],
    });
    const refresh = Promise.withResolvers<ProjectData>();
    let editing = false;
    const { user, client } = show(
      {},
      {
        'projects.get': () => (editing ? refresh.promise : view),
        'projects.changePlan': ({ changes }) => {
          editing = true;
          return {
            applied: false,
            pending: pendingChange({
              changes,
              touches: [touch({ stepId: 'docs', stepTitle: 'Docs' })],
            }),
          };
        },
      },
    );
    await user.click(await dependencies());
    await user.click(button('Confirm dependencies'));
    const reason = await screen.findByRole('textbox', { name: 'Reason' });
    expect(reason).toHaveFocus();
    const updated = { ...view, steps: [{ ...view.steps[0]!, repository: widgets.path }] };
    act(() => {
      client.setQueryData(keys.project('p1'), updated);
    });
    await waitFor(() =>
      expect(button('Dependencies for "Docs"')).toHaveAttribute('aria-expanded', 'false'),
    );
    expect(reason).toHaveFocus();
    refresh.resolve(updated);
    await waitFor(() => expect(client.isFetching({ queryKey: keys.project('p1') })).toBe(0));
    expect(reason).toHaveFocus();
  });

  it('confirms every wait, including finished steps, with the exact chosen checkout', async () => {
    const { user, request } = show({
      autopilot: { ...settings, enabled: true },
      repositories: [widgets, { name: 'widgets', path: '/site/widgets' }],
      steps: [
        projectStep({ id: 'spec', title: 'File format', state: 'done' }),
        projectStep({ id: 'cli', title: 'Command' }),
        {
          ...docs,
          waits: [
            { on: 'spec', by: null, reason: 'Fields' },
            { on: 'cli', by: null, reason: 'Examples' },
          ],
        },
      ],
    });
    await user.click(await dependencies());
    const panel = within(screen.getByRole('group', { name: 'Dependencies for "Docs"' }));
    expect(panel.getByText(/File format/)).toBeVisible();
    expect(panel.getByText(/Command/)).toBeVisible();
    const repository = panel.getByRole('combobox', { name: 'Repository' });
    expect(repository).toHaveValue('');
    expect(button('Confirm dependencies')).toBeDisabled();
    await user.selectOptions(repository, '/site/widgets');
    await user.click(button('Confirm dependencies'));
    expect(request).toHaveBeenCalledWith('projects.changePlan', {
      projectId: 'p1',
      changes: [
        { kind: 'declare', stepId: 'docs', waitsFor: ['spec', 'cli'], repository: '/site/widgets' },
      ],
    });
  });

  it('requires a new choice after a repository disappears even if only one remains', async () => {
    const { user, request } = show({
      autopilot: { ...settings, enabled: true },
      steps: [{ ...docs, dependenciesDeclared: true, repository: '/old/widgets' }],
    });
    await user.click(await dependencies());
    expect(screen.getByText(/\/old\/widgets/)).toBeVisible();
    expect(button('Confirm dependencies')).toBeDisabled();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Repository' }), widgets.path);
    await user.click(button('Confirm dependencies'));
    expect(request).toHaveBeenCalledWith('projects.changePlan', {
      projectId: 'p1',
      changes: [{ kind: 'declare', stepId: 'docs', waitsFor: [], repository: widgets.path }],
    });
  });

  it('explains why a project with no repository cannot start steps', async () => {
    const { user } = show({ repositories: [] });
    await user.click(await options());
    expect(screen.getByText(/add a session with a repository/i)).toBeVisible();
  });
});
