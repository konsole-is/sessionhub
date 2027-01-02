import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';

afterEach(cleanup);
const button = (name: string) => screen.getByRole('button', { name });
const tab = (name: string) => screen.getByRole('tab', { name });
const publicTab = () => tab('GitHub · Public');
const privateTab = () => tab('Codex · Private');
const thread = () => screen.getByLabelText('Open review on app.json line 13');
const agent = () => screen.getByLabelText('Message Codex');
const github = () => screen.getByLabelText('Reply on GitHub');
async function openThread() {
  const user = userEvent.setup();
  const view = render(<SessionWorkspace width={390} initialView="Git" />);
  await user.click(screen.getByLabelText(/Open pull request #84,/));
  await user.click(tab('Conversation'));
  await user.click(thread());
  return { user, view };
}

test('a review alert jumps to the exact line and returns from Changes with the private draft', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialTab="Alerts" />);
  await user.click(button('Review PR #84, app.json line 13'));
  expect(screen.getByText('sessionhub · PR #84')).toBeDefined();
  expect(privateTab().getAttribute('aria-selected')).toBe('true');
  await user.type(agent(), 'Check the mask');
  await user.click(button('Open in Changes'));
  expect(screen.getByLabelText('Add note on new line 13')).toBeDefined();
  await user.click(button('Back to review thread'));
  expect(screen.getByDisplayValue('Check the mask')).toBeDefined();
  await user.click(button('Back to sessions'));
  expect(button('Keep it')).toBeDefined();
});

test('public and private drafts stay with their own thread through dictation, navigation and folding', async () => {
  const { user, view } = await openThread();
  await user.click(button('Start voice preview'));
  await user.keyboard('Keep this private');
  await user.click(button('Stop voice preview'));
  await user.click(publicTab());
  expect((github() as HTMLTextAreaElement).value).toBe('');
  await user.click(button('Start voice preview'));
  await user.keyboard('Thanks');
  await user.click(button('Stop voice preview'));
  view.rerender(<SessionWorkspace width={1120} initialView="Git" />);
  expect(screen.getByDisplayValue('Thanks')).toBeDefined();
  await user.click(button('Back to conversation'));
  await user.click(screen.getByLabelText('Open review on src/brand.ts line 3'));
  expect(screen.queryByDisplayValue('Keep this private')).toBeNull();
  await user.click(publicTab());
  expect(screen.queryByDisplayValue('Thanks')).toBeNull();
  await user.click(button('Back to conversation'));
  await user.click(thread());
  view.rerender(<SessionWorkspace width={390} initialView="Git" />);
  expect(screen.getByDisplayValue('Keep this private')).toBeDefined();
  await user.click(publicTab());
  expect(screen.getByDisplayValue('Thanks')).toBeDefined();
});

test('an agent answer becomes an editable public draft and posting leaves GitHub resolution separate', async () => {
  const { user } = await openThread();
  await user.type(agent(), 'Private question about the mask');
  await user.click(button('Send privately'));
  await user.click(button('Use as GitHub draft'));
  expect(screen.queryByText('Private question about the mask')).toBeNull();
  const draft = (github() as HTMLTextAreaElement).value;
  expect(draft).toContain('66 dp');
  expect(draft).not.toContain('Private question');
  await user.clear(github());
  await user.type(github(), 'I checked both masks.');
  await user.click(button('Review reply'));
  expect(screen.getByLabelText('Confirm GitHub action').textContent).toContain(
    'I checked both masks.',
  );
  await user.click(button('Cancel'));
  expect(screen.getByDisplayValue('I checked both masks.')).toBeDefined();
  await user.click(button('Review reply'));
  await user.click(button('Post to GitHub'));
  expect(screen.getAllByText('I checked both masks.')).toHaveLength(1);
  expect(button('Resolve on GitHub')).toBeDefined();
  await user.click(privateTab());
  expect(screen.getByText('Private question about the mask')).toBeDefined();
  expect(screen.getByText('I checked both masks.')).toBeDefined();
});

test('resolving a private discussion keeps the GitHub thread open and an existing public draft safe', async () => {
  const { user } = await openThread();
  await user.click(publicTab());
  await user.type(github(), 'My own words');
  await user.click(privateTab());
  await user.type(agent(), 'Would this clip?');
  await user.click(button('Send privately'));
  expect(screen.queryByRole('button', { name: 'Use as GitHub draft' })).toBeNull();
  await user.click(button('Resolve discussion'));
  expect(button('Resolve on GitHub')).toBeDefined();
  await user.click(publicTab());
  expect(screen.getByDisplayValue('My own words')).toBeDefined();
});

