import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emptyProjectDesign,
  type Phase,
  type ProjectStep,
  type ProjectView,
  type Session,
} from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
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
    others = [session({ id: 's2', title: 'Export CLI' })],
  }: {
    others?: Session[];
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
    'sessions.list': () => [session(), ...others],
  });
  return renderWithQueries(
    <SessionPhases
      session={session({ projectId })}
      phases={phases}
      onOpenProject={onOpenProject}
    />,
  );
}

const area = () => screen.findByRole('region', { name: 'This session in the project' });
const track = () => screen.findByRole('group', { name: 'Steps of the project' });
const stopNames = async () =>
  [...(await track()).children].map((stop) => stop.getAttribute('aria-label'));
const own = async (title: string) =>
  within(await track()).getByRole('button', { name: new RegExp(title) });
const row = (title: string) => screen.getByText(title).closest('li')!;

describe('SessionPhases', () => {
  let resize = () => {};
  beforeEach(() => {
    resize = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly resized: () => void;
        constructor(resized: () => void) {
          this.resized = resized;
          resize = resized;
        }
        observe() {
          this.resized();
        }
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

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
        'Step 1, File format, Done, Session Export CLI',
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
    expect(await own('Export button')).toHaveAccessibleName(
      'Step 3, Export button, Doing, This session, Build, phase 2 of 2',
    );
  });

  it('goes by the plan for the session of a step, also when an older report still names it', async () => {
    const reported: Phase[] = [
      { title: 'Moved work', state: 'done', stepId: 'format' },
      { title: 'Freed work', state: 'done', stepId: 'notes' },
    ];
    setup([...reported, drawButton]);
    await waitFor(async () =>
      expect(await stopNames()).toEqual([
        'Step 1, File format, Done, Session Export CLI',
        'Step 2, Export button, Doing, This session',
        'Step 3, Release notes, Next, No session',
        'Step 4, Write the guide, Next, This session',
      ]),
    );
    expect(within(await track()).getAllByRole('button')).toHaveLength(2);
    expect(row('Moved work')).not.toHaveTextContent('Step');
    expect(row('Freed work')).not.toHaveTextContent('Step');
  });

  describe('when the track is wider than the panel', () => {
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(20);
      // Each stop starts 100 px after the one before it.
      vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return 100 * [...this.parentElement!.children].indexOf(this);
      });
    });

    it('starts with the current step in the middle', async () => {
      setup([drawButton]);
      expect((await track()).scrollLeft).toBe(60);
    });

    it('keeps the step with the focus in the middle when the current step changes', async () => {
      const { client } = setup([drawButton]);
      const notesStop = within(await track()).getByRole('img', { name: /Release notes/ });
      act(() => notesStop.focus());
      const moved = withSteps(format, { ...button, state: 'done' }, notes, guide);
      act(() => client.setQueryData(keys.project('p1'), moved));
      await waitFor(async () =>
        expect(await own('Write the guide')).toHaveAttribute('aria-current'),
      );
      expect((await track()).scrollLeft).toBe(160);
    });

    it('keeps the step with the focus in the middle in a session that does no step', async () => {
      setup([], { view: withSteps(format, notes) });
      const free = await screen.findByRole('img', { name: /Release notes/ });
      act(() => free.focus());
      act(() => resize());
      expect((await track()).scrollLeft).toBe(60);
    });

    it('goes back to the step with the focus when another step becomes one of this session', async () => {
      const { client } = setup([drawButton]);
      const free = await screen.findByRole('img', { name: /Release notes/ });
      act(() => free.focus());
      const taken = withSteps({ ...format, sessionId: 's1' }, button, notes, guide);
      act(() => client.setQueryData(keys.project('p1'), taken));
      expect(await own('File format')).toBeVisible();
      expect((await track()).scrollLeft).toBe(160);
    });

    it('keeps the step with the focus in the middle when the steps change their order', async () => {
      const { client } = setup([drawButton]);
      const free = await screen.findByRole('img', { name: /Release notes/ });
      act(() => free.focus());
      const reordered = withSteps(format, button, guide, notes);
      act(() => client.setQueryData(keys.project('p1'), reordered));
      await screen.findByRole('img', { name: /^Step 4, Release notes/ });
      expect((await track()).scrollLeft).toBe(260);
    });
  });

  it('keeps the focus on a step when the plan gives it to this session or takes it away', async () => {
    const { client } = setup([drawButton]);
    const free = await screen.findByRole('img', { name: /Release notes/ });
    act(() => free.focus());
    const change = (sessionId: string | null) =>
      act(() =>
        client.setQueryData(
          keys.project('p1'),
          withSteps(format, button, { ...notes, sessionId }, guide),
        ),
      );
    change('s1');
    await waitFor(async () => expect(await own('Release notes')).toHaveFocus());
    change(null);
    await waitFor(() => expect(screen.getByRole('img', { name: /Release notes/ })).toHaveFocus());
  });

  it('moves the focus to the current step when the plan loses the step with the focus', async () => {
    const { client } = setup([drawButton]);
    const free = await screen.findByRole('img', { name: /Release notes/ });
    act(() => free.focus());
    act(() => client.setQueryData(keys.project('p1'), withSteps(format, button, guide)));
    await waitFor(async () => expect(await own('Export button')).toHaveFocus());
    await userEvent.setup().keyboard('{ArrowRight}');
    expect(await own('Write the guide')).toHaveFocus();
  });

  it('moves the focus to the project when the plan loses its last step, and leaves it there', async () => {
    const { client } = setup([], { view: withSteps(notes), onOpenProject: vi.fn() });
    const last = await screen.findByRole('img', { name: /Release notes/ });
    act(() => last.focus());
    act(() => client.setQueryData(keys.project('p1'), withSteps()));
    const name = screen.getByRole('button', { name: plan.project.name });
    await waitFor(() => expect(name).toHaveFocus());
    act(() => name.blur());
    act(() => client.setQueryData(keys.project('p1'), withSteps(guide)));
    expect(await own('Write the guide')).toBeVisible();
    expect(document.body).toHaveFocus();
  });

  it('leaves the focus alone when a plan change comes after it left the track', async () => {
    const { client } = setup([drawButton]);
    const user = userEvent.setup();
    const free = await screen.findByRole('img', { name: /Release notes/ });
    act(() => free.focus());
    await user.click(await screen.findByText('Draw the button'));
    expect(document.body).toHaveFocus();
    const taken = withSteps(format, button, { ...notes, sessionId: 's1' }, guide);
    act(() => client.setQueryData(keys.project('p1'), taken));
    expect(await own('Release notes')).toBeVisible();
    expect(document.body).toHaveFocus();
  });

  it('says that a step waits, for the owner only when it is a step of this session', async () => {
    const waiting = { state: 'waiting' } as const;
    setup([], { view: withSteps({ ...format, ...waiting }, { ...button, ...waiting }) });
    expect(await area()).toHaveTextContent('Waits for you');
    const other = await screen.findByRole('img', {
      name: 'Step 1, File format, Waiting, Session Export CLI',
    });
    await userEvent.setup().hover(other);
    expect(await area()).toHaveTextContent(/Waiting ·\s*Session\s*Export CLI/);
    expect(await area()).not.toHaveTextContent('Waits for you');
  });

  it('shows the title and the state of the session that does the step under the pointer', async () => {
    setup([drawButton], {
      others: [session({ id: 's2', title: 'Export CLI', state: 'needs_you' })],
    });
    await userEvent
      .setup()
      .hover(await screen.findByRole('img', { name: /File format, Done, Session Export CLI/ }));
    const here = within(await area());
    expect(here.getByText('Session')).toBeVisible();
    expect(here.getByText('Export CLI')).toBeVisible();
    expect(here.getByRole('img', { name: 'Needs you' })).toBeVisible();
  });

  it('gives the full title of the session on the dot of its step, for a title that the line cuts off', async () => {
    setup([drawButton]);
    expect(await screen.findByRole('img', { name: /File format, .*Export CLI/ })).toHaveAttribute(
      'title',
      'Export CLI',
    );
    expect(screen.getByRole('img', { name: /Release notes/ })).not.toHaveAttribute('title');
  });

  it('marks the session of a step as done when its agent said so', async () => {
    const done = { summary: 'Shipped.', delivered: [], leftOut: [], at: 1, clearedAt: null };
    setup([drawButton], {
      others: [session({ id: 's2', title: 'Export CLI', state: 'idle', done })],
    });
    await userEvent
      .setup()
      .hover(await screen.findByRole('img', { name: /File format, Done, Session Export CLI/ }));
    // The mark of the step says "Done" too.
    expect(within(await area()).getAllByRole('img', { name: 'Done' })).toHaveLength(2);
  });

  it('shows no title or state for a session that is not in the list', async () => {
    setup([drawButton], { others: [] });
    const other = await screen.findByRole('img', {
      name: 'Step 1, File format, Done, Another session',
    });
    await userEvent.setup().hover(other);
    const here = within(await area());
    expect(here.getByText('Another session')).toBeVisible();
    expect(here.queryByText('Session')).toBeNull();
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

  it('follows the arrow keys while the pointer rests on a step, until the pointer moves', async () => {
    setup([drawButton]);
    const user = userEvent.setup();
    const clicked = await own('Export button');
    await user.click(clicked);
    await user.keyboard('{ArrowRight}');
    expect(await area()).toHaveTextContent('Release notes');
    fireEvent.mouseMove(clicked);
    expect(await area()).toHaveTextContent('Export button');
    expect(await area()).not.toHaveTextContent('Release notes');
  });

  it('names the step under the focus after a key that moves no focus, also under a resting pointer', async () => {
    setup([drawButton]);
    const user = userEvent.setup();
    const here = await own('Export button');
    act(() => here.focus());
    await user.hover(within(await track()).getByRole('img', { name: /Release notes/ }));
    await user.keyboard('{Enter}');
    expect(here).toHaveAttribute('aria-pressed', 'true');
    expect(await area()).toHaveTextContent('Export button');
    expect(await area()).not.toHaveTextContent('Release notes');
  });

  it('names the current step again when the pointer leaves a step for an empty part of the track', async () => {
    setup([drawButton]);
    const user = userEvent.setup();
    const later = await own('Write the guide');
    await user.hover(later);
    expect(await area()).toHaveTextContent('Write the guide');
    // user-event does not say where the pointer goes, which React takes for a move off the page.
    fireEvent.mouseOut(later, { relatedTarget: await track() });
    expect(await area()).toHaveTextContent('Export button');
    expect(await area()).not.toHaveTextContent('Write the guide');
  });

  it('names the current step again after a click on another one, while the other work stays dimmed', async () => {
    setup([drawButton, loose]);
    const user = userEvent.setup();
    const later = await own('Write the guide');
    await user.click(later);
    await user.unhover(later);
    act(() => later.blur());
    expect(later).toHaveAttribute('aria-pressed', 'true');
    expect(row('Fix a flaky test')).toHaveAttribute('data-dimmed');
    expect(await area()).toHaveTextContent('Export button');
    expect(await area()).not.toHaveTextContent('Write the guide');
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

  it('dims nothing once the session loses the clicked step, also when the step comes back', async () => {
    const { client } = setup([drawButton, loose]);
    await userEvent.setup().click(await own('Export button'));
    expect(row('Fix a flaky test')).toHaveAttribute('data-dimmed');
    const freed = withSteps(format, { ...button, sessionId: null }, notes, guide);
    act(() => client.setQueryData(keys.project('p1'), freed));
    await waitFor(() => expect(row('Fix a flaky test')).not.toHaveAttribute('data-dimmed'));
    act(() => client.setQueryData(keys.project('p1'), plan));
    expect(await own('Export button')).toHaveAttribute('aria-pressed', 'false');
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
