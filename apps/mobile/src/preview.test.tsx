import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { Preview, SessionWorkspace } from './preview';
import { groupSessions, samples } from './sessions';

afterEach(cleanup);

test('Home counts questions and review threads once and opens the same Alerts tab', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} activityTab phoneDrawers />);
  const button = (name: string) => screen.getByRole('button', { name });
  expect(screen.getByText('Review the app icon')).toBeDefined();
  expect(screen.queryByText(/Should we keep the pink octopus/)).toBeNull();
  expect(screen.queryByText('Keep it')).toBeNull();
  expect(screen.queryByText('Review threads')).toBeNull();
  expect(screen.getByLabelText('Alerts, 6')).toBeDefined();
  await user.click(button('6 items need you'));
  expect(screen.getByRole('tab', { name: 'Alerts, 6', selected: true })).toBeDefined();
  expect(screen.getByRole('heading', { name: 'Agent requests' })).toBeDefined();
  expect(button('Review threads')).toBeDefined();
  await user.click(button('Review PR #84, app.json line 13'));
  expect(screen.getByText('sessionhub · PR #84')).toBeDefined();
  await user.click(button('Back to Home'));
  await user.click(button('6 items need you'));
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.getByRole('tab', { name: 'Chat', selected: true })).toBeDefined();
  await user.click(button('Keep it'));
  await user.click(button('Back to Home'));
  expect(screen.getByLabelText('Alerts, 5')).toBeDefined();
  expect(button('5 items need you')).toBeDefined();
});

test('opening Alerts in the session drawer keeps the draft and shows all requests', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Chat" activityTab phoneDrawers />);
  const press = (name: string) => user.click(screen.getByRole('button', { name }));
  const reply = screen.getByLabelText('Reply to agent');
  await user.type(reply, 'Try this');
  await press('Open sessions');
  await user.type(screen.getByLabelText('Search sessions and projects'), 'checkout');
  await press('6 items need you');
  expect(screen.getByRole('button', { name: /Review the app icon/ })).toBeDefined();
  expect(screen.getByRole('button', { name: /Choose a checkout layout/ })).toBeDefined();
  await press('Close sessions');
  expect(screen.getByDisplayValue('Try this')).toBe(reply);
});

test('Home hides the count after the last question is answered and keeps the session', async () => {
  const user = userEvent.setup();
  render(<Preview initialSessions={[{ ...samples[0]!, id: 'one-question' }]} />);
  await user.click(screen.getByRole('button', { name: '1 item needs you' }));
  await user.click(screen.getByRole('button', { name: 'Keep it' }));
  expect(screen.getByText('You are all caught up.')).toBeDefined();
  await user.click(screen.getByRole('tab', { name: 'Home' }));
  expect(screen.queryByRole('button', { name: /items? needs? you/i })).toBeNull();
  expect(screen.getByText('Review the app icon')).toBeDefined();
  expect(screen.getByText('Working')).toBeDefined();
});

test('open a request, inspect the image and answer only that request', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  await user.click(screen.getByText('Alerts'));
  await user.click(screen.getByText('Review the app icon'));
  await user.click(screen.getByText('icon.png'));
  expect(screen.getByRole('img', { name: 'SessionHub app icon' })).toBeDefined();
  await user.click(screen.getByLabelText('Close image'));
  const reply = screen.getByLabelText('Reply to agent');
  await user.type(reply, '   ');
  expect(screen.getByLabelText('Send reply').getAttribute('aria-disabled')).toBe('true');
  await user.type(reply, 'Keep this one.');
  await user.click(screen.getByLabelText('Send reply'));
  expect(screen.getByText('Keep this one.')).toBeDefined();
  await user.click(screen.getByLabelText('Back to sessions'));
  expect(screen.queryByText('Review the app icon')).toBeNull();
  expect(screen.getByText('Choose a checkout layout')).toBeDefined();
  await user.click(screen.getByText('Home'));
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.getByText('Keep this one.')).toBeDefined();
});

test('keep searches and drafts when switching sessions without leaking a draft', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  await user.type(screen.getByLabelText('Search sessions and projects'), 'STOREFRONT');
  expect(screen.queryByText('Review the app icon')).toBeNull();
  await user.click(screen.getByText('Choose a checkout layout'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Compact please');
  await user.click(screen.getByLabelText('Back to sessions'));
  expect(screen.queryByText('Review the app icon')).toBeNull();
  await user.click(screen.getByLabelText('Clear search'));
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.queryByDisplayValue('Compact please')).toBeNull();
  await user.click(screen.getByLabelText('Back to sessions'));
  await user.click(screen.getByText('Choose a checkout layout'));
  expect(screen.getByDisplayValue('Compact please')).toBeDefined();
});

test('Projects groups requests with their project and identifies the ones that need a reply', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  await user.click(screen.getByText('Projects'));
  expect(screen.getAllByText('Needs you')).toHaveLength(2);
  expect(screen.getAllByText('Storefront')).toHaveLength(1);
  expect(screen.queryByText('Draft release notes')).toBeNull();
  await user.type(screen.getByLabelText('Search sessions and projects'), 'missing');
  expect(screen.getByText('No matching sessions')).toBeDefined();
});

test('SessionHub stays searchable with either spelling of the name', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  expect(screen.getAllByText('SessionHub').length).toBeGreaterThan(0);
  const search = screen.getByLabelText('Search sessions and projects');
  for (const name of ['SessionHub', 'session hub']) {
    await user.clear(search);
    await user.type(search, name);
    expect(screen.getByText('Review the app icon')).toBeDefined();
    expect(screen.queryByText('Choose a checkout layout')).toBeNull();
  }
});

