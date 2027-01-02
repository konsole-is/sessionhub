import { composeStories } from '@storybook/react-native-web-vite';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import * as stories from './preview.stories';

const examples = composeStories(stories);
const sessionStories = Object.entries(examples).filter(
  ([, story]) => story.args.initialView || story.args.initialPanel,
);

afterEach(cleanup);

function expectSessionTabs() {
  const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
  const chat = tabs.indexOf('Chat');
  expect(tabs.slice(chat, chat + 3)).toEqual(['Chat', 'Overview', 'Activity']);
  expect(screen.queryByRole('button', { name: 'Open activity panel' })).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Git' })).toBeNull();
}

test('sessions opened from Home show Activity third and Git first under More', async () => {
  const user = userEvent.setup();
  render(<examples.Home />);
  await user.click(screen.getByText('Review the app icon'));
  expectSessionTabs();
  await user.click(screen.getByRole('button', { name: 'More session views' }));
  const items = screen.getAllByRole('button', { name: /^(Git|Changes|Terminal)$/ });
  expect(items.map((item) => item.textContent)).toEqual(['Git', 'Changes', 'Terminal']);
});

test.each(sessionStories)('%s uses the same session tabs', async (_, Story) => {
  render(<Story />);
  const dismiss = screen.queryByRole('button', { name: 'Dismiss activity' });
  if (dismiss) await userEvent.setup().click(dismiss);
  expectSessionTabs();
});
