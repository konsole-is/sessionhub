import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Phase, PlanChangeResult, ProjectStep, ProjectView } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ProjectPhases, SessionPhases } from './ProjectPhases.tsx';

const step = (id: string, title: string, sessionId: string | null, patch = {}): ProjectStep => ({
  id,
  title,
  state: 'next',
  sessionId,
  links: [],
  ...patch,
});

const view: ProjectView = {
  project: {
    id: 'p1',
    name: 'Session export',
    summary: '',
    ownerId: 'm1',
    createdAt: 0,
    updatedAt: 0,
  },
  steps: [
    step('format', 'Agree on the file format', 's2', { state: 'done' }),
    step('button', 'Export button in the header', 's1', { state: 'doing' }),
    step('command', 'Export command', 's2', { state: 'doing' }),
  ],
  sessionIds: ['s1', 's2'],
  repositories: [],
  pending: [],
};

const linked: Phase = { title: 'Add the button', state: 'done', stepId: 'button' };
const loose: Phase = { title: 'Fix a flaky test', state: 'done' };
const removed: Phase = { title: 'Old idea', state: 'next', stepId: 'gone' };
const mixed: Phase = {
  title: 'Small fixes',
  state: 'doing',
  items: [
    { title: 'Wire the click', state: 'doing', stepId: 'command' },
    { title: 'Rename a file', state: 'done' },
  ],
};

const stepRow = (title: string) => screen.getByText(title).closest('li')!;
const outside = () => screen.getByRole('group', { name: "This session's work outside the plan" });