test('the mic toggles a voice preview without changing or sending the draft', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  await user.click(screen.getByText('Review the app icon'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Keep the octopus');
  await user.click(screen.getByLabelText('Start voice preview'));
  expect(screen.getByText('0:00')).toBeDefined();
  expect(screen.getByLabelText('Send reply').getAttribute('aria-disabled')).toBe('true');
  await user.click(screen.getByLabelText('Stop voice preview'));
  expect(screen.queryByText('0:00')).toBeNull();
  expect(screen.getByDisplayValue('Keep the octopus')).toBeDefined();
  expect(screen.getByText('Needs you')).toBeDefined();
});

test('choose the second answer in Alerts and stay on the remaining questions', async () => {
  const user = userEvent.setup();
  render(<Preview initialTab="Alerts" />);
  expect(screen.getByRole('button', { name: 'Keep it' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Try another icon' }));
  expect(screen.queryByText('Review the app icon')).toBeNull();
  expect(screen.getByText('Choose a checkout layout')).toBeDefined();
  expect(screen.getByLabelText('Alerts, 5')).toBeDefined();
  await user.click(screen.getByText('Home'));
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.getByText('Try another icon')).toBeDefined();
  expect(screen.queryByText('Keep it')).toBeNull();
  expect(screen.getByText('Working')).toBeDefined();
});

test('choosing in chat keeps an unsent draft and removes the buttons for the answered question', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  await user.click(screen.getByText('Review the app icon'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Try more contrast too');
  await user.click(screen.getByRole('button', { name: 'Keep it' }));
  expect(screen.getByText('Keep it')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Keep it' })).toBeNull();
  expect(screen.getByDisplayValue('Try more contrast too')).toBeDefined();
  await user.click(screen.getByLabelText('Back to sessions'));
  expect(screen.queryByText('Try another icon')).toBeNull();
});

test('show only the options supplied for a pending question, never for a permission', async () => {
  const user = userEvent.setup();
  const request = { ...samples[0]!, id: 'standalone-question' };
  render(
    <Preview
      initialTab="Alerts"
      initialSessions={[
        { ...request, attentionOptions: ['Use the original'] },
        {
          ...request,
          id: 'permission',
          attentionKind: 'permission',
          attentionOptions: ['Approve'],
        },
        { ...request, id: 'empty', attentionOptions: [] },
        { ...request, id: 'working', state: 'working', attentionOptions: ['Obsolete'] },
      ]}
    />,
  );
  expect(screen.queryByText('Approve')).toBeNull();
  expect(screen.queryByText('Obsolete')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Use the original' }));
  expect(screen.getByLabelText('Alerts, 2')).toBeDefined();
});

test('a question with no suggestions accepts a custom reply', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  await user.click(screen.getByText('Choose a checkout layout'));
  expect(screen.queryByText('Keep it')).toBeNull();
  await user.type(screen.getByLabelText('Reply to agent'), 'Keep the total visible.');
  await user.click(screen.getByLabelText('Send reply'));
  expect(screen.getByText('Keep the total visible.')).toBeDefined();
});

test('unfolding a session keeps its draft, search and attachment when folding back', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={390} />);
  await user.type(screen.getByLabelText('Search sessions and projects'), 'Codex');
  await user.click(screen.getByText('Review the app icon'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Keep the octopus');
  rerender(<SessionWorkspace width={720} />);
  expect(screen.getByDisplayValue('Codex')).toBeDefined();
  expect(screen.getByDisplayValue('Keep the octopus')).toBeDefined();
  expect(screen.queryByLabelText('Back to sessions')).toBeNull();
  await user.click(screen.getByText('icon.png'));
  rerender(<SessionWorkspace width={390} />);
  expect(screen.getByLabelText('Close image')).toBeDefined();
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
  await user.click(screen.getByLabelText('Close image'));
  expect(screen.getByDisplayValue('Keep the octopus')).toBeDefined();
  await user.click(screen.getByLabelText('Back to sessions'));
  expect(screen.getByDisplayValue('Codex')).toBeDefined();
});

test('a wide window previews the first question without opening it on a folded phone', () => {
  const { rerender } = render(<SessionWorkspace width={820} />);
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
  expect(screen.getAllByRole('button', { name: 'Keep it' })).toHaveLength(1);
  rerender(<SessionWorkspace width={360} />);
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
  expect(screen.queryByLabelText('Reply to agent')).toBeNull();
  expect(screen.getByLabelText('Alerts, 6')).toBeDefined();
});

test('switching sessions on a tablet isolates their drafts and a narrow window keeps the selected one', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={1024} />);
  await user.type(screen.getByLabelText('Reply to agent'), 'First draft');
  await user.click(screen.getByText('Choose a checkout layout'));
  expect(screen.queryByDisplayValue('First draft')).toBeNull();
  await user.type(screen.getByLabelText('Reply to agent'), 'Second draft');
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.getByDisplayValue('First draft')).toBeDefined();
  rerender(<SessionWorkspace width={640} fontScale={1.6} />);
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
  expect(screen.getByDisplayValue('First draft')).toBeDefined();
});

test('empty tablet search shows a single result message and does not keep an unrelated preview', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={820} />);
  await user.type(screen.getByLabelText('Search sessions and projects'), 'nowhere');
  expect(screen.getByText('No matching sessions')).toBeDefined();
  expect(screen.queryByLabelText('Reply to agent')).toBeNull();
  await user.click(screen.getByLabelText('Clear search'));
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
});

test('hiding the sidebar gives the selected chat the whole window and restores the filtered list', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={1024} />);
  await user.type(screen.getByLabelText('Search sessions and projects'), 'Codex');
  await user.click(screen.getByText('Search across projects'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Keep the filter');
  await user.click(screen.getByRole('button', { name: 'Hide sidebar', expanded: true }));
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
  expect(screen.queryByText('Projects')).toBeNull();
  expect(screen.getByText('Search across projects')).toBeDefined();
  expect(screen.getByDisplayValue('Keep the filter')).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Show sidebar', expanded: false }));
  expect(screen.getByDisplayValue('Codex')).toBeDefined();
  expect(screen.getByDisplayValue('Keep the filter')).toBeDefined();
  expect(screen.queryByText('Choose a checkout layout')).toBeNull();
});