test('GitHub resolution and reopening update only one waiting thread and preserve the active filter', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Git" />);
  await user.click(screen.getByLabelText(/Open pull request #84,/));
  await user.click(button('2 threads need you'));
  await user.click(thread());
  await user.click(button('Resolve on GitHub'));
  await user.click(button('Cancel'));
  await user.click(button('Resolve on GitHub'));
  await user.click(button('Confirm resolve'));
  await user.click(button('Back to conversation'));
  expect(screen.queryByLabelText('Open review on app.json line 13')).toBeNull();
  expect(screen.getByLabelText('Open review on src/brand.ts line 3')).toBeDefined();
  await user.click(button('All'));
  await user.click(thread());
  await user.click(button('Unresolve on GitHub'));
  await user.click(button('Confirm reopen'));
  await user.click(button('Back to conversation'));
  await user.click(button('Needs you'));
  expect(thread()).toBeDefined();
  await user.click(button('Back to Git list'));
  expect(screen.getByLabelText(/Open pull request #84,/)).toBeDefined();
});

test('fixing requires confirmation and only the selected automatic fix leaves the filter on acceptance', async () => {
  const { user } = await openThread();
  await user.type(agent(), 'Regenerate the mask');
  await user.click(button('Send to fix'));
  expect(screen.getByText(/push changes and post a fix report/)).toBeDefined();
  await user.click(button('Cancel'));
  expect(screen.getByDisplayValue('Regenerate the mask')).toBeDefined();
  await user.click(button('Send to fix'));
  await user.click(button('Confirm fix'));
  await user.click(button('Back to conversation'));
  await user.click(button('Auto-fixed'));
  await user.click(thread());
  await user.click(button('Accept fix'));
  await user.click(button('Back to conversation'));
  expect(screen.queryByLabelText('Open review on app.json line 13')).toBeNull();
  expect(screen.getByLabelText('Open review on src/brand.test.ts line 4')).toBeDefined();
});

test('a pending review survives the chat answer and a GitHub reply removes only that alert', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialTab="Alerts" />);
  await user.click(button('Keep it'));
  expect(screen.getByLabelText('Alerts, 5')).toBeDefined();
  await user.click(button('Review PR #84, app.json line 13'));
  await user.click(publicTab());
  await user.type(github(), 'Looks good.');
  await user.click(button('Review reply'));
  await user.click(button('Post to GitHub'));
  await user.click(button('Back to sessions'));
  expect(screen.queryByLabelText('Review PR #84, app.json line 13')).toBeNull();
  expect(button('Review PR #84, src/brand.ts line 3')).toBeDefined();
  expect(screen.getByLabelText('Alerts, 4')).toBeDefined();
});

test('a general pull request comment never goes to a line or includes the private chat', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Git" />);
  await user.click(screen.getByLabelText(/Open pull request #84,/));
  await user.click(tab('Conversation'));
  await user.click(button('Pull request discussion'));
  await user.type(agent(), 'Is the artwork done?');
  await user.click(button('Send privately'));
  await user.click(publicTab());
  await user.type(github(), 'Ready to review.');
  await user.click(button('Review reply'));
  const confirm = screen.getByLabelText('Confirm GitHub action');
  expect(confirm.textContent).toContain('sessionhub · PR #84 · General comment');
  expect(confirm.textContent).not.toContain('Is the artwork done?');
  await user.click(button('Post to GitHub'));
  expect(screen.queryByLabelText('Resolve on GitHub')).toBeNull();
  await user.click(button('Back to conversation'));
  await user.click(thread());
  expect(screen.queryByText('Ready to review.')).toBeNull();
});

test('reopening a previous automatic fix adds the right alert and keeps the selected pull request visible', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Git" />);
  await user.click(button('Filter Git by status'));
  await user.click(button('Auto-fixed'));
  await user.click(screen.getByLabelText(/Open pull request #83,/));
  await user.click(tab('Conversation'));
  await user.click(button('Open review on scripts/icons.ts line 28'));
  await user.click(button('Reopen'));
  await user.click(button('Confirm reopen'));
  expect(screen.getByText('sessionhub · PR #83')).toBeDefined();
  await user.click(button('Back to conversation'));
  await user.click(button('Back to Git list'));
  expect(screen.queryByLabelText(/Open pull request #83,/)).toBeNull();
  await user.click(button('Back to sessions'));
  await user.click(tab('Alerts, 7'));
  await user.click(button('Review PR #83, scripts/icons.ts line 28'));
  expect(screen.getByText('sessionhub · PR #83')).toBeDefined();
  expect(button('Resolve on GitHub')).toBeDefined();
});
