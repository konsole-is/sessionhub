import type { ComponentProps, ContextType } from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RpcError,
  type DesignSection,
  type ProjectDecision,
  type ProjectFile,
  type ReviewSnapshot,
} from '@sessionhub/protocol';
import { NavigationContext, useNavigation } from '../../navigation.ts';
import { invalidateTopic, keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { projectStep, projectView, session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ProjectView } from './ProjectView.tsx';

const author = { memberId: 'owner', sessionId: 'writer', at: 1000 };
const file: ProjectFile = {
  ...author,
  name: 'draft.md',
  version: 1,
  id: 'sketch',
  size: 23,
  digest: 'abc',
};
const section: DesignSection = {
  ...author,
  id: 'schema',
  title: 'Output format',
  global: false,
  revision: 1,
  body: '## Fields\n\n| Key | Default |\n| --- | --- |\n| count | 1 |\n| lang | en |',
  notes: 'Example only',
  reason: 'Publication',
  history: [],
  decisionId: null,
};
const step = projectStep({ id: 'a', title: 'Write the docs', sessionId: 'writer' });
const before: ReviewSnapshot = {
  sections: [section],
  summary: '',
  steps: [step],
  links: [],
  phases: [
    {
      id: 'p',
      title: 'Release',
      stepIds: ['a'],
      links: {
        sectionIds: ['schema'],
        decisionIds: [],
        files: [{ fileId: 'sketch', version: 1 }],
      },
    },
  ],
};
const next = {
  ...section,
  revision: 2,
  body: section.body.replace('count | 1', 'count | 2'),
  decisionId: '003',
};
const link = {
  stepId: 'a',
  reason: 'Document the new default',
  links: {
    sectionIds: ['schema'],
    decisionIds: ['003'],
    files: [],
  },
};
const pending: ProjectDecision = {
  ...author,
  id: '003',
  kind: 'decision',
  revision: 1,
  status: 'pending',
  history: [],
  before,
  after: {
    ...before,
    sections: [next],
    links: [link],
    steps: [{ ...step, title: 'Document both items' }],
  },
  proposal: {
    title: 'Export two items',
    reason: 'Include a backup',
    alternatives: '',
    consequences: '',
    sections: [{ ...next, sectionId: 'schema', baseRevision: 1 }],
    plan: [{ kind: 'rename', stepId: 'a', title: 'Document both items' }],
    links: [link],
  },
  affected: ['writer'],
  comments: [{ ...author, id: 'c1', text: 'Is this reversible?', revision: 1 }],
};

function show(
  handlers: Parameters<typeof installBridge>[0] = {},
  decision = pending,
  props: Partial<ComponentProps<typeof ProjectView>> = {},
) {
  const view = projectView({
    steps: [step],
    sessionIds: ['writer'],
    design: { ...before, decisions: [decision], files: [file, { ...file, version: 2 }] },
  });
  const bridge = installBridge({ 'projects.get': () => structuredClone(view), ...handlers });
  const onOpenSession = vi.fn();
  const { client, unmount } = renderWithQueries(
    <ProjectView
      projectId="p1"
      sessions={[session({ id: 'writer', title: 'Guide writer', projectId: 'p1' })]}
      onOpenSession={onOpenSession}
      {...props}
    />,
  );
  return { ...bridge, onOpenSession, client, unmount, user: userEvent.setup(), view };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
async function open(handlers: Parameters<typeof installBridge>[0] = {}, decision = pending) {
  const result = show(handlers, decision);
  await result.user.click(await screen.findByRole('button', { name: /Export two items/ }));
  return result;
}

function ProjectHistory() {
  const { navigation, back } = useNavigation({
    view: 'project',
    sessionId: null,
    projectId: 'p1',
    tab: 'overview',
    visibleTab: 'overview',
  });
  return (
    <NavigationContext value={navigation}>
      <button onClick={() => back(() => true)}>Back</button>
      <ProjectView projectId="p1" sessions={[]} onOpenSession={vi.fn()} />
    </NavigationContext>
  );
}

describe('Project review', () => {
  it('keeps new sections in a project-wide decision consistent with the decision scope', async () => {
    await open(
      {},
      {
        ...pending,
        proposal: { ...pending.proposal, global: true },
        before: { ...before, sections: [] },
      },
    );
    expect(screen.getByText('Applies project-wide')).toBeVisible();
    expect(screen.queryByText('Applies to linked work')).not.toBeInTheDocument();
  });

  it.each([true, false])(
    'distinguishes a narrower decision from section scope (global %s)',
    async (global) => {
      const original: ProjectDecision = {
        ...pending,
        id: '001',
        status: 'accepted',
        proposal: { ...pending.proposal, title: 'Original format', global: true },
      };
      const replacement = {
        ...pending,
        proposal: { ...pending.proposal, replaces: '001' },
        before: { ...before, sections: [{ ...section, global }] },
        after: { ...pending.after, sections: [{ ...next, global }] },
      };
      await open({
        'projects.get': () =>
          projectView({
            steps: [step],
            design: { ...before, decisions: [original, replacement], files: [file] },
          }),
      });
      expect(
        screen.getByText(
          'Replaces project-wide decision 001. This decision applies to linked work.',
        ),
      ).toBeVisible();
      expect(Boolean(screen.queryByText('This section remains project-wide.'))).toBe(global);
    },
  );

  it('shows inherited section scope from the reviewed revision after a later decision', async () => {
    await open(
      {},
      {
        ...pending,
        before: { ...before, sections: [{ ...section, projectWide: true }] },
        after: { ...pending.after, sections: [{ ...next, projectWide: true }] },
      },
    );
    expect(screen.getByText('This section remains project-wide.')).toBeVisible();
  });

  it('shows a requirement from a project-wide decision on unlinked work', async () => {
    const accepted: ProjectDecision = {
      ...pending,
      status: 'accepted',
      proposal: { ...pending.proposal, global: true },
    };
    const { user } = show({
      'projects.get': () =>
        projectView({
          steps: [step],
          design: { ...before, phases: [], sections: [next], decisions: [accepted], files: [] },
        }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Design' }));
    expect(screen.getByText('Project-wide · v2')).toBeVisible();
    expect(
      within(screen.getByRole('navigation', { name: 'Design sections' })).getByText('Project-wide'),
    ).toBeVisible();
    expect(button('Write the docs')).toBeVisible();
  });

  it('shows which decision a removed dependency covered at review time', async () => {
    const original: ProjectDecision = {
      ...pending,
      id: '001',
      status: 'accepted',
      proposal: { ...pending.proposal, title: 'Original' },
    };
    const successor: ProjectDecision = {
      ...original,
      id: '002',
      proposal: { ...original.proposal, title: 'Replacement', replaces: '001' },
    };
    const decision: ProjectDecision = {
      ...pending,
      before: {
        ...before,
        links: [{ ...link, links: { sectionIds: [], decisionIds: ['001'], files: [] } }],
      },
      decisionTargets: { '001': ['002'] },
    };
    const { user } = await open({
      'projects.get': () =>
        projectView({
          steps: [step],
          design: { ...before, decisions: [original, successor, decision], files: [] },
        }),
    });
    await user.click(button('Decision 001 → 002'));
    expect(await screen.findByRole('heading', { name: /Replacement/ })).toBeVisible();
  });

  it('shows a removed reason even when the phase had no links', async () => {
    const phase = { ...before.phases[0]!, links: { sectionIds: [], decisionIds: [], files: [] } };
    await open(
      {},
      {
        ...pending,
        proposal: { ...pending.proposal, phases: [phase] },
        before: { ...before, phases: [{ ...phase, reason: 'Prepare for release' }] },
        after: { ...pending.after, phases: [phase] },
      },
    );
    expect(screen.getByText('Prepare for release').closest('[data-sign]')).toHaveAttribute(
      'data-sign',
      '-',
    );
  });

  it('can attach a comment to the summary when a decision also changes a section', async () => {
    const { user, request } = await open(
      { 'projects.review': () => null },
      {
        ...pending,
        proposal: { ...pending.proposal, plan: [{ kind: 'summary', text: 'Exports' }] },
        after: { ...pending.after, summary: 'Exports' },
      },
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Comment on' }),
      'Project summary',
    );
    await user.type(screen.getByRole('textbox', { name: 'Discussion comment' }), 'Mention backups');
    await user.click(button('Comment'));
    expect(request).toHaveBeenCalledWith(
      'projects.review',
      expect.objectContaining({
        command: expect.objectContaining({ kind: 'comment', editId: 'summary' }),
      }),
    );
  });

  it('labels earlier comments with their original step and allows comments on phase edits', async () => {
    const phase = { ...before.phases[0]!, title: 'Delivery' };
    const latest: ProjectDecision = {
      ...pending,
      revision: 2,
      history: [pending],
      proposal: { ...pending.proposal, phases: [phase] },
      after: { ...pending.after, phases: [phase], steps: [{ ...step, title: 'Write the guide' }] },
      comments: [{ ...pending.comments[0]!, editId: 'a' }],
    };
    const { user, request } = await open({ 'projects.review': () => null }, latest);
    const thread = within(screen.getByRole('log', { name: 'Shared comments' }));
    expect(thread.getByText(/Document both items/)).toBeVisible();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Comment on' }), 'p');
    await user.type(screen.getByRole('textbox', { name: 'Discussion comment' }), 'Keep the name');
    await user.click(button('Comment'));
    expect(request).toHaveBeenCalledWith('projects.review', {
      projectId: 'p1',
      command: {
        kind: 'comment',
        decisionId: '003',
        revision: 2,
        text: 'Keep the name',
        editId: 'p',
      },
    });
  });

  it('uses the original section name for removed phase and step links', async () => {
    const updated = { ...next, title: 'Public format' };
    const phase = { ...before.phases[0]!, links: { ...before.phases[0]!.links, sectionIds: [] } };
    const { user } = await open(
      {},
      {
        ...pending,
        before: { ...before, links: [link] },
        after: { ...pending.after, sections: [updated], links: [], phases: [phase] },
      },
    );
    const removed = screen.getAllByRole('button', { name: 'Design · Output format' });
    expect(removed).toHaveLength(2);
    await user.click(removed[0]!);
    expect(document.getElementById('review-section-schema')).toHaveFocus();
  });

  it('offers moved phases as comment targets even when their fields stay the same', async () => {
    const empty = { ...before.phases[0]!, id: 'later', title: 'Launch', stepIds: [] };
    const phases = [empty, ...before.phases];
    await open(
      {},
      {
        ...pending,
        before: { ...before, phases: [...before.phases, empty] },
        after: { ...pending.after, phases },
        proposal: { ...pending.proposal, phases },
      },
    );
    expect(screen.getByRole('option', { name: 'Launch' })).toHaveValue('later');
  });

  it('shows the reviewed version in a link-only decision after the design changes', async () => {
    const reviewed = { ...section, title: 'Earlier specification', body: 'Previously required' };
    const current = { ...next, title: 'New specification', history: [reviewed] };
    const original = { ...before, sections: [], phases: [] };
    const decision: ProjectDecision = {
      ...pending,
      status: 'accepted',
      before: original,
      after: { ...original, links: [link] },
      dependencyRevisions: { schema: 1 },
      proposal: { ...pending.proposal, plan: [], sections: [] },
    };
    const { user } = show({
      'projects.get': () =>
        projectView({
          steps: [step],
          design: { ...before, sections: [current], decisions: [decision], files: [] },
        }),
    });
    await user.click(await screen.findByRole('tab', { name: /^Decisions/ }));
    await user.click(screen.getByText('Design · Earlier specification · v1'));
    expect(screen.getByText('Previously required')).toBeVisible();
  });

  it('reveals the saved reference when preview is unavailable', async () => {
    const path = '/state/current/references/sketch-v1';
    const { user } = show({ 'projects.file': () => ({ reason: 'binary', path }) });
    const opener = vi.spyOn(window.sessionhub!, 'openPath');
    const reveal = vi.fn(async () => {});
    window.sessionhub!.revealProjectFile = reveal;
    const plan = within(await screen.findByRole('region', { name: 'Plan' }));
    await user.click(plan.getByRole('button', { name: /draft.md/ }));
    await user.click(await screen.findByRole('button', { name: 'Show in folder' }));
    expect(opener).not.toHaveBeenCalled();
    expect(reveal).toHaveBeenCalledWith({ projectId: 'p1', fileId: 'sketch', version: 1 });
  });

  it('links only the current decision from the plan and keeps its predecessor in history', async () => {
    const original: ProjectDecision = { ...pending, status: 'accepted' };
    const replacement: ProjectDecision = {
      ...original,
      id: '004',
      proposal: { ...original.proposal, replaces: original.id, title: 'Export three items' },
    };
    const { user } = show({
      'projects.get': () =>
        projectView({
          steps: [step],
          design: { ...before, decisions: [original, replacement], files: [] },
        }),
    });
    const plan = within(await screen.findByRole('region', { name: 'Plan' }));
    expect(plan.getByRole('button', { name: /Export three items/ })).toBeVisible();
    expect(plan.queryByRole('button', { name: /Export two items/ })).toBeNull();
    await user.click(screen.getByRole('tab', { name: /^Decisions/ }));
    const history = within(screen.getByRole('navigation', { name: 'Decisions' }));
    expect(history.getByRole('button', { name: /Export two items/ })).toBeVisible();
  });

  it('expands a collapsed phase when following a design reference to its step', async () => {
    const { user } = show();
    const toggle = await screen.findByRole('button', { name: /Release/ });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByRole('tab', { name: 'Design' }));
    await user.click(button(/Write the docs/));
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Write the docs').closest('li')).toHaveFocus();
  });

  it('opens the current section from an inherited plan link and returns to the dependent step', async () => {
    const { user } = show();
    const plan = within(await screen.findByRole('region', { name: 'Plan' }));
    expect(plan.getByText(/Release/)).toBeInTheDocument();
    await user.click(plan.getByRole('button', { name: /Output format/ }));
    expect(screen.getByRole('tab', { name: 'Design' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('cell', { name: '1' })).toBeVisible();
    expect(screen.getByText('Example only')).toBeVisible();
    await user.click(button(/Write the docs/));
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(plan.getByText('Write the docs')).toBeVisible();
  });

  it.each([
    ['Design', /Output format/, 'References'],
    ['Decisions', /Export two items/, 'Impact'],
  ] as const)(
    'returns to Activity after reopening the current item in %s',
    async (tab, name, primary) => {
      installBridge({
        'projects.get': () =>
          projectView({ steps: [step], design: { ...before, decisions: [pending], files: [] } }),
      });
      renderWithQueries(<ProjectHistory />);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name }));
      expect(
        screen.getByRole('tab', { name: new RegExp('^' + tab), selected: true }),
      ).toBeVisible();
      await user.click(screen.getByRole('tab', { name: 'Activity' }));
      const activity = within(screen.getByRole('region', { name: 'Activity' }));
      await user.click(activity.getByRole('button', { name }));
      expect(screen.getByRole('tab', { name: primary, selected: true })).toBeVisible();
      await user.click(button('Back'));
      expect(screen.getByRole('tab', { name: 'Activity', selected: true })).toBeVisible();
    },
  );

  it('restores a manually expanded completed phase when Back remounts the project', async () => {
    const data = projectView({
      steps: [
        { ...step, state: 'done' },
        projectStep({ id: 'b', title: 'Publish', state: 'done' }),
      ],
      design: {
        ...before,
        phases: [
          before.phases[0]!,
          { ...before.phases[0]!, id: 'two', title: 'Ship', stepIds: ['b'] },
        ],
        decisions: [],
        files: [],
      },
    });
    installBridge({ 'projects.get': () => data });
    const register = vi.fn<NonNullable<ContextType<typeof NavigationContext>>['register']>(
      () => null,
    );
    const view = (
      <NavigationContext
        value={{
          register,
          registerPanel: () => null,
          remember: vi.fn(),
          restoringRepositoryItem: undefined,
        }}
      >
        <ProjectView projectId="p1" sessions={[]} onOpenSession={vi.fn()} />
      </NavigationContext>
    );
    const { rerender } = renderWithQueries(view);
    const phase = () => screen.findByRole('button', { name: /Release/ });
    expect(await phase()).toHaveAttribute('aria-expanded', 'false');
    await userEvent.setup().click(await phase());
    expect(await phase()).toHaveAttribute('aria-expanded', 'true');
    const saved = register.mock.lastCall;
    rerender(<div>Session</div>);
    register.mockReturnValueOnce(saved![0]);
    rerender(view);
    expect(await phase()).toHaveAttribute('aria-expanded', 'true');
  });

  it.each(['Back', 'Close file'])(
    'returns to the shared file link after its phase finishes using %s',
    async (action) => {
      const first = projectStep({ ...step, state: 'doing' });
      const second = projectStep({ id: 'b', title: 'Publish', state: 'next' });
      const view = projectView({
        steps: [first, second],
        design: {
          ...before,
          phases: [
            before.phases[0]!,
            {
              id: 'next',
              title: 'Publish',
              stepIds: ['b'],
              links: { sectionIds: [], decisionIds: [], files: [] },
            },
          ],
          decisions: [],
          files: [file],
        },
      });
      installBridge({
        'projects.get': () => structuredClone(view),
        'projects.file': () => ({ content: 'Read the guide' }),
      });
      const user = userEvent.setup();
      const { client } = renderWithQueries(<ProjectHistory />);
      const plan = within(await screen.findByRole('region', { name: 'Plan' }));
      const source = plan.getByRole('button', { name: /draft.md/ });
      await user.click(source);
      expect(await screen.findByText('Read the guide')).toBeVisible();
      first.state = 'done';
      await act(async () => {
        await client.invalidateQueries({ queryKey: keys.project('p1') });
      });
      await user.click(button(action === 'Back' ? action : /Close file/));
      expect(plan.getByRole('button', { name: /Release/ })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      expect(source).toHaveFocus();
    },
  );

  it('opens a pinned shared file and restores the control that launched it', async () => {
    const { user, request } = show({
      'projects.file': ({ version }) => ({
        content:
          'Saved version ' + version + '\n<script>alert(1)</script>\n\n## Scope\n\n## Examples',
      }),
    });
    const plan = within(await screen.findByRole('region', { name: 'Plan' }));
    const files = within(plan.getByRole('group', { name: 'Shared files' }));
    const source = files.getByRole('button', { name: /draft.md/ });
    await user.click(source);
    expect(await screen.findByText('Saved version 1')).toBeVisible();
    const contents = within(screen.getByRole('navigation', { name: 'On this page' }));
    expect(contents.getByRole('button', { name: 'Scope' })).toBeVisible();
    expect(request).toHaveBeenCalledWith('projects.file', {
      projectId: 'p1',
      fileId: 'sketch',
      version: 1,
    });
    expect(document.querySelector('script')).toBeNull();
    await user.selectOptions(screen.getByRole('combobox', { name: 'File version' }), '2');
    expect(await screen.findByText('Saved version 2')).toBeVisible();
    await user.click(button(/Close file/));
    expect(source).toHaveFocus();
  });

  it('shows the reviewed edits, unchanged context, link reasons and affected sessions', async () => {
    const { user, onOpenSession } = await open();
    const panel = screen.getByRole('tabpanel', { name: /^Decisions/ });
    expect(within(panel).getByRole('heading', { name: 'Fields' })).toBeVisible();
    const table = within(within(panel).getByRole('table'));
    expect(table.getByRole('cell', { name: '1' }).closest('tr')).toHaveAttribute('data-sign', '-');
    expect(table.getByRole('cell', { name: '2' }).closest('tr')).toHaveAttribute('data-sign', '+');
    expect(table.getByRole('cell', { name: 'en' }).closest('tr')).not.toHaveAttribute('data-sign');
    expect(panel).not.toHaveTextContent('| count |');
    await user.click(button('Show source diff'));
    expect(panel).toHaveTextContent('- | count | 1 |');
    expect(panel).toHaveTextContent('+ | count | 2 |');
    await user.click(button('Show rendered changes'));
    expect(panel).toHaveTextContent('Document both items');
    expect(panel).toHaveTextContent('Document the new default');
    const impact = within(screen.getByRole('region', { name: 'Affected sessions' }));
    await user.click(impact.getByRole('button', { name: 'Guide writer' }));
    expect(onOpenSession).toHaveBeenCalledWith('writer');
  });

  it('distinguishes sessions with the same title in a reassignment and its impact', async () => {
    const ids = ['12345678-one', '12345678-two'];
    const record = {
      ...pending,
      before: { ...before, steps: [{ ...step, sessionId: ids[0]! }] },
      after: { ...before, steps: [{ ...step, sessionId: ids[1]! }] },
      affected: ids,
    };
    installBridge({
      'projects.get': () =>
        projectView({
          steps: record.before.steps,
          sessionIds: ids,
          design: { ...before, decisions: [record], files: [] },
        }),
    });
    renderWithQueries(
      <ProjectView
        projectId="p1"
        sessions={ids.map((id) => session({ id, title: 'Guide', projectId: 'p1' }))}
        onOpenSession={vi.fn()}
      />,
    );
    await userEvent.setup().click(await screen.findByRole('tab', { name: /^Decisions/ }));
    for (const id of ids) {
      expect(screen.getByRole('tabpanel', { name: /^Decisions/ })).toHaveTextContent(
        'Write the docs · Guide · ' + id,
      );
      expect(
        within(screen.getByRole('region', { name: 'Affected sessions' })).getByRole('button', {
          name: 'Guide · ' + id,
        }),
      ).toBeVisible();
    }
  });

  it.each(['', '> '])(
    'shows the source when Markdown would discard a changed cell in %j',
    async (prefix) => {
      const body = ['| Field | Value |', '| --- | --- |', '| Default | Manual | except upgrades |']
        .map((line) => prefix + line)
        .join('\n');
      await open(
        {},
        {
          ...pending,
          before: { ...before, sections: [{ ...section, body }] },
          after: {
            ...pending.after,
            sections: [{ ...next, body: body.replace('except', 'including') }],
          },
        },
      );
      const panel = screen.getByRole('tabpanel', { name: /^Decisions/ });
      expect(panel).toHaveTextContent('- ' + prefix + '| Default | Manual | except upgrades |');
      expect(panel).toHaveTextContent('+ ' + prefix + '| Default | Manual | including upgrades |');
    },
  );

  it('shows the title and requirements of an empty phase', async () => {
    const phase = { ...before.phases[0]!, stepIds: [] };
    const { user } = show({
      'projects.get': () =>
        projectView({
          steps: [],
          design: { ...before, phases: [phase], decisions: [], files: [file] },
        }),
    });
    const plan = within(await screen.findByRole('region', { name: 'Plan' }));
    expect(plan.getByText('Release')).toBeVisible();
    await user.click(plan.getByRole('button', { name: 'Output format · v1' }));
    expect(screen.getByRole('tab', { name: 'Design' })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps an unrenderable design readable and renders the next section normally', async () => {
    const body = '> '.repeat(5000) + 'Original requirement';
    const { user } = show({
      'projects.get': () =>
        projectView({
          design: {
            ...before,
            sections: [
              { ...section, body },
              { ...section, id: 'guide', title: 'Guide', body: '## Example heading' },
            ],
            decisions: [],
            files: [],
          },
        }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Design' }));
    const document = screen.getByRole('region', { name: section.title });
    expect(document.querySelector('pre')?.textContent).toBe(body);
    await user.click(button(/Guide/));
    expect(screen.getByRole('heading', { name: 'Example heading' })).toBeVisible();
  });

  it('retains both sides when rendering a deeply nested decision fails', async () => {
    const body = '> '.repeat(5000) + 'Original requirement';
    const { user } = await open(
      {},
      {
        ...pending,
        before: { ...before, sections: [{ ...section, body }] },
        after: { ...pending.after, sections: [{ ...next, body: '<b>New requirement</b>' }] },
      },
    );
    await user.click(button('Show rendered changes'));
    const panel = screen.getByRole('tabpanel', { name: /^Decisions/ });
    expect(panel).toHaveTextContent('Preview unavailable. Showing the source diff.');
    expect(panel.textContent).toContain('- ' + body);
    expect(panel.textContent).toContain('+ <b>New requirement</b>');
    expect(button('Accept')).toBeVisible();
  });

  it('keeps the source diff when checking deeply nested Markdown for table cells', async () => {
    const body = '> '.repeat(5000) + 'Key | Value';
    await open(
      {},
      {
        ...pending,
        before: { ...before, sections: [{ ...section, body: 'Old requirement' }] },
        after: { ...pending.after, sections: [{ ...next, body }] },
      },
    );
    const panel = screen.getByRole('tabpanel', { name: /^Decisions/ });
    expect(panel.textContent).toContain('- Old requirement');
    expect(panel.textContent).toContain('+ ' + body);
    expect(button('Reject')).toBeVisible();
  });

  it('renders lists, code samples and discussion as sanitized Markdown', async () => {
    const body =
      '### Examples\n\n1. Keep `name`\n2. **Replace**\n\n- old\n- stable\n\n~~~yaml\ncount: 1\n~~~';
    await open(
      {},
      {
        ...pending,
        before: { ...pending.before, sections: [{ ...section, body }] },
        after: {
          ...pending.after,
          sections: [
            { ...next, body: body.replace('Replace', 'Update').replace('- old', '- new') },
          ],
        },
        comments: [
          { ...pending.comments[0]!, text: '**Question** about `count`<script>unsafe()</script>' },
        ],
      },
    );
    const panel = screen.getByRole('tabpanel', { name: /^Decisions/ });
    expect(within(panel).getByText('Replace').closest('li')).toHaveAttribute('data-sign', '-');
    expect(within(panel).getByText('Update').closest('li')).toHaveAttribute('data-sign', '+');
    expect(within(panel).getByText('stable').closest('li')).not.toHaveAttribute('data-sign');
    expect(within(panel).getByText('name').tagName).toBe('CODE');
    expect(panel.querySelector('pre code')).toHaveTextContent('count: 1');
    expect(within(panel).getByText('Question').tagName).toBe('STRONG');
    expect(panel).not.toHaveTextContent('unsafe()');
  });

  it('sends an explicit question only when posted and does not apply the proposal', async () => {
    const { user, request } = await open({ 'projects.review': () => null });
    await user.click(button('1 comment'));
    await user.type(
      screen.getByRole('textbox', { name: 'Discussion comment' }),
      'What about upgrades?',
    );
    await user.click(button('@agent'));
    expect(request).not.toHaveBeenCalledWith('projects.review', expect.anything());
    await user.click(button('Comment'));
    expect(request).toHaveBeenCalledWith('projects.review', {
      projectId: 'p1',
      command: {
        kind: 'comment',
        decisionId: '003',
        revision: 1,
        text: '@agent What about upgrades?',
      },
    });
    expect(button('Accept')).toBeEnabled();
  });

  it.each(['Accept', 'Reject'])(
    'records %s with one comment and preserves Markdown code indentation',
    async (action) => {
      const { user, request } = await open({ 'projects.review': () => null });
      const field = screen.getByRole('textbox', { name: 'Discussion comment' });
      await user.type(field, '    ');
      expect(button(action)).toBeEnabled();
      await user.selectOptions(screen.getByRole('combobox', { name: 'Comment on' }), 'schema');
      await user.type(field, '@agent example');
      await user.click(button('Back to diff'));
      await user.click(button(action + ' with comment'));
      expect(request).toHaveBeenCalledWith('projects.review', {
        projectId: 'p1',
        command: {
          kind: action.toLowerCase(),
          decisionId: '003',
          revision: 1,
          editId: 'schema',
          text: '    @agent example',
        },
      });
    },
  );

  it('keeps the original review and draft when the proposer posts a new revision', async () => {
    const { user, client, view } = await open();
    await user.type(screen.getByRole('textbox', { name: 'Discussion comment' }), 'Keep this');
    view.design!.decisions = [
      {
        ...pending,
        revision: 2,
        history: [pending],
        proposal: { ...pending.proposal, title: 'Export more items' },
      },
    ];
    act(() => invalidateTopic(client, 'projects'));
    const refresh = await screen.findByRole('button', { name: /Review revision 2/ });
    expect(screen.queryByRole('button', { name: /^Accept/ })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Discussion comment' })).toHaveValue('Keep this');
    await user.click(refresh);
    expect(screen.getByRole('heading', { name: /Export more items/ })).toBeVisible();
    expect(button('Accept')).toBeEnabled();
  });

  it('shows which target changed and retains a refused outcome draft', async () => {
    const { user } = await open({
      'projects.review': () => {
        throw new Error('Output format changed. Request a fresh review.');
      },
    });
    await user.type(screen.getByRole('textbox', { name: 'Discussion comment' }), 'Agreed');
    await user.click(button('Accept with comment'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Output format changed');
    expect(screen.getByRole('textbox', { name: 'Discussion comment' })).toHaveValue('Agreed');
  });

  describe('after a refused approval of an outdated proposal', () => {
    async function refuse(
      handlers: Parameters<typeof installBridge>[0] = {},
      decision: ProjectDecision = pending,
    ) {
      const result = await open(
        {
          'projects.review': () => {
            throw new RpcError('The section "Output format" changed in the meantime.', 'stale');
          },
          ...handlers,
        },
        decision,
      );
      await result.user.click(button('Accept'));
      await screen.findByText(/changed in the meantime/);
      return result;
    }
    async function refused(sent: boolean) {
      const result = await refuse({ 'sessions.sendPrompt': () => sent });
      await result.user.click(button('Ask for a new revision'));
      return result;
    }

    it('asks for a fresh correction, because a correction takes no revision', async () => {
      const { user, request } = await refuse(
        { 'sessions.sendPrompt': () => true },
        { ...pending, kind: 'correction', proposal: { ...pending.proposal, amends: '001' } },
      );
      await user.click(button('Ask for a new correction'));
      const sent = request.mock.calls.find(([method]) => method === 'sessions.sendPrompt')!;
      const { text } = sent[1] as { text: string };
      expect(text).toContain('correction of decision 001');
      expect(text).toContain('propose_correction');
      expect(text).not.toContain('revise_decision');
    });

    it('asks nothing of a session that left the project', async () => {
      const { request } = await refuse({
        'projects.get': () =>
          projectView({
            steps: [{ ...step, sessionId: null }],
            sessionIds: [],
            design: { ...before, decisions: [pending], files: [] },
          }),
      });
      expect(await screen.findByText(/is not in this project now/)).toBeVisible();
      expect(screen.queryByRole('button', { name: /Ask for a new/ })).not.toBeInTheDocument();
      expect(request).not.toHaveBeenCalledWith('sessions.sendPrompt', expect.anything());
    });

    it('asks the session that made the proposal for a new revision', async () => {
      const { request, onOpenSession } = await refused(true);
      expect(request).toHaveBeenCalledWith('sessions.sendPrompt', {
        sessionId: 'writer',
        text: expect.stringContaining('decision 003, revision 1'),
        submit: true,
      });
      expect(await screen.findByRole('status')).toHaveTextContent('Asked Guide writer');
      expect(onOpenSession).not.toHaveBeenCalled();
    });

    it('opens that session when it cannot take the request', async () => {
      const { onOpenSession } = await refused(false);
      await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith('writer'));
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
  });

  it('lets the owner share a new version of the latest file only after picking a path', async () => {
    const { user, request } = show({ 'projects.share': () => ({ ...file, version: 3 }) });
    window.sessionhub!.pickProjectFile = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('/folder/draft.md');
    await user.click(await screen.findByRole('tab', { name: /Artifacts/ }));
    await user.click(button('Share file'));
    expect(request).not.toHaveBeenCalledWith('projects.share', expect.anything());
    await user.click(button('Share new version of draft.md'));
    expect(request).toHaveBeenCalledWith('projects.share', {
      projectId: 'p1',
      fileId: 'sketch',
      expectedVersion: 2,
      path: '/folder/draft.md',
    });
  });

  it('shows a missing snapshot error and returns to the caller with Back', async () => {
    const { user } = show({
      'projects.file': () => {
        throw new Error('Snapshot unavailable');
      },
    });
    await user.click(await screen.findByRole('tab', { name: /Artifacts/ }));
    const fileButton = within(await screen.findByRole('region', { name: 'Artifacts' })).getByRole(
      'button',
      { name: /draft.md · v2/ },
    );
    await user.click(fileButton);
    expect(await screen.findByRole('alert')).toHaveTextContent('Snapshot unavailable');
    await user.keyboard('{Shift>}{Backspace}{/Shift}');
    expect(fileButton).toHaveFocus();
  });

  it('retries the same failed agent question without publishing a duplicate comment', async () => {
    const { user, request } = await open(
      { 'projects.review': () => null },
      {
        ...pending,
        comments: [{ ...pending.comments[0]!, askAgent: true, agentStatus: 'failed' }],
      },
    );
    await user.click(button('Retry question'));
    expect(request).toHaveBeenCalledWith('projects.review', {
      projectId: 'p1',
      command: { kind: 'retry', decisionId: '003', commentId: 'c1' },
    });
    expect(screen.getAllByText('Is this reversible?')).toHaveLength(1);
  });

  it('distinguishes an explicit request for a reply from quoted text', async () => {
    const { user, request } = await open({ 'projects.review': () => null });
    const editor = screen.getByRole('textbox', { name: 'Discussion comment' });
    await user.type(editor, '> @agent did the export');
    await user.click(button('Comment'));
    expect(request).toHaveBeenCalledWith('projects.review', {
      projectId: 'p1',
      command: { kind: 'comment', decisionId: '003', revision: 1, text: '> @agent did the export' },
    });
    await user.type(editor, 'Which fields changed?');
    await user.click(button('Ask my agent'));
    expect(request).toHaveBeenCalledWith('projects.review', {
      projectId: 'p1',
      command: {
        kind: 'comment',
        decisionId: '003',
        revision: 1,
        askAgent: true,
        text: 'Which fields changed?',
      },
    });
  });

  it('restores a comment and its target after leaving the project and returning', async () => {
    installBridge({
      'projects.get': () =>
        projectView({
          steps: [step],
          sessionIds: ['writer'],
          design: { ...before, decisions: [pending], files: [] },
        }),
    });
    const user = userEvent.setup();
    const view = (
      <ProjectView
        projectId="p1"
        sessions={[session({ id: 'writer', title: 'Guide' })]}
        onOpenSession={() => rerender(<div>Session</div>)}
      />
    );
    const { rerender } = renderWithQueries(view);
    const enter = async () => user.click(await screen.findByRole('tab', { name: /^Decisions/ }));
    await enter();
    const field = () => screen.getByRole('textbox', { name: 'Discussion comment' });
    const target = () => screen.getByRole('combobox', { name: 'Comment on' });
    await user.selectOptions(target(), 'schema');
    await user.type(field(), 'Check the default');
    await user.keyboard('{Home}Please ');
    await user.click(
      within(screen.getByRole('region', { name: 'Affected sessions' })).getByRole('button', {
        name: 'Guide',
      }),
    );
    expect(screen.getByText('Session')).toBeVisible();
    rerender(view);
    await enter();
    expect(field()).toHaveValue('Please Check the default');
    expect(target()).toHaveValue('schema');
  });

  it('preserves pending drafts across related choices but keeps each decision separate', async () => {
    const { user, view, client } = await open();
    const earlier = {
      ...pending,
      id: '001',
      status: 'accepted' as const,
      proposal: { ...pending.proposal, title: 'Define the format' },
    };
    view.design!.decisions = [
      earlier,
      { ...pending, proposal: { ...pending.proposal, amends: '001' } },
    ];
    act(() => invalidateTopic(client, 'projects'));
    const related = within(screen.getByRole('region', { name: 'Related decisions' }));
    await related.findByText(/Amends/);
    const field = () => screen.getByRole('textbox', { name: 'Discussion comment' });
    await user.type(field(), 'More context please');
    await user.click(related.getByRole('button', { name: /Define the format/ }));
    expect(field()).toHaveValue('');
    const list = within(screen.getByRole('navigation', { name: 'Decisions' }));
    expect(list.getByRole('button', { name: /Define the format/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await user.click(list.getByRole('button', { name: /Export two items/ }));
    expect(field()).toHaveValue('More context please');
  });

  describe('decisions that wait for the owner', () => {
    beforeEach(() => localStorage.clear());
    const row = () =>
      within(screen.getByRole('navigation', { name: 'Decisions' })).getByRole('button', {
        name: /Export two items/,
      });
    const waiting = async () =>
      within(await screen.findByRole('region', { name: 'Pending reviews' }));

    it('shows an agent review without counting it as an owner request', async () => {
      const { user } = show({}, { ...pending, reviewing: true });
      await user.click(await screen.findByRole('tab', { name: 'Decisions' }));
      expect(row()).toHaveTextContent('Agent reviewing');
      expect(button('Accept')).toBeEnabled();
    });

    it.each([
      ['delegated', 'delegated reviewer'],
      ['autonomous', 'proposing agent'],
    ] as const)('attributes a %s decision to its agent', async (mode, label) => {
      const { user } = show(
        {},
        {
          ...pending,
          status: 'accepted',
          outcome: { at: 2000, memberId: 'owner', changeId: '42', sessionId: 'writer', mode },
        },
      );
      await user.click(await screen.findByRole('tab', { name: 'Decisions' }));
      expect(
        screen.getByText(new RegExp('accepted by ' + label + ' .*Guide writer')),
      ).toBeVisible();
    });

    it('shows how many wait on the tab', async () => {
      show();
      expect(
        await screen.findByRole('tab', { name: 'Decisions 1 decision waits for you' }),
      ).toBeVisible();
    });

    it('shows no number and no tag after the owner decided', async () => {
      const { user } = show({}, { ...pending, status: 'accepted' });
      await user.click(await screen.findByRole('tab', { name: 'Decisions' }));
      expect(row()).not.toHaveTextContent(/New|To review/);
    });

    it('is new until the owner opens it, also after a restart of the app', async () => {
      const { user, unmount } = show();
      expect((await waiting()).getByText('New')).toBeVisible();
      await user.click(screen.getByRole('tab', { name: /^Decisions/ }));
      await waitFor(() => expect(row()).toHaveTextContent('To review'));
      unmount();
      show();
      expect((await waiting()).getByText('To review')).toBeVisible();
    });

    it('is new again after a new revision', async () => {
      const { unmount } = await open();
      await waitFor(() => expect(row()).toHaveTextContent('To review'));
      unmount();
      show({}, { ...pending, revision: 2, history: [pending] });
      expect((await waiting()).getByText('New')).toBeVisible();
    });

    it('stays new while the revision of an alert is not there yet', async () => {
      const onShow = vi.fn(() => () => {});
      const target = { item: { kind: 'decision' as const, decisionId: '003', revision: 2 } };
      const { client, view } = show({}, pending, { target, onShow });
      expect(await screen.findByText(/Revision unavailable/)).toBeVisible();
      await waitFor(() => expect(onShow).toHaveBeenCalledOnce());
      expect(row()).toHaveTextContent('New');
      view.design!.decisions = [{ ...pending, revision: 2, history: [pending] }];
      act(() => invalidateTopic(client, 'projects'));
      await waitFor(() => expect(row()).toHaveTextContent('To review'));
      expect(onShow).toHaveBeenCalledOnce();
    });

    it('moves between the tabs with the arrow keys', async () => {
      const { user } = show();
      await user.click(await screen.findByRole('tab', { name: 'Design' }));
      await user.keyboard('{ArrowRight}');
      expect(screen.getByRole('tab', { name: /^Decisions/, selected: true })).toBeVisible();
      await user.keyboard('{ArrowLeft}');
      expect(screen.getByRole('tab', { name: 'Design', selected: true })).toBeVisible();
    });
  });

  it('attaches a question to a specific design edit without accepting it', async () => {
    const { user, request } = await open({ 'projects.review': () => null });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Comment on' }), 'schema');
    await user.type(
      screen.getByRole('textbox', { name: 'Discussion comment' }),
      'Does this allow zero?',
    );
    await user.click(button('Comment'));
    expect(request).toHaveBeenCalledWith('projects.review', {
      projectId: 'p1',
      command: {
        kind: 'comment',
        decisionId: '003',
        revision: 1,
        editId: 'schema',
        text: 'Does this allow zero?',
      },
    });
  });

  it('shows an earlier accepted diff independently of the current design', async () => {
    const { user, view, client } = show();
    await screen.findByRole('region', { name: 'Plan' });
    view.design!.sections = [
      {
        ...next,
        body: 'Count is now three',
        revision: 3,
        decisionId: null,
        history: [section, next],
      },
    ];
    view.design!.decisions = [{ ...pending, status: 'accepted' }];
    act(() => invalidateTopic(client, 'projects'));
    await user.click(
      await within(screen.getByRole('region', { name: 'Plan' })).findByRole('button', {
        name: /Output format · v3/,
      }),
    );
    expect(screen.getByText('Count is now three')).toBeVisible();
    await user.click(screen.getByText('Revision history'));
    await user.click(screen.getByText(/v2 · Output format/));
    await user.click(
      within(screen.getByRole('region', { name: 'Output format' })).getByRole('button', {
        name: /Export two items/,
      }),
    );
    expect(screen.getByRole('cell', { name: '2' }).closest('tr')).toHaveAttribute('data-sign', '+');
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  it('distinguishes a superseded revision from the accepted one', async () => {
    const { user, view, client } = await open();
    view.design!.decisions = [
      {
        ...pending,
        status: 'accepted',
        revision: 2,
        history: [pending],
        outcome: { at: 2000, memberId: 'owner', changeId: '42' },
      },
    ];
    act(() => invalidateTopic(client, 'projects'));
    expect(await screen.findByText(/Revision 2 was accepted/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    await user.click(button(/Review revision 2/));
    expect(screen.getByText(/accepted by You/)).toBeVisible();
  });

  it('shows three affected sessions and explains a phase-wide dependency on a prior decision', async () => {
    const { user } = await open(
      {},
      {
        ...pending,
        affected: ['writer', 'A', 'B', 'C'],
        proposal: { ...pending.proposal, amends: '001' },
        before: {
          ...before,
          phases: [
            { ...before.phases[0]!, links: { sectionIds: [], decisionIds: ['001'], files: [] } },
          ],
        },
      },
    );
    const group = within(screen.getByRole('region', { name: 'Affected sessions' }));
    expect(group.getByText(/Linked to all of decision 001/)).toBeVisible();
    expect(group.queryByText('C')).toBeNull();
    await user.click(group.getByRole('button', { name: 'Show more' }));
    expect(group.getByText('C')).toBeVisible();
  });

  it('keeps Markdown indentation so that an example mention stays code', async () => {
    const { user, request } = await open({ 'projects.review': () => null });
    await user.type(
      screen.getByRole('textbox', { name: 'Discussion comment' }),
      '    @agent check',
    );
    await user.click(button('Comment'));
    expect(request).toHaveBeenCalledWith('projects.review', {
      projectId: 'p1',
      command: { kind: 'comment', decisionId: '003', revision: 1, text: '    @agent check' },
    });
  });

  it('follows broad phase links through a replacement and a later amendment', async () => {
    const initial = {
      ...pending,
      id: '001',
      status: 'accepted' as const,
      proposal: { ...pending.proposal, title: 'Original format' },
    };
    const replaced = {
      ...initial,
      id: '002',
      proposal: { ...initial.proposal, replaces: '001', title: 'Replace the format' },
    };
    const latest = { ...pending, proposal: { ...pending.proposal, amends: '002' } };
    const snapshot = {
      ...before,
      phases: [
        { ...before.phases[0]!, links: { sectionIds: [], decisionIds: ['001'], files: [] } },
      ],
    };
    const { user } = await open({
      'projects.get': () =>
        projectView({
          steps: [step],
          sessionIds: ['writer'],
          design: {
            ...snapshot,
            decisions: [initial, replaced, { ...latest, before: snapshot }],
            files: [],
          },
        }),
    });
    expect(
      within(screen.getByRole('region', { name: 'Affected sessions' })).getByText(
        /Linked to all of decision 001/,
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(
      within(screen.getByRole('region', { name: 'Plan' })).getByRole('button', {
        name: /Replace the format/,
      }),
    ).toBeVisible();
  });
});

it('keeps design navigation in view and opens a section from the keyboard', async () => {
  const { user, client, view } = show();
  await screen.findByRole('region', { name: 'Plan' });
  view.design!.sections.push({
    ...section,
    id: 'policy',
    title: 'Upgrade policy',
    body: 'Preserve existing data',
  });
  act(() => invalidateTopic(client, 'projects'));
  await user.click(screen.getByRole('tab', { name: 'Design' }));
  const nav = within(screen.getByRole('navigation', { name: 'Design sections' }));
  const first = nav.getByRole('button', { name: /Output format/ });
  expect(first).toHaveAttribute('aria-current', 'true');
  first.focus();
  await user.keyboard('{ArrowDown}');
  expect(nav.getByRole('button', { name: /Upgrade policy/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  expect(screen.getByText('Preserve existing data')).toBeVisible();
  expect(screen.queryByRole('cell', { name: '1' })).toBeNull();
  await user.type(nav.getByRole('searchbox'), 'Output');
  expect(nav.queryByRole('button', { name: /Upgrade policy/ })).toBeNull();
  await user.click(nav.getByRole('button', { name: /Output format/ }));
  expect(screen.getByRole('cell', { name: '1' })).toBeVisible();
});

it('opens pending decisions first and keeps accepted decisions accessible beside the review', async () => {
  const { user, client, view } = show();
  await screen.findByRole('region', { name: 'Plan' });
  view.design!.decisions.push({
    ...pending,
    id: '004',
    status: 'accepted',
    proposal: { ...pending.proposal, title: 'Keep existing exports' },
  });
  act(() => invalidateTopic(client, 'projects'));
  await user.click(screen.getByRole('tab', { name: /^Decisions/ }));
  const nav = within(screen.getByRole('navigation', { name: 'Decisions' }));
  expect(nav.getByRole('button', { name: /Export two items/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await user.click(nav.getByRole('button', { name: /Keep existing exports/ }));
  expect(screen.getByRole('heading', { name: /Keep existing exports/ })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Impact' })).toHaveAttribute('aria-selected', 'true');
});

it('uses the session side tabs for repositories, versioned artifacts and project activity', async () => {
  const { user } = show();
  const tabs = within(await screen.findByRole('tablist', { name: 'Side column' }));
  expect(tabs.getByRole('tab', { name: 'Repositories' })).toHaveAttribute('aria-selected', 'true');
  await user.click(tabs.getByRole('tab', { name: 'Artifacts 1' }));
  expect(screen.getByRole('button', { name: /draft.md · v2/ })).toBeVisible();
  await user.keyboard('{ArrowRight}');
  expect(tabs.getByRole('tab', { name: 'Activity' })).toHaveFocus();
  const activity = within(screen.getByRole('region', { name: 'Activity' }));
  await user.click(activity.getByRole('button', { name: /Is this reversible/ }));
  expect(screen.getByRole('heading', { name: /Export two items/ })).toBeVisible();
});