test('hiding the sidebar keeps the previewed session open across folds and leaves phone Back usable', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={720} />);
  await user.click(screen.getByLabelText('Hide sidebar'));
  rerender(<SessionWorkspace width={390} />);
  expect(screen.getByText('Review the app icon')).toBeDefined();
  expect(screen.queryByLabelText('Show sidebar')).toBeNull();
  expect(screen.getByLabelText('Back to sessions')).toBeDefined();
  rerender(<SessionWorkspace width={720} />);
  expect(screen.getByLabelText('Show sidebar')).toBeDefined();
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
  rerender(<SessionWorkspace width={390} />);
  await user.click(screen.getByLabelText('Back to sessions'));
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
  rerender(<SessionWorkspace width={720} />);
  expect(screen.getByLabelText('Hide sidebar')).toBeDefined();
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
});

test('the sidebar can hide and return while an attachment stays open', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={820} />);
  await user.click(screen.getByText('icon.png'));
  await user.click(screen.getByLabelText('Hide sidebar'));
  expect(screen.getByRole('img', { name: 'SessionHub app icon' })).toBeDefined();
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
  await user.click(screen.getByLabelText('Show sidebar'));
  expect(screen.getByLabelText('Close image')).toBeDefined();
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
});

test('a session opens Activity, its shared image and repository without losing the chat draft', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} />);
  await user.click(screen.getByText('Review the app icon'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Try it on dark');
  await user.click(screen.getByLabelText('Open activity panel'));
  expect(screen.getByText('Session started')).toBeDefined();
  await user.click(screen.getByText('Artifacts'));
  await user.click(screen.getByText('icon.png'));
  await user.click(screen.getByLabelText('Close image'));
  await user.click(screen.getByText('Repositories'));
  await user.click(screen.getByText('Open Git'));
  expect(screen.getByRole('tab', { name: 'Pull requests', selected: true })).toBeDefined();
  await user.click(screen.getByText('Chat'));
  expect(screen.getByDisplayValue('Try it on dark')).toBeDefined();
});

test('the panel docks next to a wide chat and answering its pending question clears only that request', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={1180} />);
  await user.click(screen.getByLabelText('Open activity panel'));
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
  expect(screen.getByText('Session started')).toBeDefined();
  rerender(<SessionWorkspace width={390} />);
  expect(screen.queryByLabelText('Reply to agent')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Keep it' }));
  expect(screen.queryByRole('button', { name: 'Try another icon' })).toBeNull();
  await user.click(screen.getByLabelText('Close activity panel'));
  expect(screen.getByText('Keep it')).toBeDefined();
  await user.click(screen.getByLabelText('Back to sessions'));
  expect(screen.getByLabelText('Alerts, 5')).toBeDefined();
});

test('the terminal preview separates shell input from the agent draft and runs only sample commands', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} />);
  await user.click(screen.getByText('Review the app icon'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Check the icon');
  expect(screen.queryByText('Terminal')).toBeNull();
  expect(screen.queryByText('Changes')).toBeNull();
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Terminal'));
  expect(screen.getByText('Agent')).toBeDefined();
  expect(screen.queryByLabelText('Sample command')).toBeNull();
  expect(screen.getByDisplayValue('Check the icon')).toBeDefined();
  await user.click(screen.getByLabelText('Add shell'));
  const input = screen.getByLabelText('Sample command');
  await user.type(input, 'git status');
  await user.click(screen.getByLabelText('Run sample command'));
  expect(screen.getByText(/On branch feat\/app-icon/)).toBeDefined();
  await user.type(input, 'unsupported');
  await user.click(screen.getByLabelText('Run sample command'));
  expect(screen.getByText(/Unknown sample command/)).toBeDefined();
  await user.click(screen.getByText('Chat'));
  expect(screen.getByDisplayValue('Check the icon')).toBeDefined();
});

test('a file opened from More keeps its review and local note through resizing and session changes', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={390} />);
  await user.click(screen.getByText('Review the app icon'));
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Changes'));
  await user.click(screen.getByText('app.json'));
  await user.click(screen.getByLabelText('Add note on new line 5'));
  await user.type(screen.getByLabelText('Line note'), 'Check transparency');
  await user.click(screen.getByText('Save note'));
  await user.click(screen.getByLabelText('Mark file reviewed'));
  rerender(<SessionWorkspace width={1180} />);
  expect(screen.getByText('Check transparency')).toBeDefined();
  expect(screen.getByLabelText('Mark file unreviewed')).toBeDefined();
  await user.click(screen.getByText('Choose a checkout layout'));
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Changes'));
  expect(screen.queryByText('Check transparency')).toBeNull();
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.getByText('Check transparency')).toBeDefined();
  rerender(<SessionWorkspace width={390} />);
  await user.click(screen.getByLabelText('Back to changed files'));
  expect(screen.getByText('1 of 3 reviewed')).toBeDefined();
});

test('settings change code display and return to the same file', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} />);
  await user.click(screen.getByText('Review the app icon'));
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Changes'));
  await user.click(screen.getByText('app.json'));
  await user.click(screen.getByLabelText('Settings'));
  await user.click(screen.getByText('Large'));
  await user.click(screen.getByLabelText('Wrap long lines'));
  await user.click(screen.getByLabelText('Close settings'));
  expect(screen.getByLabelText('Mark file reviewed')).toBeDefined();
  await user.click(screen.getByLabelText('Settings'));
  expect(screen.getByRole('radio', { name: 'Large', checked: true })).toBeDefined();
  expect(screen.getByRole('switch', { name: 'Wrap long lines', checked: false })).toBeDefined();
});

test('opening Activity keeps the tablet diff visible and a draft note survives a folded panel', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={1024} />);
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Changes'));
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByLabelText('Add note on new line 5'));
  await user.type(screen.getByLabelText('Line note'), 'How does it scale?');
  rerender(<SessionWorkspace width={390} />);
  expect(screen.getByText('Session started')).toBeDefined();
  await user.click(screen.getByLabelText('Close activity panel'));
  expect(screen.getByDisplayValue('How does it scale?')).toBeDefined();
  await user.click(screen.getByText('Save note'));
  await user.click(screen.getByText('Git'));
  await user.click(screen.getByText('Reviews'));
  await user.click(screen.getByText('How does it scale?'));
  expect(screen.getByLabelText('Edit note on new line 5')).toBeDefined();
});

