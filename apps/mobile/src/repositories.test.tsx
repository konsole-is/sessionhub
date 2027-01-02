import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';
import { samples } from './sessions';
import { destination } from './repositories';
import { repositoryRecord } from './git-items';
import { sessionWork } from './session-work';

afterEach(cleanup);

test.each([
  ['working', 'Draft', 'Open'],
  ['waiting', 'Draft', 'Open'],
  ['needs_you', 'Draft', 'Open'],
  ['idle', 'Merged', 'Closed'],
  ['ended', 'Merged', 'Closed'],
] as const)(
  'a prior completion report respects the %s session state in Git',
  (state, pull, issue) => {
    const finished = samples.find((s) => s.id === 'totals')!;
    const session = { ...finished, state };
    const { items } = repositoryRecord(session, sessionWork(session));
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 128, status: pull }),
        expect.objectContaining({ number: 119, status: issue }),
      ]),
    );
  },
);

test('the repository panel starts with open pull requests, reveals past work and opens an issue', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialPanel="Repositories" />);
  expect(screen.getByText('3 open')).toBeDefined();
  expect(screen.getByText('4 merged')).toBeDefined();
  expect(screen.queryByText('Define the icon safe area')).toBeNull();
  await user.click(screen.getByText('4 merged'));
  expect(screen.getByText('Define the icon safe area')).toBeDefined();
  await user.click(screen.getByText('sessionhub'));
  expect(screen.queryByText('Generate adaptive Android foregrounds')).toBeNull();
  await user.click(screen.getByText('sessionhub'));
  await user.click(screen.getByText('Issues'));
  await user.click(screen.getByLabelText(/Issue #80,/));
  expect(screen.getByText('sessionhub · Issue #80')).toBeDefined();
  await user.click(screen.getByLabelText('Back to repositories'));
  expect(screen.getByText('1 open')).toBeDefined();
  await user.click(screen.getByText('All'));
  expect(screen.getByText('4 open')).toBeDefined();
  expect(screen.getByText('5 merged or closed')).toBeDefined();
});
test('a project groups checkouts across machines and opens the Git item in its source session', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialProject="SessionHub" initialTab="Projects" />);
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  await user.click(screen.getByRole('tab', { name: 'Repositories' }));
  expect(screen.getAllByText('sessionhub')).toHaveLength(1);
  expect(screen.getByText('sessionhub-api')).toBeDefined();
  expect(screen.getByText('4 open')).toBeDefined();
  await user.click(screen.getByLabelText(/PR #92, Group notifications/));
  expect(screen.getByText('sessionhub · Pull request #92')).toBeDefined();
  expect(screen.getByText('feat/group-alerts')).toBeDefined();
  await user.click(screen.getByLabelText('Back to project'));
  await user.click(screen.getByText('Issues'));
  await user.click(screen.getByLabelText(/Issue #90,/));
  expect(screen.getByText('sessionhub · Issue #90')).toBeDefined();
  await user.click(screen.getByLabelText('Back to project'));
  expect(screen.getByLabelText(/Issue #90,/)).toBeDefined();
  expect(screen.queryByLabelText(/PR #92,/)).toBeNull();
});
test('the docked repository panel keeps the selected item, filters and folded history when resizing', async () => {
  const user = userEvent.setup();
  const view = (width: number) => <SessionWorkspace width={width} initialPanel="Repositories" />;
  const { rerender } = render(view(1120));
  await user.click(screen.getByText('4 merged'));
  await user.click(screen.getByLabelText(/PR #82,/));
  expect(screen.getByText('sessionhub · Pull request #82')).toBeDefined();
  expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
  await user.click(screen.getByLabelText('Back to Git list'));
  expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
  await user.click(screen.getByLabelText(/PR #82,/));
  rerender(view(390));
  await user.click(screen.getByText('4 merged'));
  expect(screen.queryByLabelText(/PR #82,/)).toBeNull();
  await user.click(screen.getByLabelText('Close activity panel'));
  expect(screen.getByText('sessionhub · Pull request #82')).toBeDefined();
});
test('a large project can search by repository and item even when a group is collapsed', async () => {
  const user = userEvent.setup();
  const repos = Array.from({ length: 5 }, (_, i) => ({
    ...samples[2]!,
    exampleId: 'search',
    id: String(i),
    title: 'Repair search ' + i,
    destination: destination('project-' + i),
  }));
  render(<SessionWorkspace width={390} initialProject="SessionHub" initialSessions={repos} />);
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  await user.click(screen.getByRole('tab', { name: 'Repositories' }));
  await user.click(screen.getByText('project-3'));
  const query = screen.getByLabelText('Find a repository, title or session');
  await user.type(query, 'PROJECT-3 Repair');
  expect(screen.getByLabelText(/PR #.*Repair search 3/)).toBeDefined();
  expect(screen.queryByText('project-4')).toBeNull();
  await user.clear(query);
  expect(screen.queryByLabelText(/PR #.*Repair search 3/)).toBeNull();
  expect(screen.getByText('project-4')).toBeDefined();
});
test('the shopping cart has its own linked pull requests and no stale filters from Git', async () => {
  const user = userEvent.setup();
  render(
    <SessionWorkspace
      width={390}
      initialPanel="Repositories"
      initialSessions={samples.filter((s) => s.id === 'cart')}
    />,
  );
  expect(screen.getByText('shopping-cart')).toBeDefined();
  expect(screen.getByText('2 open')).toBeDefined();
  await user.click(screen.getByLabelText(/PR #216,/));
  expect(screen.getByText('shopping-cart · Pull request #216')).toBeDefined();
  await user.click(screen.getByLabelText('Back to repositories'));
  await user.click(screen.getByText('Open Git'));
  await user.type(screen.getByLabelText('Search Git items'), 'no match');
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByText('Repositories'));
  await user.click(screen.getByLabelText(/PR #217,/));
  expect(screen.getByText('shopping-cart · Pull request #217')).toBeDefined();
});

test('the project keeps Git history after Clear without reopening archived sessions', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialTab="Projects" />);
  await user.click(screen.getByLabelText('Clear done sessions in Storefront'));
  await user.click(screen.getByLabelText('Clear stopped sessions in Storefront'));
  await user.click(screen.getByRole('button', { name: 'Clear' }));
  await user.click(screen.getByLabelText('Open project Storefront'));
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  await user.click(screen.getByRole('tab', { name: 'Repositories' }));
  await user.click(screen.getByText('1 merged'));
  const row = screen.getByLabelText(/PR #128,/);
  expect(screen.getByText('Archived · Check checkout totals')).toBeDefined();
  expect(row.getAttribute('aria-disabled')).toBe('true');
  await user.click(screen.getByText('Issues'));
  expect(screen.getByLabelText(/Issue #199,/)).toBeDefined();
  expect(screen.queryByLabelText('Open session Investigate stale carts')).toBeNull();
});
