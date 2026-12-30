import { useState } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  defaultConfig,
  emptyProjectDesign,
  type ProjectStep,
  type ProjectView,
  type StepWait,
} from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { projectStep, projectView, session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { useStarts } from '../launcher/starts.ts';
import { StartablePlan } from './PlanStart.tsx';

const links = { sectionIds: [], decisionIds: [], files: [] };
const wait = (on: string, reason: string, by: string | null = 's1'): { waits: StepWait[] } => ({
  waits: [{ on, reason, by }],
});

const sessions = [
  session({
    id: 's1',
    title: 'Parser session',
    projectId: 'p1',
    createdAt: 1,
    repository: { name: 'widgets', path: '/work/widgets', worktree: null },
  }),
  session({
    id: 's2',
    title: 'Site session',
    projectId: 'p1',
    createdAt: 2,
    repository: { name: 'site', path: '/work/site', worktree: 'a1' },
  }),
];

const steps: ProjectStep[] = [
  projectStep({ id: 'parser', title: 'Parser', state: 'doing', sessionId: 's1' }),
  projectStep({ id: 'items', title: 'Items' }),
  projectStep({ id: 'tab', title: 'Tab', ...wait('items', 'It shows the items') }),
  projectStep({ id: 'docs', title: 'Docs' }),
  projectStep({ id: 'tour', title: 'Tour', ...wait('parser', 'It names the formats') }),
];

const plan = (patch: Partial<ProjectView> = {}) =>
  projectView({
    design: {
      ...emptyProjectDesign(),
      phases: [
        { id: 'build', title: 'Build', stepIds: ['parser'], links },
        { id: 'git', title: 'Git tab', stepIds: ['items', 'tab', 'docs'], links },
        { id: 'story', title: 'Story', stepIds: ['tour'], links },
      ],
    },
    steps,
    sessionIds: ['s1', 's2'],
    repositories: [
      { name: 'widgets', path: '/work/widgets' },
      { name: 'site', path: '/work/site' },
    ],
    ...patch,
  });

function show(
  view: ProjectView = plan(),
  handlers: NonNullable<Parameters<typeof installBridge>[0]> = {},
) {
  const { request } = installBridge({
    'config.get': () => defaultConfig(),
    'install.status': () => [],
    'sessions.create': () => new Promise(() => {}),
    ...handlers,
  });
  const onChange = vi.fn(async () => true);
  function Plan() {
    const starts = useStarts();
    const phaseChoices = useState(
      new Map([
        ['git', true],
        ['story', true],
      ]),
    );
    return (
      <StartablePlan
        view={view}
        sessions={sessions}
        starts={starts}
        phaseChoices={phaseChoices}
        onChange={onChange}
        onOpenSession={vi.fn()}
      />
    );
  }
  renderWithQueries(<Plan />);
  const created = () =>
    request.mock.calls
      .filter(([method]) => method === 'sessions.create')
      .map(([, params]) => params);
  return { user: userEvent.setup(), onChange, created };
}

const startPhase = () => screen.findByRole('button', { name: 'Start work on "Git tab"' });

describe('StartablePlan', () => {
  it('starts one step at once, in the repository of the newest session', async () => {
    const { user, created } = show();
    await user.click(await screen.findByRole('button', { name: 'Start work on "Docs"' }));
    await waitFor(() =>
      expect(created()).toEqual([
        expect.objectContaining({ cwd: '/work/site', projectId: 'p1', stepIds: ['docs'] }),
      ]),
    );
    expect(created()[0]).not.toHaveProperty('ignoreWaits');
    expect(screen.getByRole('img', { name: 'Starting "Docs"' })).toBeVisible();
    // The other step of the phase stays open.
    expect(screen.getByRole('button', { name: 'Start work on "Items"' })).toBeEnabled();
  });

  it('starts the next ready step of the plan, never one that waits', async () => {
    const { user, created } = show(
      plan({
        steps: steps.map((step) => (step.id === 'items' ? { ...step, sessionId: 's2' } : step)),
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Start next: Docs' }));
    await waitFor(() => expect(created()).toMatchObject([{ stepIds: ['docs'] }]));
  });

  it('opens a phase with the recommendation selected, and starts one session on it', async () => {
    const { user, created } = show(
      plan({ recommended: [{ stepIds: ['items', 'tab'], reason: 'One change', by: 's1' }] }),
    );
    await user.click(await startPhase());
    const panel = screen.getByRole('dialog', { name: 'Start work on "Git tab"' });
    expect(panel).toHaveTextContent('Recommended: One change');
    const chosen = () =>
      within(panel)
        .getAllByRole('checkbox')
        .map((box) => (box as HTMLInputElement).checked);
    expect(chosen()).toEqual([true, true, false]);
    expect(created()).toEqual([]);
    await user.click(within(panel).getByRole('checkbox', { name: 'Docs' }));
    await user.click(within(panel).getByRole('button', { name: 'Start 3 steps' }));
    await waitFor(() => expect(created()).toMatchObject([{ stepIds: ['items', 'tab', 'docs'] }]));
    expect(created()[0]).not.toHaveProperty('ignoreWaits');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('selects the first recommendation in plan order that still has a step to start', async () => {
    const { user } = show(
      plan({
        steps: steps.map((step) => (step.id === 'items' ? { ...step, sessionId: 's2' } : step)),
        recommended: [
          { stepIds: ['docs'], reason: 'Alone', by: 's1' },
          { stepIds: ['items', 'tab'], reason: 'One change', by: 's1' },
        ],
      }),
    );
    await user.click(await startPhase());
    expect(screen.getByRole('dialog')).toHaveTextContent('Recommended: Alone');
    expect(screen.getByRole('checkbox', { name: 'Docs' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^Tab/ })).not.toBeChecked();
  });

  it('selects the first ready step without a recommendation', async () => {
    const { user } = show();
    await user.click(await startPhase());
    expect(screen.getByRole('checkbox', { name: 'Items' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^Tab/ })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Start' })).toHaveFocus();
  });

  it('starts a waiting step from the panel only as "Start anyway"', async () => {
    const { user, created } = show();
    await user.click(await startPhase());
    const panel = screen.getByRole('dialog');
    await user.click(within(panel).getByRole('checkbox', { name: 'Items' }));
    await user.click(within(panel).getByRole('checkbox', { name: /^Tab/ }));
    expect(panel).toHaveTextContent('Does not wait for: Items');
    await user.click(within(panel).getByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(created()).toMatchObject([{ stepIds: ['tab'], ignoreWaits: true }]));
  });

  it('starts with the repository and the agent that the owner picks', async () => {
    const { user, created } = show();
    await user.click(await startPhase());
    await user.selectOptions(screen.getByRole('combobox', { name: 'Repository' }), 'widgets');
    const agent = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Agent' });
    const other = agent.options[1]!.value;
    await user.selectOptions(agent, other);
    await user.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(created()).toMatchObject([{ cwd: '/work/widgets', agent: other }]));
  });

  it('closes the panel with Escape and gives the focus back', async () => {
    const { user } = show();
    const button = await startPhase();
    await user.click(button);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button).toHaveFocus();
  });

  it('says what a step waits for, without a start mark, and starts it anyway', async () => {
    const { user, created } = show();
    const anyway = await screen.findByRole('button', { name: 'Start "Tour" anyway' });
    expect(screen.queryByRole('button', { name: 'Start work on "Tour"' })).toBeNull();
    expect(anyway.closest('li')).toHaveTextContent('After Parser: It names the formats');
    await user.click(anyway);
    await waitFor(() =>
      expect(created()).toMatchObject([{ stepIds: ['tour'], ignoreWaits: true }]),
    );
  });

  it.each([
    ['a session holds', { sessionId: 's2' }, []],
    ['a session works on', { sessionId: 's2', state: 'doing' as const }, []],
    ['a session starts on', {}, ['tour']],
  ])('keeps the open wait of a step that %s, with no start', async (_, held, starting) => {
    const { user, onChange } = show(
      plan({
        steps: steps.map((step) => (step.id === 'tour' ? { ...step, ...held } : step)),
        starting,
      }),
    );
    await startPhase();
    expect(screen.getByText(/It names the formats/)).toHaveTextContent('After Parser');
    expect(screen.queryByRole('button', { name: 'Start "Tour" anyway' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Step actions for "Tour"' }));
    await user.click(
      screen.getByRole('button', { name: 'Remove the wait of "Tour" for "Parser"' }),
    );
    expect(onChange).toHaveBeenCalledWith([{ kind: 'unwait', stepId: 'tour', on: 'parser' }]);
  });

  it('shows no wait on a step that is done', async () => {
    show(plan({ steps: steps.map((s) => (s.id === 'tour' ? { ...s, state: 'done' } : s)) }));
    await startPhase();
    expect(screen.queryByText(/It names the formats/)).toBeNull();
  });

  it('names what a phase waits for when all its open steps wait, with a quiet way past it', async () => {
    const { user } = show();
    const waits = await screen.findByText('Waits for Build');
    expect(waits.closest('button')).toHaveTextContent('Story');
    expect(screen.queryByRole('button', { name: 'Start work on "Story"' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Start "Story" anyway' }));
    const panel = screen.getByRole('dialog', { name: 'Start work on "Story"' });
    expect(within(panel).getByRole('checkbox')).not.toBeChecked();
    expect(within(panel).getByRole('button', { name: 'Start' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('removes a wait from the step actions', async () => {
    const { user, onChange } = show();
    await user.click(screen.getByRole('button', { name: 'Step actions for "Tour"' }));
    await user.click(
      screen.getByRole('button', { name: 'Remove the wait of "Tour" for "Parser"' }),
    );
    expect(onChange).toHaveBeenCalledWith([{ kind: 'unwait', stepId: 'tour', on: 'parser' }]);
  });

  it('shows a step as starting when another app starts a session on it', async () => {
    show(plan({ starting: ['items'] }));
    expect(await screen.findByRole('button', { name: 'Start next: Docs' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'Starting "Items"' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start work on "Items"' })).toBeNull();
  });

  it('says why a start failed and offers the way past a wait that it did not know', async () => {
    const { user, created } = show(plan(), {
      'sessions.create': ({ ignoreWaits }: { ignoreWaits?: boolean }) => {
        if (ignoreWaits) return new Promise(() => {});
        throw Object.assign(new Error('"Docs" waits for "Items".'), { code: 'step_waits' });
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Start work on "Docs"' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('"Docs" did not start: "Docs" waits for "Items".');
    expect(screen.getByRole('button', { name: 'Start work on "Docs"' })).toBeVisible();
    await user.click(within(alert).getByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(created()).toHaveLength(2));
    expect(created()[1]).toMatchObject({ stepIds: ['docs'], ignoreWaits: true });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks about an agent that sessionhub cannot follow before it starts', async () => {
    const { user, created } = show(plan(), {
      'install.status': () => {
        throw new Error('no answer');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Start work on "Docs"' }));
    const dialog = await screen.findByRole('dialog', { name: /could not be checked/ });
    expect(created()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Start work on "Docs"' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Start work on "Docs"' }));
    await user.click(await screen.findByRole('button', { name: 'Start without setup' }));
    await waitFor(() => expect(created()).toHaveLength(1));
  });

  it('keeps both of two quick starts, and asks about each agent in turn', async () => {
    const { user, created } = show(plan(), {
      'install.status': async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        throw new Error('no answer');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Start work on "Docs"' }));
    await user.click(screen.getByRole('button', { name: 'Start work on "Items"' }));
    expect(screen.getByRole('img', { name: 'Starting "Docs"' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Starting "Items"' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Start without setup' }));
    await waitFor(() => expect(created()).toHaveLength(1));
    await user.click(await screen.findByRole('button', { name: 'Start without setup' }));
    await waitFor(() =>
      expect(created()).toMatchObject([{ stepIds: ['docs'] }, { stepIds: ['items'] }]),
    );
  });

  it('starts nothing for a project without a repository, and still shows the waits', async () => {
    show(plan({ repositories: [] }));
    expect(await screen.findByText(/It names the formats/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Start/ })).toBeNull();
  });
});