test('a linked issue opens the pending question even after an agent has posted a later update', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} />);
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.getByText(/I also checked the icon/)).toBeDefined();
  await user.click(screen.getByText('Git'));
  await user.click(screen.getByText('Issues'));
  await user.click(screen.getByLabelText(/Open issue #80,/));
  await user.click(screen.getByText('Open question'));
  await user.click(screen.getByRole('button', { name: 'Keep it' }));
  await user.click(screen.getByLabelText('Close activity panel'));
  expect(screen.queryByText('Open question')).toBeNull();
  expect(screen.getByText('View discussion')).toBeDefined();
});

test('agent terminal shares chat and voice while explicitly added shells keep separate drafts and output', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Terminal" />);
  expect(screen.queryByText('Shell 1')).toBeNull();
  await user.click(screen.getByLabelText('Start voice preview'));
  await user.click(screen.getByLabelText('Stop voice preview'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Ship the pink one');
  await user.click(screen.getByLabelText('Send reply'));
  await user.click(screen.getByLabelText('Add shell'));
  await user.click(screen.getByText('pwd'));
  await user.type(screen.getByLabelText('Sample command'), 'first');
  await user.click(screen.getByLabelText('Add shell'));
  expect(screen.queryByDisplayValue('first')).toBeNull();
  expect(screen.queryByText('$ pwd')).toBeNull();
  await user.type(screen.getByLabelText('Sample command'), 'second');
  await user.click(screen.getByText('Shell 1'));
  expect(screen.getByDisplayValue('first')).toBeDefined();
  expect(screen.getByText('$ pwd')).toBeDefined();
  await user.click(screen.getByLabelText('Close Shell 1'));
  expect(screen.getByDisplayValue('second')).toBeDefined();
  await user.click(screen.getByText('Chat'));
  expect(screen.getByText('Ship the pink one')).toBeDefined();
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Terminal'));
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
  expect(screen.queryByText('Shell 1')).toBeNull();
  await user.click(screen.getByText('Shell 2'));
  expect(screen.getByDisplayValue('second')).toBeDefined();
  await user.click(screen.getByLabelText('Close Shell 2'));
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
});

test('Git opens a list of pull requests, filters by number and keeps the selected item across widths', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={390} initialView="Git" />);
  expect(screen.getAllByRole('button', { name: /Open pull request #/ }).length).toBeGreaterThan(4);
  expect(screen.queryByText('Checks')).toBeNull();
  await user.type(screen.getByLabelText('Search Git items'), '#83');
  await user.click(screen.getByLabelText(/Open pull request #83,/));
  await user.click(screen.getByText('Checks'));
  expect(screen.getByText('Build preview')).toBeDefined();
  rerender(<SessionWorkspace width={1100} initialView="Git" />);
  expect(screen.getByDisplayValue('#83')).toBeDefined();
  expect(screen.getByText('Build preview')).toBeDefined();
  rerender(<SessionWorkspace width={390} initialView="Git" />);
  await user.click(screen.getByLabelText('Back to Git list'));
  expect(screen.getByDisplayValue('#83')).toBeDefined();
  await user.clear(screen.getByLabelText('Search Git items'));
  await user.click(screen.getByLabelText(/Open pull request #84,/));
  expect(screen.getByRole('tab', { name: 'Summary', selected: true })).toBeDefined();
  expect(screen.getByText('feat/app-icon')).toBeDefined();
  await user.click(screen.getByText('View changes'));
  expect(screen.getByText('app.json')).toBeDefined();
});

test('Phases in the activity panel links to the correct pull request and file', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Chat" />);
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByText('Phases'));
  expect(screen.getByText('Confirm the final artwork')).toBeDefined();
  await user.click(screen.getByText('Pull request #84'));
  expect(screen.getByText('feat/app-icon')).toBeDefined();
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByText('Phases'));
  await user.click(screen.getByText('app.json'));
  expect(screen.getByLabelText('Mark file reviewed')).toBeDefined();
});

test('New opens a local preview chat on the chosen computer with no invented work or shell', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} />);
  await user.click(screen.getByLabelText('New session'));
  await user.click(screen.getByLabelText('Choose computer'));
  await user.click(screen.getByRole('radio', { name: 'Laptop' }));
  await user.click(screen.getByLabelText('Select ~/projects/storefront'));
  expect(screen.getByLabelText('Create session').getAttribute('aria-disabled')).toBe('true');
  await user.click(screen.getByLabelText('Choose project'));
  await user.click(screen.getByRole('radio', { name: 'Storefront' }));
  await user.click(screen.getByLabelText('Choose agent'));
  await user.click(screen.getByRole('radio', { name: 'Antigravity' }));
  await user.type(screen.getByLabelText('First prompt'), 'Check my receipts');
  await user.click(screen.getByLabelText('Create session'));
  expect(screen.getByText('Storefront · Laptop')).toBeDefined();
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
  await user.click(screen.getByText('Git'));
  expect(screen.getByText('No pull requests or issues yet.')).toBeDefined();
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Changes'));
  expect(screen.getByText('No changed files yet.')).toBeDefined();
  await user.click(screen.getByLabelText('Back to sessions'));
  await user.click(screen.getByText('Projects'));
  expect(screen.getByText('Check my receipts')).toBeDefined();
});

