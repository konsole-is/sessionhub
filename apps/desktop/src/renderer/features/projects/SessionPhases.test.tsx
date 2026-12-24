import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  emptyProjectDesign,
  type Phase,
  type ProjectStep,
  type ProjectView,
} from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { projectStep, projectView, session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SessionPhases } from './SessionPhases.tsx';

const format = projectStep({ id: 'format', title: 'File format', sessionId: 's2', state: 'done' });
const button = projectStep({
  id: 'button',
  title: 'Export button',
  sessionId: 's1',
  state: 'doing',
});
const notes = projectStep({ id: 'notes', title: 'Release notes' });
const guide = projectStep({ id: 'guide', title: 'Write the guide', sessionId: 's1' });

const drawButton: Phase = { title: 'Draw the button', state: 'done', stepId: 'button' };
const outline: Phase = { title: 'Outline the guide', state: 'next', stepId: 'guide' };
const loose: Phase = { title: 'Fix a flaky test', state: 'done' };

const withSteps = (...steps: ProjectStep[]) => projectView({ steps });
const plan = withSteps(format, button, notes, guide);

function setup(
  phases: Phase[],
  {
    view = plan,
    projectId = 'p1',
    onOpenProject,
  }: {
    view?: ProjectView | Error;
    projectId?: string | null | undefined;
    onOpenProject?: (id: string) => void;
  } = {},
) {
  installBridge({
    'projects.get': () => {
      if (view instanceof Error) throw view;
      return view;
    },
    'sessions.list': () => [session(), session({ id: 's2', title: 'Export CLI' })],
  });
  const element = (reported: Phase[]) => (
    <SessionPhases
      session={session({ projectId })}
      phases={reported}
      onOpenProject={onOpenProject}
    />
  );
  const result = renderWithQueries(element(phases));
  return { ...result, report: (next: Phase[]) => result.rerender(element(next)) };
}

const area = () => screen.findByRole('region', { name: 'This session in the project' });
const track = () => screen.findByRole('group', { name: 'Steps of the project' });
const stopNames = async () =>
  [...(await track()).children].map((stop) => stop.getAttribute('aria-label'));
const own = async (title: string) =>
  within(await track()).getByRole('button', { name: new RegExp(title) });
const row = (title: string) => screen.getByText(title).closest('li')!;

