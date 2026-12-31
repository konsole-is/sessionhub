import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import {
  emptyProjectDesign,
  type DesignPhase,
  type ProjectView as ProjectData,
} from '@sessionhub/protocol';
import { NavigationContext, useNavigation } from '../../navigation.ts';
import { installBridge } from '../../test/bridge.ts';
import { projectDecision, projectStep, projectView, session } from '../../test/fixtures.ts';
import { prItem } from '../../test/git.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ProjectView } from './ProjectView.tsx';

const phase = (id: string, title: string, stepIds: string[]): DesignPhase => ({
  id,
  title,
  stepIds,
  links: { sectionIds: [], decisionIds: [], files: [] },
});
const pr = prItem(71);
const plan = projectView({
  sessionIds: ['s1'],
  steps: [
    projectStep({ id: 'a', title: 'Agree on the format', state: 'done' }),
    projectStep({
      id: 'b',
      title: 'Export command',
      state: 'doing',
      links: [{ kind: 'pr', url: pr.url, number: 71 }],
    }),
    projectStep({ id: 'c', title: 'Export button', state: 'done' }),
    projectStep({ id: 'd', title: 'Release notes', state: 'next' }),
  ],
  design: {
    ...emptyProjectDesign(),
    phases: [phase('format', 'Format', ['a']), phase('build', 'Build', ['b', 'c'])],
    decisions: [projectDecision()],
  },
});

const onOpenGitItem = vi.fn();
function Page() {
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
      <ProjectView
        projectId="p1"
        sessions={[session({ id: 's1', projectId: 'p1' })]}
        onOpenSession={vi.fn()}
        onOpenGitItem={onOpenGitItem}
      />
    </NavigationContext>
  );
}

async function show(view: ProjectData = plan) {
  installBridge({
    'projects.get': () => view,
    'git.get': () => ({ items: [pr], hosts: [], threads: [] }),
  });
  renderWithQueries(<Page />);
  await screen.findByRole('tab', { name: 'Overview' });
  return userEvent.setup();
}
const tab = (name: string | RegExp) => screen.getByRole('tab', { name });
const panel = () => within(screen.getByRole('region', { name: 'Plan' }));
const toggle = (name: RegExp) => panel().getByRole('button', { name });

it.each(['Design', /^Decisions/])(
  'has a Plan tab on %s, and none on the Overview',
  async (page) => {
    const user = await show();
    expect(screen.queryByRole('tab', { name: 'Plan' })).toBeNull();
    await user.click(tab(page));
    await user.click(tab('Plan'));
    expect(toggle(/Build/)).toBeVisible();
    await user.click(tab('Overview'));
    expect(screen.queryByRole('tab', { name: 'Plan' })).toBeNull();
    expect(tab('Repositories')).toHaveAttribute('aria-selected', 'true');
  },
);

it('shows the phases with their state and progress, and the steps of a phase in progress', async () => {
  const user = await show();
  await user.click(tab('Design'));
  await user.click(tab('Plan'));
  expect(within(toggle(/Format/)).getByRole('img', { name: 'Done' })).toBeVisible();
  expect(toggle(/Format/)).toHaveAttribute('aria-expanded', 'false');
  expect(within(toggle(/Build/)).getByRole('img', { name: '2 steps, 1 done' })).toBeVisible();
  expect(toggle(/Build/)).toHaveAttribute('aria-expanded', 'true');
  expect(panel().getByText('Export command')).toBeVisible();
  expect(panel().getByText('Release notes')).toBeVisible();
  expect(panel().queryByRole('textbox')).toBeNull();
});

it('keeps the plan and its open phases between Design and Decisions', async () => {
  const user = await show();
  await user.click(tab('Design'));
  await user.click(tab('Plan'));
  await user.click(toggle(/Format/));
  await user.click(toggle(/Build/));
  await user.click(tab(/^Decisions/));
  expect(tab('Plan')).toHaveAttribute('aria-selected', 'true');
  expect(toggle(/Format/)).toHaveAttribute('aria-expanded', 'true');
  expect(toggle(/Build/)).toHaveAttribute('aria-expanded', 'false');
});

it('opens the pull request of a step', async () => {
  const user = await show();
  await user.click(tab('Design'));
  await user.click(tab('Plan'));
  await user.click(await panel().findByRole('link', { name: /#71/ }));
  expect(onOpenGitItem).toHaveBeenCalledWith('s1', pr.url);
});

it('returns to the Plan tab with Back', async () => {
  const user = await show();
  await user.click(tab('Design'));
  await user.click(tab('Plan'));
  await user.click(tab('Overview'));
  await user.click(screen.getByRole('button', { name: 'Back' }));
  await act(async () => {});
  expect(tab('Design')).toHaveAttribute('aria-selected', 'true');
  expect(tab('Plan')).toHaveAttribute('aria-selected', 'true');
});

it('says that a plan without steps is empty', async () => {
  const user = await show(projectView());
  await user.click(tab('Design'));
  await user.click(tab('Plan'));
  expect(panel().getByText('The plan has no steps yet.')).toBeVisible();
});