test('Overview summarizes progress and leaves branches and file review to their own views', async () => {
  render(<SessionWorkspace width={390} initialView="Overview" />);
  expect(screen.getByText('Summary')).toBeDefined();
  expect(screen.getByText(/The icon passed/)).toBeDefined();
  expect(screen.queryByText('View changes')).toBeNull();
  expect(screen.queryByText('View branch')).toBeNull();
  expect(screen.queryByText('feat/app-icon')).toBeNull();
});
test('Artifacts starts with one list of files and links and keeps the selected filter through a fold', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={390} initialView="Overview" />);
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByText('Artifacts'));
  expect(screen.getByText('icon.png')).toBeDefined();
  expect(screen.getByText('App icon guidelines')).toBeDefined();
  expect(screen.queryByText('app.json')).toBeNull();
  expect(screen.queryByText('Shared files')).toBeNull();
  expect(screen.queryByText('Related changes')).toBeNull();
  await user.click(screen.getByText('Links'));
  expect(screen.queryByText('icon.png')).toBeNull();
  rerender(<SessionWorkspace width={1100} initialView="Overview" />);
  expect(screen.getByText('App icon guidelines')).toBeDefined();
  expect(screen.queryByText('icon.png')).toBeNull();
  await user.click(screen.getByText('Files'));
  expect(screen.queryByText('App icon guidelines')).toBeNull();
  expect(screen.getByText('icon.png')).toBeDefined();
  await user.click(screen.getByText('All'));
  expect(screen.getByText('App icon guidelines')).toBeDefined();
});
test('unfolded Phases docks beside chat and expands nested project steps', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={720} initialView="Chat" />);
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByText('Phases'));
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
  await user.click(screen.getByText('Prepare the artwork'));
  expect(screen.getByText('Export the icon at 1024 px')).toBeDefined();
  await user.click(screen.getByText('Prepare the artwork'));
  expect(screen.queryByText('Export the icon at 1024 px')).toBeNull();
  await user.click(screen.getByLabelText('Close activity panel'));
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
});

test('the Git status filters narrow pull requests without changing the item type', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Git" />);
  await user.click(screen.getByLabelText('Filter Git by status'));
  await user.click(screen.getByRole('button', { name: 'Auto-fixed' }));
  expect(screen.getAllByLabelText(/Open pull request #/)).toHaveLength(3);
  expect(screen.getByLabelText(/Open pull request #84,/)).toBeDefined();
  expect(screen.getByLabelText(/Open pull request #83,/)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Auto-fixed' }));
  await user.click(screen.getByRole('button', { name: 'Waits for me' }));
  expect(screen.getByLabelText(/Open pull request #84,/)).toBeDefined();
  expect(screen.queryByLabelText(/Open pull request #83,/)).toBeNull();
  await user.click(screen.getByText('Issues'));
  expect(screen.getByLabelText(/Open issue #80,/)).toBeDefined();
});
test('opening a file takes over the screen and closing it restores the Artifacts filter', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Chat" />);
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByText('Artifacts'));
  await user.click(screen.getByText('Files'));
  await user.click(screen.getByText('icon-review.md'));
  expect(screen.queryByRole('tab', { name: 'Artifacts' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'icon-review.md' })).toBeDefined();
  expect(screen.getByText(/All six previews/)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Close file' }));
  expect(screen.queryByText(/All six previews/)).toBeNull();
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Files', pressed: true })).toBeDefined();
  expect(screen.queryByText('App icon guidelines')).toBeNull();
});
test('a new project starts a session in its own folder and the preview keeps it in Projects', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialSessions={[]} />);
  await user.click(screen.getByLabelText('New session'));
  await user.click(screen.getByText('Open a folder'));
  await user.type(screen.getByLabelText('Folder name'), 'day-planner');
  await user.click(screen.getByText('Use folder'));
  await user.click(screen.getByLabelText('Choose project'));
  await user.click(screen.getByText('New project'));
  await user.type(screen.getByLabelText('First prompt'), 'Design the calendar');
  expect(screen.getByLabelText('Create session').getAttribute('aria-disabled')).toBe('true');
  await user.type(screen.getByLabelText('Project name'), 'Day planner');
  await user.click(screen.getByLabelText('Create session'));
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Terminal'));
  expect(screen.getByText(/~\/projects\/day-planner/)).toBeDefined();
  expect(screen.queryByText(/pnpm icons/)).toBeNull();
  await user.click(screen.getByLabelText('Back to sessions'));
  await user.click(screen.getByText('Projects'));
  expect(screen.getByText('Day planner')).toBeDefined();
  expect(screen.getByText('Design the calendar')).toBeDefined();
});

test('the three dots have no text and show the active secondary view only inside the menu', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={1024} initialView="Changes" />);
  const more = () => screen.getByRole('button', { name: 'More session views' });
  expect(more().textContent).toBe('');
  expect(screen.queryByText('Changes')).toBeNull();
  await user.click(more());
  expect(screen.getByRole('button', { name: 'Changes' }).getAttribute('aria-pressed')).toBe('true');
  await user.click(screen.getByText('Terminal'));
  rerender(<SessionWorkspace width={390} />);
  expect(more().textContent).toBe('');
  expect(screen.queryByText('Terminal')).toBeNull();
  expect(screen.getByLabelText('Add shell')).toBeDefined();
  await user.click(more());
  expect(screen.getByRole('button', { name: 'Terminal' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
  await user.click(screen.getByLabelText('Dismiss menu'));
  await user.click(screen.getByText('Chat'));
  expect(more().textContent).toBe('');
});

test('find a checkout by name or path among fifty repositories and keep its location separate from the project', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} />);
  await user.click(screen.getByLabelText('New session'));
  expect(screen.getByText('50 repositories')).toBeDefined();
  const search = screen.getByLabelText('Search repositories');
  await user.type(search, 'DASHBOARD');
  expect(screen.getByLabelText('Select ~/projects/acme/dashboard')).toBeDefined();
  expect(screen.getByLabelText('Select ~/projects/labs/dashboard')).toBeDefined();
  await user.clear(search);
  await user.type(search, 'labs/dash');
  expect(screen.queryByLabelText('Select ~/projects/acme/dashboard')).toBeNull();
  await user.click(screen.getByLabelText('Select ~/projects/labs/dashboard'));
  await user.click(screen.getByLabelText('Choose project'));
  await user.click(screen.getByRole('radio', { name: 'SessionHub' }));
  await user.type(screen.getByLabelText('First prompt'), 'Verify the charts');
  await user.click(screen.getByLabelText('Create session'));
  expect(screen.getByText('SessionHub · Workstation')).toBeDefined();
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByText('Repositories'));
  expect(screen.getByText('Workstation · ~/projects/labs/dashboard')).toBeDefined();
  await user.click(screen.getByText('Open terminal'));
  expect(screen.getByText(/~\/projects\/labs\/dashboard/)).toBeDefined();
  await user.click(screen.getByLabelText('Back to sessions'));
  await user.click(screen.getByLabelText('New session'));
  expect(screen.getAllByLabelText(/^Select ~\/projects\//)[0]?.getAttribute('aria-label')).toBe(
    'Select ~/projects/labs/dashboard',
  );
});

test('changing computer requires a new checkout and preserves the prompt across a fold', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={1024} />);
  await user.click(screen.getByLabelText('New session'));
  await user.click(screen.getByLabelText('Select ~/projects/sessionhub'));
  await user.type(screen.getByLabelText('First prompt'), 'Keep this draft');
  await user.click(screen.getByLabelText('Choose project'));
  await user.click(screen.getByRole('radio', { name: 'SessionHub' }));
  await user.click(screen.getByLabelText('Choose computer'));
  await user.click(screen.getByRole('radio', { name: 'Laptop' }));
  expect(screen.getByLabelText('Create session').getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByText('No project')).toBeDefined();
  await user.type(screen.getByLabelText('Search repositories'), 'labs/dashboard');
  expect(screen.getByText('No matching repositories')).toBeDefined();
  await user.click(screen.getByLabelText('Clear repository search'));
  await user.click(screen.getByLabelText('Select ~/projects/storefront'));
  rerender(<SessionWorkspace width={390} />);
  expect(screen.getByDisplayValue('Keep this draft')).toBeDefined();
  await user.click(screen.getByLabelText('Choose repository'));
  await user.type(screen.getByLabelText('Search repositories'), 'missing');
  await user.click(screen.getByLabelText('Back to new session'));
  expect(screen.getByText('~/projects/storefront')).toBeDefined();
  await user.click(screen.getByLabelText('Create session'));
  expect(screen.getByText('storefront · Laptop')).toBeDefined();
});

test('session rows name their repositories and the session overview shows only its own phases inline', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} />);
  expect(
    screen.getByRole('button', { name: /Search across projects.*sessionhub-api/ }),
  ).toBeDefined();
  await user.type(screen.getByLabelText('Search sessions and projects'), 'sessionhub-api');
  expect(screen.queryByText('Review the app icon')).toBeNull();
  await user.click(screen.getByText('Search across projects'));
  await user.click(screen.getByText('Overview'));
  expect(screen.getByText('Phases')).toBeDefined();
  expect(screen.getByText('Filter archived sessions')).toBeDefined();
  expect(screen.queryByText('Project phases')).toBeNull();
  expect(screen.queryByText('Review the app icon')).toBeNull();
});
test('a project has a plan across sessions and its panel follows Overview, Design and Decisions', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SessionWorkspace width={390} initialTab="Projects" />);
  await user.click(screen.getByLabelText('Open project SessionHub'));
  expect(screen.getByText('Plan')).toBeDefined();
  expect(screen.queryByText('Chat')).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  await user.click(screen.getByRole('tab', { name: 'Repositories' }));
  expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
  expect(screen.getByText('sessionhub-api')).toBeDefined();
  expect(screen.queryByText('Phases')).toBeNull();
  rerender(<SessionWorkspace width={1024} initialTab="Projects" />);
  await user.click(screen.getByRole('tab', { name: 'Design' }));
  expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
  await user.click(screen.getByRole('tab', { name: 'References' }));
  expect(screen.getByRole('tab', { name: 'References', selected: true })).toBeDefined();
  await user.click(screen.getByRole('tab', { name: 'Decisions' }));
  expect(screen.getByRole('tab', { name: 'Impact', selected: true })).toBeDefined();
  await user.click(screen.getByRole('tab', { name: 'Plan' }));
  await user.click(screen.getByLabelText('Open project step Search across projects'));
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
  rerender(<SessionWorkspace width={390} initialTab="Projects" />);
  await user.click(screen.getByLabelText('Back to project'));
  expect(screen.getByRole('tab', { name: 'Plan', selected: true })).toBeDefined();
  await user.click(screen.getByLabelText('Close activity panel'));
  expect(screen.getByRole('tab', { name: 'Decisions', selected: true })).toBeDefined();
});

