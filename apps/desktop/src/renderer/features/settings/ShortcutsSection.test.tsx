import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import type { SaveConfigResult } from '../../../shared/bridge.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from './SettingsView.tsx';
import { findTab } from './settingsTestSetup.tsx';

const setup = async (shortcuts: Config['shortcuts'] = {}) => {
  const bridge = installBridge({ 'config.get': () => ({ ...defaultConfig(), shortcuts }) });
  renderWithQueries(<SettingsView onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(await findTab('Shortcuts'));
  return { ...bridge, user };
};

/** A row of the table of the actions with modifiers, which works in the terminal too. */
const row = (name: string) =>
  within(screen.getByRole('table', { name: /terminal does not get/ })).getByRole('row', {
    name: new RegExp(`^${name}`),
  });
const press = (patch: { code: string; key?: string; altKey?: boolean; ctrlKey?: boolean }) =>
  fireEvent.keyDown(document.activeElement!, { key: '', ...patch });

describe('ShortcutsSection', () => {
  it('lists every action with its key, single keys apart', async () => {
    await setup({ archive: null });
    expect(row('Rename the session')).toHaveTextContent('Alt R');
    expect(row('Open settings')).toHaveTextContent('Ctrl ,');
    expect(row('Archive the session')).toHaveTextContent('Off');
    const letters = screen.getByRole('table', { name: /Single keys/ });
    expect(
      within(letters).getByRole('row', { name: /^Back to the agent terminal/ }),
    ).toHaveTextContent('Off');
  });

  it('lets the owner assign a single key and reset it to Off', async () => {
    const { user, saveConfig } = await setup();
    const letters = screen.getByRole('table', { name: /Single keys/ });
    const stop = within(letters).getByRole('row', { name: /^Stop or reopen/ });
    await user.click(within(stop).getByRole('button', { name: 'Change' }));
    press({ code: 'KeyS', key: 's' });
    await waitFor(() =>
      expect(saveConfig.mock.calls.at(-1)?.[0].shortcuts).toEqual({ letterStop: 'S' }),
    );
    await user.click(await within(stop).findByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(stop).toHaveTextContent('Off'));
    expect(saveConfig.mock.calls.at(-1)![0].shortcuts).toEqual({});
  });

  it('removes the saved key when turning off a single shortcut', async () => {
    const { user, saveConfig } = await setup({ letterStop: 'S', rename: 'Alt+N' });
    const letters = screen.getByRole('table', { name: /Single keys/ });
    const stop = within(letters).getByRole('row', { name: /^Stop or reopen/ });
    await user.click(within(stop).getByRole('button', { name: 'Turn off' }));
    expect(saveConfig.mock.calls.at(-1)![0].shortcuts).toEqual({ rename: 'Alt+N' });
  });

  describe('a change that waits for another save', () => {
    /** Turns off Archive and gives Rename Alt+N, and then ends the first save with `shortcuts`. */
    const changeTwo = async (shortcuts: Config['shortcuts']) => {
      const { user, saveConfig } = await setup();
      let end!: (result: SaveConfigResult) => void;
      saveConfig.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
      await user.click(
        within(row('Archive the session')).getByRole('button', { name: 'Turn off' }),
      );
      await user.click(within(row('Rename the session')).getByRole('button', { name: 'Change' }));
      press({ code: 'KeyN', altKey: true });
      end({ saved: true, config: { ...defaultConfig(), shortcuts } });
      return saveConfig;
    };

    it('keeps the shortcuts that changed in the meantime', async () => {
      const changed = { archive: null, stop: 'Alt+Q' };
      const saveConfig = await changeTwo(changed);
      await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(2));
      expect(saveConfig.mock.lastCall![0].shortcuts).toEqual({ ...changed, rename: 'Alt+N' });
    });

    it('does not take a key that another action got in the meantime', async () => {
      const saveConfig = await changeTwo({ archive: null, stop: 'Alt+N' });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Alt N is the key of Stop or reopen the session.',
      );
      expect(saveConfig).toHaveBeenCalledTimes(1);
    });
  });

  it('warns that the terminal does not get the keys of the actions', async () => {
    await setup();
    expect(screen.getByRole('table', { name: /terminal does not get/ })).toBeInTheDocument();
  });

  it('saves a key recorded for an action', async () => {
    const { user, saveConfig } = await setup();
    await user.click(within(row('Rename the session')).getByRole('button', { name: 'Change' }));
    press({ code: 'ShiftLeft', key: 'Shift' });
    press({ code: 'KeyN', key: 'т', altKey: true });
    await waitFor(() => expect(saveConfig).toHaveBeenCalled());
    expect(saveConfig.mock.calls.at(-1)![0].shortcuts).toEqual({ rename: 'Alt+N' });
  });

  it('refuses a key that another action uses, and names that action', async () => {
    const { user, saveConfig } = await setup();
    await user.click(within(row('Rename the session')).getByRole('button', { name: 'Change' }));
    press({ code: 'KeyA', key: 'a', altKey: true });
    expect(row('Rename the session')).toHaveTextContent('Alt A is the key of Archive the session');
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('refuses a key without a modifier for an action, and says why', async () => {
    const { user, saveConfig } = await setup();
    await user.click(within(row('Rename the session')).getByRole('button', { name: 'Change' }));
    press({ code: 'KeyN', key: 'n' });
    expect(row('Rename the session')).toHaveTextContent(/needs Ctrl or Alt/);
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('cancels a recording on Escape and keeps the key', async () => {
    const { user, saveConfig } = await setup();
    await user.click(within(row('Rename the session')).getByRole('button', { name: 'Change' }));
    press({ code: 'Escape', key: 'Escape' });
    expect(row('Rename the session')).toHaveTextContent('Alt R');
    expect(within(row('Rename the session')).getByRole('button', { name: 'Change' })).toHaveFocus();
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('turns a shortcut off', async () => {
    const { user, saveConfig } = await setup();
    await user.click(within(row('Archive the session')).getByRole('button', { name: 'Turn off' }));
    expect(saveConfig.mock.calls.at(-1)![0].shortcuts).toEqual({ archive: null });
  });

  it('resets one changed shortcut to its default', async () => {
    const { user, saveConfig } = await setup({ rename: 'Alt+N', archive: null });
    await user.click(within(row('Rename the session')).getByRole('button', { name: 'Reset' }));
    expect(saveConfig.mock.calls.at(-1)![0].shortcuts).toEqual({ archive: null });
  });

  it('keeps no entry for a key recorded back to its default', async () => {
    const { user, saveConfig } = await setup({ rename: 'Alt+N' });
    await user.click(within(row('Rename the session')).getByRole('button', { name: 'Change' }));
    press({ code: 'KeyR', key: 'r', altKey: true });
    await waitFor(() => expect(saveConfig).toHaveBeenCalled());
    expect(saveConfig.mock.calls.at(-1)![0].shortcuts).toEqual({});
  });

  it('resets every shortcut with Reset all', async () => {
    const { user, saveConfig } = await setup({ rename: 'Alt+N', archive: null });
    await user.click(screen.getByRole('button', { name: 'Reset all' }));
    expect(saveConfig.mock.calls.at(-1)![0].shortcuts).toEqual({});
  });
});
