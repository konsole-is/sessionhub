import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';

afterEach(cleanup);

function start(width = 390) {
  const user = userEvent.setup();
  const view = (size: number) => (
    <SessionWorkspace width={size} initialProject="SessionHub" initialTab="Projects" />
  );
  const { rerender } = render(view(width));
  return {
    user,
    resize: (size: number) => rerender(view(size)),
    button: (name: string) => user.click(screen.getByRole('button', { name })),
    tab: (name: string) => user.click(screen.getByRole('tab', { name })),
  };
}

test('Design searches sections, opens history and follows references to a decision', async () => {
  const { user, button, tab } = start();
  await button('More project views');
  await button('Design');
  expect(screen.getByText('Project-wide')).toBeDefined();
  await user.type(screen.getByLabelText('Search design sections'), 'unanswered');
  await button('Open section Unanswered questions');
  expect(screen.getByText('Supporting notes and examples')).toBeDefined();
  await button('Revision history');
  await button('Read version 1');
  expect(screen.getByText(/Only show the most recent question/)).toBeDefined();
  await button('Back to design sections');
  expect(screen.getByDisplayValue('unanswered')).toBeDefined();
  await button('Open section Unanswered questions');
  await button('References');
  expect(screen.getByText('Used by')).toBeDefined();
  expect(screen.getByText('Group notifications')).toBeDefined();
  await button('Open linked decision 014');
  expect(screen.getByText('Decision 014')).toBeDefined();
  await tab('Changes');
  await button('Open current design');
  expect(screen.getByText('Unanswered questions')).toBeDefined();
});
test('a folded decision keeps its search, selected revision and discussion draft and blocks an older verdict', async () => {
  const { user, button, tab, resize } = start(1024);
  await tab('Decisions');
  await user.type(screen.getByLabelText('Search decisions'), '014');
  await button('Open decision 014');
  await tab('Discussion');
  await user.type(screen.getByLabelText('Discussion comment'), 'Do both questions stay visible?');
  resize(390);
  expect(screen.getByDisplayValue('Do both questions stay visible?')).toBeDefined();
  await button('Proposal revision');
  await button('Revision 1');
  expect(screen.getByText('Superseded revision')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  expect(screen.queryByLabelText('Discussion comment')).toBeNull();
  await button('Review revision 2');
  expect(screen.getByDisplayValue('Do both questions stay visible?')).toBeDefined();
  await button('Back to decisions');
  expect(screen.getByDisplayValue('014')).toBeDefined();
});
test('a scoped comment and approval affect only the reviewed sample revision and update the design', async () => {
  const { user, button, tab } = start();
  await button('Review decision 014');
  await tab('Changes');
  expect(screen.getByText(/Keep every question until/)).toBeDefined();
  await button('Comment on Unanswered questions');
  await user.type(screen.getByLabelText('Discussion comment'), 'Looks good on a phone.');
  await button('Comment');
  expect(screen.getByText('Looks good on a phone.')).toBeDefined();
  await button('Accept');
  expect(screen.getByText('Accept decision 014 · Revision 2?')).toBeDefined();
  await button('Cancel');
  await button('Accept');
  await button('Confirm acceptance');
  expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  await button('More project views');
  await button('Design');
  await button('Open section Unanswered questions');
  expect(screen.getByText(/Keep every question until/)).toBeDefined();
  await tab('Overview');
  expect(screen.queryByLabelText('Review decision 014')).toBeNull();
  expect(screen.getByLabelText('Review decision 013')).toBeDefined();
});
test('rejecting with a comment keeps the design and moves the decision out of the review queue', async () => {
  const { user, button, tab } = start();
  await button('Review decision 014');
  await tab('Discussion');
  await user.type(screen.getByLabelText('Discussion comment'), 'Keep this small.');
  await button('Reject with comment');
  await button('Confirm rejection');
  expect(screen.getByText('Keep this small.')).toBeDefined();
  await button('Back to decisions');
  await button('Open decision 014');
  expect(screen.getByText('Rejected')).toBeDefined();
  await button('More project views');
  await button('Design');
  await button('Open section Unanswered questions');
  expect(screen.queryByText(/Keep every question until/)).toBeNull();
});
test('the impact panel uses the selected proposal and restores its discussion after opening a session', async () => {
  const { user, button, tab } = start();
  await tab('Decisions');
  await button('Open decision 014');
  await tab('Discussion');
  await user.type(screen.getByLabelText('Discussion comment'), 'Review this later');
  await button('Impact');
  expect(screen.getByText('Affected sessions')).toBeDefined();
  expect(screen.getByText('Related decisions')).toBeDefined();
  await button('Open affected session Group notifications');
  await button('Back to project');
  await button('Close activity panel');
  expect(screen.getByDisplayValue('Review this later')).toBeDefined();
  await button('Impact');
  await button('Open linked decision 012');
  expect(screen.getByText('Decision 012')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
});

test('reviewing two proposals in a row keeps each verdict and its own comments', async () => {
  const { user, button, tab } = start();
  await button('Review decision 014');
  await tab('Discussion');
  await user.type(screen.getByLabelText('Discussion comment'), 'Does this work offline?');
  await button('Ask my agent');
  expect(screen.getByText(/No agent was contacted/)).toBeDefined();
  await button('Accept');
  await button('Confirm acceptance');
  await tab('Overview');
  await button('Review decision 013');
  expect(screen.getByText('Decision 013')).toBeDefined();
  await tab('Discussion');
  expect(screen.queryByText(/Does this work offline/)).toBeNull();
  await button('Accept');
  await button('Confirm acceptance');
  await tab('Overview');
  expect(screen.queryByText(/Waiting for review/)).toBeNull();
  await button('More project views');
  await button('Design');
  await button('Open section Home screen artwork');
  expect(screen.getByText(/Export a transparent Android foreground/)).toBeDefined();
  await button('Decision 013');
  expect(screen.getByText('Accepted')).toBeDefined();
});

test('a project panel keeps the selected item visible as the space for the index shrinks', async () => {
  const { button, tab } = start(1024);
  await tab('Decisions');
  expect(screen.getByText('Decision 014')).toBeDefined();
  await button('Open project panel');
  expect(screen.getByText('Decision 014')).toBeDefined();
  expect(screen.getByLabelText('Open affected session Group notifications')).toBeDefined();
  await tab('Design');
  expect(screen.getByRole('button', { name: 'Revision history' })).toBeDefined();
  await button('Open linked decision 014');
  await button('Proposal revision');
  await button('Revision 1');
  await tab('Discussion');
  expect(screen.getByText(/What happens if a second question/)).toBeDefined();
  expect(screen.queryByText(/The new revision keeps both/)).toBeNull();
});

test('voice entry on an edit keeps the target and blocks sending or accepting before review', async () => {
  const { user, button, tab } = start();
  await button('Review decision 014');
  await tab('Changes');
  await button('Comment on Unanswered questions');
  await button('Start voice preview');
  expect(document.activeElement).toBe(screen.getByLabelText('Discussion comment'));
  await user.keyboard('What if there are three?');
  for (const name of ['Accept with comment', 'Reject with comment', 'Ask my agent', 'Comment']) {
    expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true');
  }
  expect(screen.getByLabelText('Stop voice preview')).toBeDefined();
  await button('Stop voice preview');
  expect(screen.getByDisplayValue('What if there are three?')).toBeDefined();
  await button('Comment');
  expect(screen.getByText('What if there are three?')).toBeDefined();
  expect(screen.getAllByText('Unanswered questions').length).toBeGreaterThan(1);
});

test('closing More keeps the decision draft and unfolding docks the current project tool', async () => {
  const { user, button, tab, resize } = start();
  expect(screen.queryByLabelText('Open project panel')).toBeNull();
  await button('Review decision 014');
  await tab('Discussion');
  await user.type(screen.getByLabelText('Discussion comment'), 'Keep the feed visible');
  await button('More project views');
  await button('Dismiss menu');
  expect(screen.getByDisplayValue('Keep the feed visible')).toBeDefined();
  await button('More project views');
  await button('Design');
  await tab('Activity');
  await button('More panel views');
  await button('References');
  expect(screen.getByText('Used by')).toBeDefined();
  resize(1024);
  expect(screen.getByRole('tab', { name: 'References', selected: true })).toBeDefined();
  expect(screen.queryByLabelText('More project views')).toBeNull();
  await button('Close project panel');
  expect(screen.getByLabelText('Open project panel')).toBeDefined();
});

test('the tablet has one project panel control for the current design section or decision', async () => {
  const { button, tab } = start(1024);
  await tab('Design');
  expect(screen.queryByRole('button', { name: 'References' })).toBeNull();
  expect(screen.getByLabelText('Open project panel').textContent).toContain('References');
  await button('Open project panel');
  expect(screen.getByRole('tab', { name: 'References', selected: true })).toBeDefined();
  await button('Close project panel');
  await tab('Decisions');
  expect(screen.queryByRole('button', { name: 'Impact' })).toBeNull();
  expect(screen.getByLabelText('Open project panel').textContent).toContain('Impact');
  await button('Open project panel');
  expect(screen.getByRole('tab', { name: 'Impact', selected: true })).toBeDefined();
});

test('the discussion composer keeps a draft while changing its target and clears it after sending', async () => {
  const { user, button, tab } = start();
  await button('Review decision 014');
  await tab('Discussion');
  await user.type(screen.getByLabelText('Discussion comment'), 'Please check the count');
  await button('Comment on');
  await button('Unanswered questions');
  expect(screen.getByDisplayValue('Please check the count')).toBeDefined();
  await button('Comment');
  expect(screen.getByText('Please check the count')).toBeDefined();
  expect(screen.getByDisplayValue('')).toBe(screen.getByLabelText('Discussion comment'));
  expect(screen.getByLabelText('Comment on').textContent).toContain('Entire proposal');
});

test('shared tabs stay available across project views and keep the open repository filter', async () => {
  const { button, tab } = start(1024);
  await button('Open project panel');
  await button('Issues');
  for (const page of ['Design', 'Decisions', 'Overview']) {
    await tab(page);
    expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
    expect(screen.getByLabelText(/Issue #90,/)).toBeDefined();
    if (page === 'Overview') {
      expect(screen.queryByLabelText('More panel views')).toBeNull();
      expect(screen.getByRole('tab', { name: 'Activity' })).toBeDefined();
      expect(screen.getByRole('tab', { name: 'Artifacts' })).toBeDefined();
    } else {
      await button('More panel views');
      expect(screen.getByRole('button', { name: 'Activity' })).toBeDefined();
      expect(screen.getByRole('button', { name: 'Artifacts' })).toBeDefined();
      await button('Dismiss menu');
    }
  }
  await tab('Activity');
  await tab('Design');
  expect(screen.getByRole('tab', { name: 'Activity', selected: true })).toBeDefined();
  await button('More panel views');
  expect(screen.getByRole('button', { name: 'Repositories' })).toBeDefined();
  await button('Dismiss menu');
  await tab('Plan');
  await tab('Decisions');
  expect(screen.getByRole('tab', { name: 'Plan', selected: true })).toBeDefined();
  await button('More panel views');
  await button('Artifacts');
  await tab('Overview');
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  expect(screen.queryByRole('tab', { name: 'Plan' })).toBeNull();
});

test('the phone drawer keeps the same project tools and adds context for Design and Decisions', async () => {
  const { button, tab } = start();
  for (const page of ['Design', 'Decisions']) {
    if (page === 'Design') {
      await button('More project views');
      await button('Design');
    } else await tab('Decisions');
    await tab('Activity');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Feed',
      'Artifacts',
      'Plan',
      'Repositories',
    ]);
    await button('More panel views');
    const tool = page === 'Design' ? 'References' : 'Impact';
    await button(tool);
    expect(screen.getByRole('tab', { name: tool, selected: true })).toBeDefined();
    await button('More panel views');
    await button('Repositories');
    expect(screen.getByText('sessionhub-api')).toBeDefined();
    await button('Close activity panel');
  }
});

test('wide project navigation keeps the decision draft while switching panel tabs and folding', async () => {
  const user = userEvent.setup();
  const view = (width: number) => (
    <SessionWorkspace
      width={width}
      hingeWidth={width === 744 ? 24 : 0}
      initialTab="Projects"
      initialProject="SessionHub"
      initialProjectPage="Decisions"
      projectNavigation
    />
  );
  const { rerender } = render(view(744));
  const tab = (name: string) => user.click(screen.getByRole('tab', { name }));
  const button = (name: string) => user.click(screen.getByRole('button', { name }));
  expect(screen.getByRole('tab', { name: 'Navigation', selected: true })).toBeDefined();
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
  await user.type(screen.getByLabelText('Search decisions'), '014');
  await button('Open decision 014');
  await tab('Discussion');
  await user.type(screen.getByLabelText('Discussion comment'), 'Keep this draft');
  await tab('Impact');
  expect(screen.queryByLabelText('Search decisions')).toBeNull();
  expect(screen.getByText('Affected sessions')).toBeDefined();
  await tab('Navigation');
  expect(screen.getByDisplayValue('014')).toBeDefined();
  await button('Close project panel');
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
  expect(screen.getByDisplayValue('Keep this draft')).toBeDefined();
  await button('Open project panel');
  rerender(view(390));
  expect(screen.queryByRole('tab', { name: 'Navigation' })).toBeNull();
  expect(screen.getByDisplayValue('Keep this draft')).toBeDefined();
  await button('Back to decisions');
  expect(screen.getByDisplayValue('014')).toBeDefined();
  rerender(view(1024));
  await tab('Design');
  expect(screen.getByRole('tab', { name: 'Navigation', selected: true })).toBeDefined();
  await button('Open section Unanswered questions');
  await tab('References');
  expect(screen.getByText('Used by')).toBeDefined();
  await tab('Navigation');
  expect(screen.getByLabelText('Search design sections')).toBeDefined();
});

test('a compact decision panel has a named navigation icon and keeps extra tools in More', async () => {
  const user = userEvent.setup();
  const view = (width: number) => (
    <SessionWorkspace
      width={width}
      hingeWidth={width === 1024 ? 0 : 24}
      initialTab="Projects"
      initialProject="SessionHub"
      initialProjectPage="Decisions"
      projectNavigation
    />
  );
  const { rerender } = render(view(1024));
  const tab = (name: string) => screen.getByRole('tab', { name });
  const press = (name: string) => user.click(screen.getByRole('button', { name }));
  expect(tab('Navigation').textContent).toBe('');
  expect(tab('Impact')).toBeDefined();
  expect(tab('Plan')).toBeDefined();
  expect(screen.queryByRole('tab', { name: 'Repositories' })).toBeNull();
  await user.click(tab('Discussion'));
  await user.type(screen.getByLabelText('Discussion comment'), 'Can we keep this?');
  await press('More panel views');
  expect(
    screen
      .getAllByRole('button', { name: /^(Repositories|Artifacts|Activity)$/ })
      .map((b) => b.textContent),
  ).toEqual(['Repositories', 'Artifacts']);
  expect(tab('Activity')).toBeDefined();
  await press('Repositories');
  expect(screen.getByLabelText(/PR #92, Group notifications/)).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Dismiss menu' })).toBeNull();
  rerender(view(744));
  expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
  await press('More panel views');
  expect(screen.getByRole('button', { name: 'Plan' })).toBeDefined();
  await press('Dismiss menu');
  await user.click(tab('Navigation'));
  expect(screen.getByDisplayValue('Can we keep this?')).toBeDefined();
  await user.click(tab('Design'));
  expect(tab('References').textContent).toBe('References');
  await press('More panel views');
  await press('Artifacts');
  await press('More panel views');
  rerender(view(1080));
  expect(screen.queryByLabelText('More panel views')).toBeNull();
  expect(screen.queryByLabelText('Dismiss menu')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  expect(tab('Repositories').textContent).toBe('Repositories');
});