test('Projects previews the project on a wide screen and a session opened from its plan can return directly', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={1024} initialTab="Projects" />);
  expect(screen.getByRole('tab', { name: 'Design' })).toBeDefined();
  await user.click(screen.getByLabelText('Open project step Review the app icon'));
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByRole('tab', { name: 'Phases' }));
  expect(screen.queryByText('SessionHub · Mobile launch')).toBeNull();
  expect(screen.getByText('Confirm the final artwork')).toBeDefined();
  await user.click(screen.getByLabelText('Back to project'));
  expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeDefined();
  expect(screen.getByText('Plan')).toBeDefined();
});
test('a session in a folder keeps the chosen path without inventing a branch', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialNew />);
  await user.click(screen.getByText('Open a folder'));
  await user.type(screen.getByLabelText('Folder name'), 'notes/today');
  await user.click(screen.getByText('Use folder'));
  await user.type(screen.getByLabelText('First prompt'), 'Organize notes');
  await user.click(screen.getByLabelText('Create session'));
  await user.click(screen.getByLabelText('Open activity panel'));
  await user.click(screen.getByText('Repositories'));
  expect(screen.getByText('Workstation · ~/projects/notes/today')).toBeDefined();
  expect(screen.queryByText('main')).toBeNull();
  await user.click(screen.getByText('Open terminal'));
  await user.click(screen.getByLabelText('Add shell'));
  await user.click(screen.getByText('git status'));
  expect(screen.getByText('This folder has no Git repository.')).toBeDefined();
});

