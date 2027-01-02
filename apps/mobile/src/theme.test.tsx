import { builtInThemes, midnight, themeSettingsSchema } from '@sessionhub/protocol/themes';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';

afterEach(cleanup);

const desktop = themeSettingsSchema.parse({
  use: 'daylight',
  saved: [{ ...midnight, id: 'harbor', name: 'Harbor' }],
  kept: { ...midnight, name: 'Twilight' },
});

function selectedTheme() {
  return within(screen.getByRole('radiogroup', { name: 'Theme' }))
    .getByRole('radio', { checked: true })
    .getAttribute('aria-label');
}

test('the mobile picker lists the desktop collection and changes this view without losing a draft', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace desktopTheme={desktop} width={390} initialView="Chat" />);
  await user.type(screen.getByLabelText('Reply to agent'), 'Keep my draft');
  const title = screen.getByText('Review the app icon');
  const original = getComputedStyle(title).color;
  await user.click(screen.getByLabelText('Settings'));
  await user.click(screen.getByRole('button', { name: /Theme, Follow desktop/ }));
  const options = within(screen.getByRole('radiogroup', { name: 'Theme' }));
  for (const name of [...builtInThemes.map((theme) => theme.name), 'Harbor', 'Twilight']) {
    expect(options.getByRole('radio', { name })).toBeDefined();
  }
  expect(selectedTheme()).toBe('Follow desktop, Daylight');
  await user.click(options.getByRole('radio', { name: 'Harbor' }));
  expect(selectedTheme()).toBe('Harbor');
  expect(desktop.use).toBe('daylight');
  await user.click(screen.getByLabelText('Close settings'));
  expect(screen.getByDisplayValue('Keep my draft')).toBeDefined();
  expect(getComputedStyle(screen.getByText('Review the app icon')).color).not.toBe(original);
});

test('follow tracks desktop changes, a local choice stays put and removing it restores follow', async () => {
  const user = userEvent.setup();
  const view = (use: string, saved = desktop.saved) => (
    <SessionWorkspace width={390} desktopTheme={{ ...desktop, saved, use }} initialSettingsOpen />
  );
  const { rerender } = render(view('daylight'));
  await user.click(screen.getByRole('button', { name: /Theme, Follow desktop/ }));
  rerender(view('ember'));
  expect(selectedTheme()).toBe('Follow desktop, Ember');
  await user.click(screen.getByRole('radio', { name: 'Harbor' }));
  rerender(view('neon'));
  expect(selectedTheme()).toBe('Harbor');
  rerender(view('neon', []));
  expect(selectedTheme()).toBe('Follow desktop, Neon');
  rerender(view('unknown'));
  expect(selectedTheme()).toBe('Follow desktop, Midnight');
  await user.click(screen.getByRole('radio', { name: 'Daylight' }));
  await user.click(screen.getByRole('radio', { name: 'Follow desktop, Midnight' }));
  expect(selectedTheme()).toBe('Follow desktop, Midnight');
});