describe('SessionPhases', () => {
  it('shows only the phases for a session outside a project, or from an older daemon', () => {
    const { projectId: _, ...older } = session();
    installBridge({});
    for (const item of [session({ projectId: null }), older]) {
      const { unmount } = renderWithQueries(<SessionPhases session={item} phases={[loose]} />);
      expect(screen.getByText('Fix a flaky test')).toBeVisible();
      expect(screen.queryByText('Loading the project plan…')).toBeNull();
      expect(screen.queryByRole('region')).toBeNull();
      unmount();
    }
  });

  it('keeps the phases in view while the project loads and when it does not load', async () => {
    setup([loose], { view: new Error('The project is gone.') });
    expect(screen.getByText('Loading the project plan…')).toBeVisible();
    expect(screen.getByText('Fix a flaky test')).toBeVisible();
    expect(await screen.findByRole('alert')).toHaveTextContent('The project is gone.');
    expect(screen.getByText('Fix a flaky test')).toBeVisible();
  });

  it('has a stop for each step, with its state and the session that does it', async () => {
    setup([drawButton]);
    await waitFor(async () =>
      expect(await stopNames()).toEqual([
        'Step 1, File format, Done, Export CLI',
        'Step 2, Export button, Doing, This session',
        'Step 3, Release notes, Next, No session',
        'Step 4, Write the guide, Next, This session',
      ]),
    );
    expect(within(await track()).getAllByRole('button')).toHaveLength(2);
  });

  it('puts the steps in the order of the project phases, and the ones in no phase last', async () => {
    const links = { sectionIds: [], decisionIds: [], files: [] };
    const phases = [
      { id: 'docs', title: 'Docs', stepIds: ['notes', 'guide'], links },
      { id: 'build', title: 'Build', stepIds: ['button'], links },
    ];
    setup([], { view: { ...plan, design: { ...emptyProjectDesign(), phases } } });
    expect((await stopNames()).map((name) => name!.split(', ')[1])).toEqual([
      'Release notes',
      'Write the guide',
      'Export button',
      'File format',
    ]);
    expect(await area()).toHaveTextContent('Build, phase 2 of 2');
  });

  it('counts a step as its own when the session only reported work for it', async () => {
    const phase: Phase = {
      title: 'Small fixes',
      state: 'doing',
      items: [{ title: 'Add a note', state: 'doing', stepId: 'notes' }],
    };
    setup([phase]);
    expect(await own('Release notes')).toBeVisible();
  });

  it('names the new session of a step after a move, also while the old session reports it', async () => {
    setup([{ title: 'Old work', state: 'done', stepId: 'format' }, drawButton]);
    await waitFor(async () =>
      expect((await stopNames())[0]).toBe('Step 1, File format, Done, Export CLI'),
    );
    expect(within(await track()).queryByRole('button', { name: /File format/ })).toBeNull();
  });

  it.each([
    { case: 'one that waits', states: ['doing', 'waiting', 'next'], named: 'B' },
    { case: 'one that runs', states: ['done', 'next', 'doing'], named: 'C' },
    { case: 'the next one', states: ['done', 'next', 'next'], named: 'B' },
    { case: 'the last one when all are done', states: ['done', 'done', 'done'], named: 'C' },
  ] as const)('names the step that the session is at: $case', async ({ states, named }) => {
    const steps = states.map((state, index) =>
      projectStep({ id: `${index}`, title: `Part ${'ABC'[index]}`, state, sessionId: 's1' }),
    );
    setup([], { view: withSteps(...steps) });
    expect(await area()).toHaveTextContent(`Part ${named}`);
  });

  it('names the step under the focus, and the current one again after it', async () => {
    setup([drawButton]);
    const user = userEvent.setup();
    const here = await own('Export button');
    await user.click(await screen.findByText('Draw the button'));
    here.focus();
    await user.keyboard('{ArrowRight}');
    expect(await area()).toHaveTextContent('Release notes');
    expect(await area()).toHaveTextContent('No session');
    await user.keyboard('{ArrowLeft}');
    expect(here).toHaveFocus();
    await user.tab();
    expect(await area()).not.toHaveTextContent('Release notes');
    expect(await area()).toHaveTextContent('Export button');
  });

  it('names the step under the focus again when the pointer leaves another step', async () => {
    setup([drawButton]);
    const user = userEvent.setup();
    const guideStop = await own('Write the guide');
    act(() => guideStop.focus());
    await user.hover(within(await track()).getByRole('img', { name: /Release notes/ }));
    expect(await area()).toHaveTextContent('Release notes');
    await user.unhover(await track());
    expect(await area()).toHaveTextContent('Write the guide');
  });

  it('dims the work for other steps after a click on a step, until the next click', async () => {
    setup([drawButton, outline, loose]);
    const user = userEvent.setup();
    const stop = await own('Export button');
    await user.click(stop);
    expect(stop).toHaveAttribute('aria-pressed', 'true');
    expect(row('Draw the button')).not.toHaveAttribute('data-dimmed');
    expect(row('Outline the guide')).toHaveAttribute('data-dimmed');
    expect(row('Fix a flaky test')).toHaveAttribute('data-dimmed');
    await user.click(stop);
    expect(row('Outline the guide')).not.toHaveAttribute('data-dimmed');
  });

  it('dims single items when one phase works on several steps', async () => {
    const mixed: Phase = {
      title: 'Build the export',
      state: 'doing',
      stepId: 'button',
      items: [
        { title: 'Wire the click', state: 'doing' },
        { title: 'Describe the button', state: 'next', stepId: 'guide' },
      ],
    };
    setup([mixed]);
    const user = userEvent.setup();
    await user.click(await own('Write the guide'));
    expect(row('Build the export')).not.toHaveAttribute('data-dimmed');
    expect(row('Wire the click')).toHaveAttribute('data-dimmed');
    expect(row('Describe the button')).not.toHaveAttribute('data-dimmed');
  });

  it('dims nothing once the session no longer works on the clicked step', async () => {
    const onNotes: Phase = { title: 'Collect the notes', state: 'doing', stepId: 'notes' };
    const { report } = setup([onNotes, loose]);
    await userEvent.setup().click(await own('Release notes'));
    expect(row('Fix a flaky test')).toHaveAttribute('data-dimmed');
    report([loose]);
    expect(row('Fix a flaky test')).not.toHaveAttribute('data-dimmed');
  });

  it('puts the number of its step behind a phase, and none behind work for no step', async () => {
    const removed: Phase = { title: 'Old idea', state: 'next', stepId: 'gone' };
    setup([drawButton, outline, loose, removed]);
    await track();
    expect(row('Draw the button')).toHaveTextContent('Step 2');
    expect(row('Outline the guide')).toHaveTextContent('Step 4');
    expect(row('Fix a flaky test')).not.toHaveTextContent('Step');
    expect(row('Old idea')).not.toHaveTextContent('Step');
  });

  it('puts no numbers behind the phases when the session does one step', async () => {
    setup([drawButton], { view: withSteps(format, button, notes) });
    await track();
    expect(row('Draw the button')).not.toHaveTextContent('Step');
  });

  it('says when the session reported no phases', async () => {
    setup([]);
    expect(await track()).toBeVisible();
    expect(screen.getByText('This session reported no phases yet.')).toBeVisible();
  });

  it('says when the session does no step, and when the project has none', async () => {
    const { unmount } = setup([], { view: withSteps(format, notes) });
    expect(await area()).toHaveTextContent('This session works on no step of the project yet.');
    unmount();
    setup([], { view: withSteps() });
    expect(await area()).toHaveTextContent('The project has no steps yet.');
  });

  it('opens the project from its name', async () => {
    const onOpenProject = vi.fn();
    setup([], { onOpenProject });
    await userEvent.setup().click(await screen.findByRole('button', { name: plan.project.name }));
    expect(onOpenProject).toHaveBeenCalledWith('p1');
  });
});