test('Home separates idle work from Done and Ended and reveals closed groups during search', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  for (const name of ['Active', 'Done', 'Ended']) {
    expect(getComputedStyle(screen.getByText(name)).textTransform).not.toBe('uppercase');
  }
  expect(screen.getByText('Draft release notes')).toBeDefined();
  expect(screen.queryByText('Check checkout totals')).toBeNull();
  expect(screen.queryByText('Investigate stale carts')).toBeNull();
  await user.click(screen.getByText('Active'));
  expect(screen.queryByText('Draft release notes')).toBeNull();
  expect(screen.queryByText('Review the app icon')).toBeNull();
  expect(screen.getByRole('button', { name: '6 items need you' })).toBeDefined();
  await user.type(screen.getByLabelText('Search sessions and projects'), 'stale carts');
  await user.click(screen.getByText('Investigate stale carts'));
  expect(screen.queryByLabelText('Reply to agent')).toBeNull();
  await user.click(screen.getByLabelText('Back to sessions'));
  await user.click(screen.getByLabelText('Clear search'));
  expect(screen.queryByText('Investigate stale carts')).toBeNull();
  await user.click(screen.getByText('Ended'));
  expect(screen.getByText('Investigate stale carts')).toBeDefined();
});

test('project groups keep stopped work separate and a reply moves finished work back to Active', async () => {
  const user = userEvent.setup();
  render(<Preview initialTab="Projects" />);
  await user.click(screen.getByText('Stopped'));
  expect(screen.getByText('Investigate stale carts')).toBeDefined();
  await user.click(screen.getByText('Done'));
  await user.click(screen.getByText('Check checkout totals'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Check tax too');
  await user.click(screen.getByLabelText('Send reply'));
  await user.click(screen.getByLabelText('Back to sessions'));
  expect(screen.getByText('Check checkout totals')).toBeDefined();
  expect(screen.queryByText('Done')).toBeNull();
  await user.click(screen.getByLabelText('Storefront active sessions'));
  expect(screen.queryByText('Check checkout totals')).toBeNull();
  expect(screen.getByText('Investigate stale carts')).toBeDefined();
  expect(screen.getByText('Search across projects')).toBeDefined();
});

test('an ended session stays in Done until cleared, while working sessions keep their active state', () => {
  const finished = samples.find((s) => s.id === 'totals')!;
  const done = finished.done!;
  const groups = groupSessions([
    { ...finished, id: 'older', done: { ...done, at: 1 } },
    { ...finished, id: 'ended', state: 'ended', endedAt: 8 },
    { ...finished, id: 'working', state: 'working' },
    { ...finished, id: 'cleared', state: 'ended', endedAt: 6, done: { ...done, clearedAt: 7 } },
    { ...finished, id: 'stopped', state: 'ended', endedAt: 9, done: null },
  ]);
  expect(groups.Done.map((s) => s.id)).toEqual(['ended', 'older']);
  expect(groups.Ended.map((s) => s.id)).toEqual(['stopped', 'cleared']);
  expect(groups.Active.map((s) => s.id)).toEqual(['working']);
});

test('a wide screen with only closed groups invites selection and keeps the ended agent read only', async () => {
  const user = userEvent.setup();
  render(
    <SessionWorkspace width={1024} initialSessions={samples.filter((s) => s.state === 'ended')} />,
  );
  expect(screen.getByText('Choose a session')).toBeDefined();
  await user.click(screen.getByText('Ended'));
  await user.click(screen.getByText('Investigate stale carts'));
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByRole('button', { name: 'Terminal' }));
  expect(screen.getByText('Session ended · Read only')).toBeDefined();
  expect(screen.queryByLabelText('Add shell')).toBeNull();
});

test('voice entry keeps the chat draft in focus, can cancel edits and leaves reviewed text unsent', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Chat" />);
  const field = screen.getByLabelText('Reply to agent');
  await user.type(field, 'Check');
  await user.click(screen.getByLabelText('Start voice preview'));
  expect(document.activeElement).toBe(field);
  await user.keyboard(' another idea');
  await user.click(screen.getByLabelText('Cancel dictation'));
  expect(screen.getByDisplayValue('Check')).toBeDefined();
  await user.click(screen.getByLabelText('Start voice preview'));
  await user.keyboard('{End} the layout');
  await user.click(screen.getByLabelText('Stop voice preview'));
  expect(screen.getByDisplayValue('Check the layout')).toBeDefined();
  expect(screen.getByText('Keep it')).toBeDefined();
});
test('a first prompt and a code note both support voice entry and wait for confirmation', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialNew />);
  await user.click(screen.getByLabelText('Select ~/projects/sessionhub'));
  await user.click(screen.getByLabelText('Start voice preview'));
  expect(document.activeElement).toBe(screen.getByLabelText('First prompt'));
  await user.keyboard('Check colors');
  expect(screen.getByLabelText('Create session').getAttribute('aria-disabled')).toBe('true');
  await user.click(screen.getByLabelText('Stop voice preview'));
  expect(screen.getByDisplayValue('Check colors')).toBeDefined();
  await user.click(screen.getByLabelText('Create session'));
  await user.click(screen.getByLabelText('Back to sessions'));
  await user.click(screen.getByText('Review the app icon'));
  await user.click(screen.getByLabelText('More session views'));
  await user.click(screen.getByText('Changes'));
  await user.click(screen.getByText('app.json'));
  await user.click(screen.getByLabelText('Add note on new line 5'));
  await user.click(screen.getByLabelText('Start voice preview'));
  expect(document.activeElement).toBe(screen.getByLabelText('Line note'));
  await user.keyboard('Compare masks');
  await user.click(screen.getByLabelText('Stop voice preview'));
  await user.click(screen.getByText('Save note'));
  expect(screen.getByText('Compare masks')).toBeDefined();
});