describe('ProjectPhases', () => {
  it("shows the plan in order, marks this session's steps, and puts its linked phases under them", () => {
    render(<ProjectPhases view={view} sessionId="s1" phases={[linked]} />);
    const plan = screen.getByRole('list', { name: 'Project plan' });
    const order = [...plan.children].map((row) => (row as HTMLElement).dataset.stepId);
    expect(order).toEqual(['format', 'button', 'command']);
    expect(within(stepRow('Export button in the header')).getByText('This session')).toBeVisible();
    expect(stepRow('Export button in the header')).toContainElement(
      screen.getByText('Add the button'),
    );
    expect(within(stepRow('Export command')).queryByText('This session')).toBeNull();
  });

  it('moves between proposal buttons across phases with Down and Up', async () => {
    render(<ProjectPhases view={view} sessionId="s1" phases={[loose, removed]} />);
    const user = userEvent.setup();
    const [first, second] = screen.getAllByRole('button', { name: 'Propose as a step' });
    first!.focus();
    await user.keyboard('{ArrowDown}');
    expect(second).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(first).toHaveFocus();
  });

  it('names the session of a step that another session holds', () => {
    render(
      <ProjectPhases
        view={view}
        sessionId="s1"
        phases={[]}
        sessionTitles={new Map([['s2', 'Export CLI']])}
      />,
    );
    expect(stepRow('Export command')).toHaveTextContent('Export CLI · Doing');
  });

  it('puts a phase without a step and a phase whose step was removed under the work outside the plan', () => {
    render(<ProjectPhases view={view} sessionId="s1" phases={[linked, loose, removed]} />);
    expect(outside()).toHaveTextContent('Fix a flaky test');
    expect(outside()).toHaveTextContent('Old idea');
    expect(outside()).not.toHaveTextContent('Add the button');
  });

  it('shows an item with its own step under that step, labeled with its phase, and not outside the plan', () => {
    render(<ProjectPhases view={view} sessionId="s1" phases={[mixed]} />);
    const row = within(stepRow('Export command')).getByText('Wire the click').closest('li')!;
    expect(row).toHaveTextContent('Small fixes');
    expect(outside()).toHaveTextContent('Small fixes');
    expect(outside()).not.toHaveTextContent('Wire the click');
  });

  it('shows an item that works on another step than its phase only under that other step', () => {
    const split: Phase = {
      title: 'Build the button',
      state: 'doing',
      stepId: 'button',
      items: [
        { title: 'Draw the button', state: 'done' },
        { title: 'Call the command', state: 'doing', stepId: 'command' },
      ],
    };
    render(<ProjectPhases view={view} sessionId="s1" phases={[split]} />);
    expect(stepRow('Export button in the header')).toHaveTextContent('Draw the button');
    expect(stepRow('Export button in the header')).not.toHaveTextContent('Call the command');
    expect(stepRow('Export command')).toHaveTextContent('Call the command');
  });

  it('keeps the note and the links of an item that shows under another step', () => {
    const pr = 'https://github.com/acme/widgets/pull/7';
    const phase: Phase = {
      title: 'Small fixes',
      state: 'doing',
      items: [
        {
          title: 'Wire the click',
          state: 'waiting',
          stepId: 'command',
          note: 'Waits for the command flags.',
          links: [{ kind: 'pr', url: pr, number: 7 }],
        },
      ],
    };
    render(<ProjectPhases view={view} sessionId="s1" phases={[phase]} />);
    const row = within(stepRow('Export command')).getByText('Wire the click').closest('li')!;
    expect(row).toHaveTextContent('Waits for the command flags.');
    expect(within(row).getByRole('link', { name: /#7$/ })).toHaveAttribute('href', pr);
  });

  it('keeps a phase outside the plan open when another one shows above it', async () => {
    const done: Phase = {
      title: 'Clean up',
      state: 'done',
      items: [{ title: 'Remove a flag', state: 'done' }],
    };
    const { rerender } = render(<ProjectPhases view={view} sessionId="s1" phases={[done]} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /Clean up/ }));
    rerender(<ProjectPhases view={view} sessionId="s1" phases={[loose, done]} />);
    expect(screen.getByRole('button', { name: /Clean up/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it("sends one add change with the phase's title and this session on Propose as a step", async () => {
    const sent: unknown[] = [];
    installBridge({
      'projects.changePlan': (params) => {
        sent.push(params);
        return { applied: true, skipped: [] };
      },
    });
    renderWithQueries(<ProjectPhases view={view} sessionId="s1" phases={[loose]} />);
    await userEvent
      .setup()
      .click(within(outside()).getByRole('button', { name: 'Propose as a step' }));
    expect(sent).toEqual([
      {
        projectId: 'p1',
        changes: [{ kind: 'add', title: 'Fix a flaky test', after: 'command', sessionId: 's1' }],
      },
    ]);
  });

  it('shows an error line when the change waits for the owner', async () => {
    const waits: PlanChangeResult = {
      applied: false,
      pending: {
        id: 'c1',
        projectId: 'p1',
        changes: [],
        reason: null,
        touches: [],
        requestedBy: null,
        at: 0,
      },
    };
    installBridge({ 'projects.changePlan': () => waits });
    renderWithQueries(<ProjectPhases view={view} sessionId="s1" phases={[loose]} />);
    await userEvent
      .setup()
      .click(within(outside()).getByRole('button', { name: 'Propose as a step' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/did not add the step/);
  });
});

describe('SessionPhases', () => {
  beforeEach(() => localStorage.clear());

  const setup = (projectId: string | null | undefined, phases = [linked, loose, mixed]) => {
    installBridge({
      'projects.get': () => view,
      'sessions.list': () => [session(), session({ id: 's2', title: 'Export CLI' })],
    });
    const patch = projectId === undefined ? {} : { projectId };
    return renderWithQueries(<SessionPhases session={session(patch)} phases={phases} />);
  };

  it('renders no switch for a session outside a project, or from an older daemon', () => {
    for (const projectId of [null, undefined]) {
      const { unmount } = setup(projectId);
      expect(screen.queryByRole('radiogroup')).toBeNull();
      expect(screen.getByText('Add the button')).toBeVisible();
      expect(screen.queryByText(/outside the plan/)).toBeNull();
      unmount();
    }
  });

  it('starts at This session, with the step of each phase and item as a label', async () => {
    setup('p1');
    expect(screen.getByRole('radio', { name: 'This session' })).toBeChecked();
    await waitFor(() =>
      expect(screen.getByText('Add the button').closest('li')).toHaveTextContent(
        'Export button in the header',
      ),
    );
    expect(screen.getByText('Fix a flaky test').closest('li')).toHaveTextContent(
      'outside the plan',
    );
    expect(screen.getByText('Wire the click').closest('li')).toHaveTextContent('Export command');
  });

  it('switches to the project plan and keeps the side for the session', async () => {
    const { unmount } = setup('p1');
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Project' }));
    expect(await screen.findByText('Agree on the file format')).toBeVisible();
    expect(localStorage.getItem('phases.side.s1')).toBe('project');
    unmount();

    setup('p1');
    expect(screen.getByRole('radio', { name: 'Project' })).toBeChecked();
    expect(await screen.findByText('Export CLI · Done')).toBeVisible();
  });

  it('starts at Project with the plan for a session with no phases yet', async () => {
    setup('p1', []);
    expect(screen.getByRole('radio', { name: 'Project' })).toBeChecked();
    expect(await screen.findByRole('list', { name: 'Project plan' })).toHaveTextContent(
      'Agree on the file format',
    );
    expect(localStorage.getItem('phases.side.s1')).toBeNull();
  });

  it('says on This session that the session reported no phases yet', async () => {
    setup('p1', []);
    await userEvent.setup().click(screen.getByRole('radio', { name: 'This session' }));
    expect(screen.getByText('This session reported no phases yet.')).toBeVisible();
  });

  it('keeps the side that the owner chose before for a session with no phases', () => {
    localStorage.setItem('phases.side.s1', 'session');
    setup('p1', []);
    expect(screen.getByRole('radio', { name: 'This session' })).toBeChecked();
  });
});
