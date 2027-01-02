import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectStep } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { projectStep, session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ProjectPlan } from './ProjectPlan.tsx';

const sessions = [
  session({ id: 's1', title: 'Export API', projectId: 'p1' }),
  session({ id: 's2', title: 'Export (Sam)', projectId: 'p1' }),
];

const steps: ProjectStep[] = [
  projectStep({ id: 'a', title: 'Agree on the format', state: 'done', sessionId: 's1' }),
  projectStep({ id: 'b', title: 'Export command', state: 'doing', sessionId: 's2' }),
  projectStep({ id: 'c', title: 'Export button', state: 'waiting', sessionId: 's1' }),
  projectStep({ id: 'd', title: 'Document the format', state: 'next' }),
];

const show = (shown: ProjectStep[] = steps, { busy = false, ok = true } = {}) => {
  const onChange = vi.fn(async () => ok);
  const onOpenSession = vi.fn();
  render(
    <ProjectPlan
      steps={shown}
      sessions={sessions}
      onChange={onChange}
      busy={busy}
      onOpenSession={onOpenSession}
    />,
  );
  return { onChange, onOpenSession, user: userEvent.setup() };
};

const row = (title: string) => screen.getByText(title).closest('li')!;

describe('ProjectPlan', () => {
  it('names an archived session on the step that it did, and offers it on no other step', () => {
    render(
      <ProjectPlan
        steps={steps}
        sessions={[{ ...sessions[0]!, state: 'archived' }, sessions[1]!]}
        onChange={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );
    const done = within(row('Agree on the format'));
    expect(done.queryByRole('button', { name: 'Export API' })).toBeNull();
    expect(done.getByRole('combobox')).toHaveDisplayValue('Export API (archived)');
    const options = within(row('Document the format')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Nobody', 'Export (Sam)']);
  });

  it('shows the session phase markers and progress and restarts numbering for each phase', async () => {
    const links = { sectionIds: [], decisionIds: [], files: [] };
    render(
      <ProjectPlan
        phases={[
          { id: 'api', title: 'Build the API', stepIds: ['a', 'b'], links },
          { id: 'ui', title: 'Ship the UI', stepIds: ['c', 'd'], links },
        ]}
        steps={steps}
        sessions={sessions}
        onChange={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );
    const build = screen.getByRole('button', { name: /Build the API/ });
    expect(within(build).getByRole('img', { name: 'Doing' })).toBeVisible();
    expect(within(build).getByRole('img', { name: '2 steps, 1 done' })).toHaveTextContent('1/2');
    expect(screen.getByRole('button', { name: /Ship the UI.*Waits for you/ })).toBeVisible();
    const rows = screen.getAllByRole('listitem').filter((row) => row.hasAttribute('data-step-id'));
    expect(within(rows[0]!).getByRole('img', { name: 'Done' })).toBeVisible();
    for (const [i, item] of rows.entries()) {
      expect(within(item).queryByRole('heading')).toBeNull();
      expect(within(item).getByText(i % 2 ? 'Step 02' : 'Step 01')).toBeVisible();
    }
    rows[1]!.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: /Ship the UI/ })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(rows[2]).toHaveFocus();
  });

  it('folds phases independently and keeps the number of completed steps visible', async () => {
    const links = { sectionIds: [], decisionIds: [], files: [] };
    const user = userEvent.setup();
    render(
      <ProjectPlan
        phases={[
          { id: 'api', title: 'Define API', stepIds: ['a'], links },
          { id: 'build', title: 'Implement', stepIds: ['b', 'c'], links },
          { id: 'docs', title: 'Publish', stepIds: ['d'], links },
        ]}
        steps={steps}
        sessions={sessions}
        onChange={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );
    const api = screen.getByRole('button', { name: /Define API/ });
    expect(api).toHaveAttribute('aria-expanded', 'false');
    expect(within(api).getByRole('img', { name: 'Done' })).toBeVisible();
    expect(api).toHaveTextContent('1/1');
    expect(screen.getByRole('button', { name: /Publish/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const build = screen.getByRole('button', { name: /Implement/ });
    expect(build).toHaveAttribute('aria-expanded', 'true');
    await user.click(api);
    expect(screen.getByText('Agree on the format')).toBeVisible();
    build.focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.queryByRole('list', { name: 'Implement' })).toBeNull();
    expect(screen.getByText('Agree on the format')).toBeVisible();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByText('Export command')).toBeVisible();
  });

  it('keeps editing controls out of the phase text until the owner opens step actions', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn(async () => true);
    render(
      <ProjectPlan
        phases={[
          {
            id: 'api',
            title: 'Build',
            stepIds: ['b'],
            links: { sectionIds: [], decisionIds: [], files: [] },
          },
        ]}
        steps={[steps[1]!]}
        sessions={sessions}
        onChange={onChange}
        onOpenSession={vi.fn()}
      />,
    );
    expect(screen.queryByRole('combobox')).toBeNull();
    const actions = screen.getByRole('button', { name: /Step actions.*Export command/ });
    await user.click(actions);
    await user.selectOptions(screen.getByRole('combobox'), 's1');
    expect(onChange).toHaveBeenCalledWith([{ kind: 'assign', stepId: 'b', sessionId: 's1' }]);
    await user.click(actions);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('shows each step in plan order, with the mark and the label of its state', () => {
    show();
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((item) => item.getAttribute('data-state'))).toEqual([
      'done',
      'doing',
      'waiting',
      'next',
    ]);
    for (const item of rows) expect(item.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(row('Agree on the format')).toHaveTextContent('Done');
    expect(row('Export command')).toHaveTextContent('Doing');
    expect(row('Export button')).toHaveTextContent('Waits for you');
    expect(row('Document the format')).toHaveTextContent('Next');
  });

  it('opens the session of a step from its title', async () => {
    const { onOpenSession, user } = show();
    await user.click(within(row('Export command')).getByRole('button', { name: 'Export (Sam)' }));
    expect(onOpenSession).toHaveBeenCalledWith('s2');
  });

  it('sends a remove of the step', async () => {
    const { onChange, user } = show();
    await user.click(screen.getByRole('button', { name: 'Remove "Export command"' }));
    expect(onChange).toHaveBeenCalledWith([{ kind: 'remove', stepId: 'b' }]);
  });

  it('moves a step up into the adjacent single-step phase without skipping it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn(async () => true);
    render(
      <ProjectPlan
        phases={steps.map((step) => ({
          id: step.id,
          title: step.id,
          stepIds: [step.id],
          links: { sectionIds: [], decisionIds: [], files: [] },
        }))}
        steps={steps}
        sessions={sessions}
        onOpenSession={vi.fn()}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Step actions for "Export button"' }));
    await user.click(screen.getByRole('button', { name: 'Move "Export button" up' }));
    expect(onChange).toHaveBeenCalledWith([
      { kind: 'move', stepId: 'c', after: 'b' },
      { kind: 'move', stepId: 'b', after: 'c' },
    ]);
  });

  it.each([true, false])(
    'moves the second step up without crossing the phase boundary (empty first phase %s)',
    async (empty) => {
      const links = { sectionIds: [], decisionIds: [], files: [] };
      const user = userEvent.setup();
      const onChange = vi.fn(async () => true);
      render(
        <ProjectPlan
          phases={[
            { id: 'api', title: 'Define API', stepIds: empty ? [] : ['a'], links },
            { id: 'build', title: 'Implement', stepIds: ['b', 'c', 'd'], links },
          ]}
          steps={empty ? steps.slice(1) : steps}
          sessions={sessions}
          onOpenSession={vi.fn()}
          onChange={onChange}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Step actions for "Export button"' }));
      await user.click(screen.getByRole('button', { name: 'Move "Export button" up' }));
      expect(onChange).toHaveBeenCalledWith([{ kind: 'move', stepId: 'b', after: 'c' }]);
    },
  );

  it('moves a step up after the step two above it, and the second step to the top', async () => {
    const { onChange, user } = show();
    await user.click(screen.getByRole('button', { name: 'Move "Export button" up' }));
    expect(onChange).toHaveBeenLastCalledWith([{ kind: 'move', stepId: 'c', after: 'a' }]);
    await user.click(screen.getByRole('button', { name: 'Move "Export command" up' }));
    expect(onChange).toHaveBeenLastCalledWith([{ kind: 'move', stepId: 'b', after: null }]);
  });

  it('moves a step down after the step below it', async () => {
    const { onChange, user } = show();
    await user.click(screen.getByRole('button', { name: 'Move "Agree on the format" down' }));
    expect(onChange).toHaveBeenCalledWith([{ kind: 'move', stepId: 'a', after: 'b' }]);
  });

  it('cannot move the first step up or the last step down', () => {
    show();
    expect(screen.getByRole('button', { name: 'Move "Agree on the format" up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move "Document the format" down' })).toBeDisabled();
  });

  it('assigns a step to a project session, and to nobody', async () => {
    const { onChange, user } = show();
    const menu = screen.getByRole('combobox', { name: 'Session of "Document the format"' });
    expect(
      within(menu)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Nobody', 'Export API', 'Export (Sam)']);
    await user.selectOptions(menu, 'Export API');
    expect(onChange).toHaveBeenLastCalledWith([{ kind: 'assign', stepId: 'd', sessionId: 's1' }]);
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Session of "Export command"' }),
      'Nobody',
    );
    expect(onChange).toHaveBeenLastCalledWith([{ kind: 'assign', stepId: 'b', sessionId: null }]);
  });

  it('renames a step, and sends nothing for an unchanged or empty title', async () => {
    const { onChange, user } = show();
    await user.click(screen.getByRole('button', { name: 'Rename "Export button"' }));
    const field = screen.getByRole('textbox', { name: 'Title of "Export button"' });
    await user.clear(field);
    await user.type(field, '   {Enter}');
    expect(onChange).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, 'Export button in the header{Enter}');
    expect(onChange).toHaveBeenCalledWith([
      { kind: 'rename', stepId: 'c', title: 'Export button in the header' },
    ]);
    expect(screen.queryByRole('textbox', { name: /^Title of/ })).not.toBeInTheDocument();
  });

  it('leaves a rename with Escape and sends nothing', async () => {
    const { onChange, user } = show();
    await user.click(screen.getByRole('button', { name: 'Rename "Export button"' }));
    await user.type(screen.getByRole('textbox', { name: 'Title of "Export button"' }), 'x{Escape}');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('Export button')).toBeInTheDocument();
  });

  it('adds a step after the last step, held by nobody', async () => {
    const { onChange, user } = show();
    await user.type(screen.getByRole('textbox', { name: 'New step' }), 'Release notes');
    await user.click(screen.getByRole('button', { name: 'Add step' }));
    expect(onChange).toHaveBeenCalledWith([
      { kind: 'add', title: 'Release notes', after: 'd', sessionId: null },
    ]);
    expect(screen.getByRole('textbox', { name: 'New step' })).toHaveValue('');
  });

  it('adds the first step of an empty plan at the top, and says that the plan is empty', async () => {
    const { onChange, user } = show([]);
    expect(screen.getByText('The plan has no steps yet.')).toBeInTheDocument();
    await user.type(
      screen.getByRole('textbox', { name: 'New step' }),
      'Agree on the format{Enter}',
    );
    expect(onChange).toHaveBeenCalledWith([
      { kind: 'add', title: 'Agree on the format', after: null, sessionId: null },
    ]);
  });

  it('keeps the title of a new step when its change fails', async () => {
    const { onChange, user } = show(steps, { ok: false });
    await user.type(screen.getByRole('textbox', { name: 'New step' }), 'Release notes{Enter}');
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'New step' })).toHaveValue('Release notes');
  });

  it('takes no edit while a change runs, and keeps the title of a new step', async () => {
    const { onChange, user } = show(steps, { busy: true });
    expect(screen.getByRole('button', { name: 'Remove "Export command"' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rename "Export command"' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move "Export command" up' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Session of "Export command"' })).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'New step' }), 'Release notes{Enter}');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'New step' })).toHaveValue('Release notes');
  });

  it("opens the holder's session from a file link and an artifact link of its step", async () => {
    installBridge({
      'overview.get': () => ({
        session: sessions[1]!,
        status: null,
        lastMessage: null,
        children: [],
        activity: [],
        artifacts: [
          {
            id: 7,
            sessionId: 's2',
            kind: 'other',
            title: 'Export format',
            url: null,
            path: '/work/format.md',
            savedCopy: false,
            pr: null,
            createdAt: 0,
          },
          {
            id: 8,
            sessionId: 's2',
            kind: 'other',
            title: 'Export preview',
            listed: false,
            url: 'https://example.org/export',
            path: null,
            savedCopy: false,
            pr: null,
            createdAt: 0,
          },
        ],
      }),
    });
    const onOpenSession = vi.fn();
    renderWithQueries(
      <ProjectPlan
        steps={[
          projectStep({
            id: 'b',
            title: 'Export command',
            sessionId: 's2',
            links: [
              { kind: 'file', path: 'src/export.ts' },
              { kind: 'artifact', artifactId: 7 },
              { kind: 'artifact', artifactId: 8 },
            ],
          }),
        ]}
        sessions={sessions}
        onChange={vi.fn(async () => true)}
        onOpenSession={onOpenSession}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: 'export.ts' }));
    expect(onOpenSession).toHaveBeenLastCalledWith('s2');
    onOpenSession.mockClear();
    await user.click(await screen.findByRole('link', { name: 'Export format' }));
    expect(onOpenSession).toHaveBeenLastCalledWith('s2');
    onOpenSession.mockClear();
    await user.click(screen.getByRole('link', { name: 'Export preview' }));
    expect(onOpenSession).toHaveBeenLastCalledWith('s2');
  });

  it('shows no file link of a step that no session holds, as no session has the file', async () => {
    render(
      <ProjectPlan
        steps={[
          projectStep({
            id: 'd',
            title: 'Document the format',
            links: [
              { kind: 'file', path: 'docs/format.md' },
              { kind: 'web', url: 'https://example.com/format' },
            ],
          }),
        ]}
        sessions={sessions}
        onChange={vi.fn(async () => true)}
        onOpenSession={vi.fn()}
      />,
    );
    expect(screen.queryByRole('link', { name: 'format.md' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'example.com' })).toBeInTheDocument(),
    );
  });

  it('keeps a title that the owner typed while the add of the last one ran', async () => {
    let finish: (ok: boolean) => void = () => {};
    const onChange = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    render(
      <ProjectPlan steps={steps} sessions={sessions} onChange={onChange} onOpenSession={vi.fn()} />,
    );
    const user = userEvent.setup();
    const field = screen.getByRole('textbox', { name: 'New step' });
    await user.type(field, 'Release notes{Enter}');
    await user.type(field, ' and docs');
    await act(async () => finish(true));
    expect(field).toHaveValue('Release notes and docs');
  });

  it('leaves the rename open on an Enter or an Escape that ends an IME composition', async () => {
    const { onChange, user } = show();
    await user.click(screen.getByRole('button', { name: 'Rename "Export button"' }));
    const field = screen.getByRole('textbox', { name: 'Title of "Export button"' });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Title of "Export button"' })).toBeInTheDocument();
  });
});

describe('ProjectPlan with the keyboard', () => {
  it('walks the steps with Down and Up, and Tab goes into the step', async () => {
    const { user } = show();
    act(() => row('Agree on the format').focus());
    await user.keyboard('{ArrowDown}');
    expect(row('Export command')).toHaveFocus();
    await user.keyboard('{End}');
    expect(row('Document the format')).toHaveFocus();
    await user.tab();
    expect(row('Document the format').contains(document.activeElement)).toBe(true);
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(row('Export button').contains(document.activeElement)).toBe(false);
  });
});