test('Home clears a folded Done group immediately and asks before archiving Ended', async () => {
  const user = userEvent.setup();
  render(<Preview />);
  expect(screen.queryByText('Check checkout totals')).toBeNull();
  await user.click(screen.getByLabelText('Clear done sessions'));
  expect(screen.queryByLabelText('Done sessions')).toBeNull();
  expect(screen.queryByText('Check checkout totals')).toBeNull();
  await user.click(screen.getByLabelText('Clear ended sessions'));
  expect(screen.getByText('Clear 2 ended sessions?')).toBeDefined();
  expect(screen.getByText('Check checkout totals')).toBeDefined();
  expect(screen.getByText('Investigate stale carts')).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByLabelText('Ended sessions'));
  expect(screen.queryByText('Done')).toBeNull();
  await user.click(screen.getByText('Check checkout totals'));
  expect(screen.getByText('Session ended · Read only')).toBeDefined();
  await user.click(screen.getByLabelText('Back to sessions'));
  await user.click(screen.getByLabelText('Clear ended sessions'));
  await user.click(screen.getByRole('button', { name: 'Clear' }));
  expect(screen.queryByLabelText('Ended sessions')).toBeNull();
  expect(screen.queryByText('Investigate stale carts')).toBeNull();
  expect(screen.getByText('Draft release notes')).toBeDefined();
  expect(screen.getByText('Review the app icon')).toBeDefined();
  await user.click(screen.getByText('Projects'));
  expect(screen.queryByLabelText('Clear stopped sessions in Storefront')).toBeNull();
});

test('project Clear leaves other projects alone and keeps finished steps after archiving', async () => {
  const user = userEvent.setup();
  const finished = samples.find((s) => s.id === 'totals')!;
  const ended = samples.find((s) => s.id === 'stale')!;
  render(
    <SessionWorkspace
      width={390}
      initialTab="Projects"
      initialSessions={[
        finished,
        ended,
        { ...finished, id: 'docs', title: 'Review onboarding', project: 'Docs' },
        { ...ended, id: 'manual', title: 'Rewrite the manual', project: 'Docs' },
      ]}
    />,
  );
  await user.click(screen.getByLabelText('Clear done sessions in Storefront'));
  expect(screen.getByLabelText('Clear done sessions in Docs')).toBeDefined();
  await user.click(screen.getByLabelText('Clear stopped sessions in Storefront'));
  expect(screen.getByText('Clear 2 stopped sessions?')).toBeDefined();
  expect(screen.queryByText('Rewrite the manual')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Clear' }));
  await user.click(screen.getByLabelText('Docs stopped sessions'));
  expect(screen.getByText('Rewrite the manual')).toBeDefined();
  await user.click(screen.getByLabelText('Open project Storefront'));
  expect(screen.getByText('Project · 0 sessions · Preview')).toBeDefined();
  expect(screen.getByText('Check checkout totals')).toBeDefined();
  expect(screen.getByText('1/2')).toBeDefined();
  expect(screen.queryByLabelText('Open project step Check checkout totals')).toBeNull();
  expect(screen.getByText('Unassigned')).toBeDefined();
});

test('clearing a search result only affects the matching sessions and closes their detail on a tablet', async () => {
  const user = userEvent.setup();
  const finished = samples.find((s) => s.id === 'totals')!;
  render(
    <SessionWorkspace
      width={1024}
      initialSessions={[...samples, { ...finished, id: 'other', title: 'Test receipts' }]}
    />,
  );
  await user.type(screen.getByLabelText('Search sessions and projects'), 'checkout totals');
  await user.click(screen.getAllByText('Check checkout totals')[0]!);
  await user.click(screen.getByLabelText('Clear done sessions'));
  expect(screen.getByText('Session ended · Read only')).toBeDefined();
  await user.click(screen.getByLabelText('Clear ended sessions'));
  expect(screen.getByText('Clear 1 ended session?')).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Clear' }));
  expect(screen.queryByText('Check checkout totals')).toBeNull();
  expect(screen.getByText('No matching sessions')).toBeDefined();
  await user.click(screen.getByLabelText('Clear search'));
  await user.click(screen.getByLabelText('Done sessions'));
  expect(screen.getByText('Test receipts')).toBeDefined();
  await user.click(screen.getByLabelText('Ended sessions'));
  expect(screen.getByText('Investigate stale carts')).toBeDefined();
});

test('the project overview opens separately from the session groups nested under that project', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialTab="Projects" />);
  const project = screen.getByRole('button', { name: 'Open project SessionHub' });
  const sessions = within(screen.getByRole('group', { name: 'SessionHub sessions' }));
  expect(sessions.getByText('Review the app icon')).toBeDefined();
  expect(sessions.queryByText('Choose a checkout layout')).toBeNull();
  await user.click(
    sessions.getByRole('button', { name: 'SessionHub active sessions', expanded: true }),
  );
  expect(screen.queryByText('Review the app icon')).toBeNull();
  expect(screen.getByText('Choose a checkout layout')).toBeDefined();
  await user.click(within(project).getByText('Overview'));
  expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeDefined();
  await user.click(screen.getByLabelText('Back to projects'));
  expect(
    screen.getByRole('button', { name: 'SessionHub active sessions', expanded: false }),
  ).toBeDefined();
});

test('folding a project hides every status without changing its groups or blocking Overview', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialTab="Projects" />);
  const press = (name: string) => user.click(screen.getByRole('button', { name }));
  await press('Storefront active sessions');
  await press('Storefront done sessions');
  await press('Storefront stopped sessions');
  await press('Storefront sessions');
  expect(screen.queryByRole('group', { name: 'Storefront sessions' })).toBeNull();
  expect(screen.queryByText('Check checkout totals')).toBeNull();
  expect(screen.queryByLabelText('Clear stopped sessions in Storefront')).toBeNull();
  expect(screen.getByText('Review the app icon')).toBeDefined();
  await press('Open project Storefront');
  expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeDefined();
  await press('Back to projects');
  expect(
    screen.getByRole('button', { name: 'Storefront sessions', expanded: false }),
  ).toBeDefined();
  await user.type(screen.getByLabelText('Search sessions and projects'), 'stale');
  expect(screen.getByText('Investigate stale carts')).toBeDefined();
  await press('Clear search');
  expect(screen.queryByText('Investigate stale carts')).toBeNull();
  await press('Storefront sessions');
  expect(
    screen.getByRole('button', { name: 'Storefront active sessions', expanded: false }),
  ).toBeDefined();
  expect(screen.getByText('Check checkout totals')).toBeDefined();
  expect(screen.getByText('Investigate stale carts')).toBeDefined();
});
