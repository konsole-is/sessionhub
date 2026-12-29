import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import {
  builtInThemes,
  midnight,
  resolveTheme,
  sectionIds,
  sectionLabels,
  themeSettingsSchema,
  type Look,
  type Theme,
} from '@sessionhub/protocol/themes';
import type { SaveConfigResult } from '../../../shared/bridge.ts';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from '../settings/SettingsView.tsx';
import { AppTheme } from './AppTheme.tsx';
import * as previews from './ThemeSample.tsx';

const withTheme = (theme: Record<string, unknown>): Config => ({
  ...defaultConfig(),
  theme: themeSettingsSchema.parse(theme),
});

const own = (id: string, base: Partial<Look> = {}): Theme => ({
  ...midnight,
  id,
  name: id,
  base: { ...midnight.base, ...base },
});

const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
const midnightAccent = '#8fb4ff';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

const setup = (config: Config) => {
  const bridge = installBridge({ 'config.get': () => config });
  const view = renderWithQueries(
    <>
      <AppTheme />
      <SettingsView onClose={() => {}} initialSection="themes" />
    </>,
  );
  const stored = () => bridge.saveConfig.mock.lastCall![0].theme;
  const press = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  return { ...bridge, ...view, stored, press, user: userEvent.setup() };
};

describe('the Themes page', () => {
  it('changes the app at once, marks the theme in use and keeps the focus', async () => {
    const { user, saveConfig } = setup(withTheme({ animations: false }));
    const apply = await screen.findByRole('button', { name: 'Apply Neon' });
    expect(screen.getByRole('button', { name: 'Midnight is in use' })).toBeVisible();
    await user.click(apply);
    await waitFor(() => expect(accent()).not.toBe(midnightAccent));
    expect(saveConfig.mock.lastCall![0].theme).toMatchObject({ use: 'neon', animations: false });
    expect(screen.getByRole('button', { name: 'Neon is in use' })).toHaveFocus();
  });

  it('turns the animations off and keeps the theme', async () => {
    const { user, saveConfig } = setup(withTheme({ use: 'christmas' }));
    await user.click(await screen.findByRole('switch', { name: 'Animate themes' }));
    expect(saveConfig.mock.lastCall![0].theme).toMatchObject({
      use: 'christmas',
      animations: false,
    });
  });

  it.each(['the themes', 'the open editor'])(
    'says why a setting was not saved during a search in %s',
    async (place) => {
      const { press, user, saveConfig } = setup(withTheme({}));
      saveConfig.mockResolvedValue({ saved: false, config: null, error: 'The disk is full.' });
      await screen.findByRole('button', { name: 'Customize Midnight' });
      if (place === 'the open editor') await press('Customize Midnight');
      await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'animate');
      await user.click(screen.getByRole('switch', { name: 'Animate themes' }));
      expect(await screen.findByText('The disk is full.')).toBeVisible();
    },
  );

  it('shows the saved themes for a search of one of their names', async () => {
    const { user } = setup(withTheme({ saved: [own('ocean')] }));
    await screen.findByRole('button', { name: 'Apply ocean' });
    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'ocean');
    expect(screen.getByRole('button', { name: 'Apply ocean' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Apply Neon' })).not.toBeInTheDocument();
  });

  it('says what to do when the daemon is older than the app', async () => {
    const older = withTheme({});
    Reflect.deleteProperty(older, 'theme');
    setup(older);
    expect(await screen.findByText('Restart the sessionhub daemon to use themes.')).toBeVisible();
  });

  it('lists the saved themes with their name and applies one', async () => {
    const { press, stored } = setup(withTheme({ saved: [own('ocean', { accent: '#5cc8ff' })] }));
    await press('Apply ocean');
    expect(stored().use).toBe('ocean');
    await waitFor(() => expect(accent()).toBe('#5cc8ff'));
  });

  it('deletes a theme only after a question, and goes back to Midnight from it', async () => {
    const { press, stored, saveConfig } = setup(
      withTheme({ use: 'ocean', saved: [own('ocean'), own('paper')] }),
    );
    await press('Delete ocean');
    const dialog = await screen.findByRole('dialog', { name: 'Delete “ocean”?' });
    expect(within(dialog).getByText(/The app goes back to Midnight/)).toBeVisible();
    expect(saveConfig).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(stored()).toMatchObject({ use: 'midnight', saved: [{ id: 'paper' }] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says that a saved theme shows in other colors when no text is readable in it', async () => {
    const saved = [own('clash', { panel: '#ffffff' }), own('good')];
    setup(withTheme({ saved }));
    expect(await screen.findAllByText(/Text is not readable in a part of this theme/)).toHaveLength(
      1,
    );
  });
});

/** Keeps the next save open until the test gives its result. */
function holdSave(saveConfig: ReturnType<typeof installBridge>['saveConfig']) {
  let end!: (result: SaveConfigResult) => void;
  saveConfig.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
  return (result: SaveConfigResult) => end(result);
}

describe('a look that the owner kept from an agent', () => {
  const kept = { ...builtInThemes[1]!, name: 'Deep water' };

  it('is saved as it is while the app uses it', async () => {
    const { stored } = setup(withTheme({ use: 'kept', kept }));
    const banner = await screen.findByRole('region', { name: 'Look that is not saved' });
    expect(within(banner).getByText('Deep water')).toBeVisible();
    expect(within(banner).queryByRole('button', { name: 'Save and apply' })).toBeNull();
    await userEvent.click(within(banner).getByRole('button', { name: 'Save' }));
    const { use, saved } = stored();
    expect(stored().kept).toBeNull();
    expect(saved).toMatchObject([{ id: use, name: 'Deep water', base: kept.base }]);
    await waitFor(() => expect(banner).not.toBeInTheDocument());
  });

  it('stays on the page after the owner applies another theme, and can be saved then', async () => {
    const { press, stored } = setup(withTheme({ use: 'kept', kept }));
    await press('Apply Neon');
    expect(stored()).toMatchObject({ use: 'neon', kept: { name: 'Deep water' } });
    await press('Save');
    expect(stored()).toMatchObject({ use: 'neon', kept: null, saved: [{ name: 'Deep water' }] });
  });

  it('is saved in the colors that show when no text is readable in its own', async () => {
    const base = { ...midnight.base, background: '#ffffff', panel: '#000000' };
    const { press, stored } = setup(withTheme({ use: 'kept', kept: { ...kept, base } }));
    await press('Save');
    const [saved] = stored().saved;
    expect(saved).toMatchObject({ name: 'Deep water' });
    expect(resolveTheme(saved as unknown as Theme).clashes).toEqual([]);
  });

  it.each([
    ['Save', 'Replace a saved theme?'],
    ['Delete Deep water', 'Delete “Deep water”?'],
  ])('takes back the question after %s when the owner keeps a newer look', async (button, name) => {
    const saved = ['a', 'b', 'c', 'd', 'e'].map((id) => own(id));
    const { client, press, saveConfig } = setup(withTheme({ use: 'kept', kept, saved }));
    await press(button);
    expect(await screen.findByRole('dialog', { name })).toBeVisible();
    const newer = withTheme({ use: 'kept', kept: { ...kept, name: 'Forest' }, saved });
    act(() => client.setQueryData(keys.config, newer));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const banner = screen.getByRole('region', { name: 'Look that is not saved' });
    expect(within(banner).getByText('Forest')).toBeVisible();
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it.each([
    ['Save', ['Deep water']],
    ['Delete Deep water', []],
  ])('leaves a newer look alone that came while %s waited', async (button, names) => {
    const { press, saveConfig, stored, user } = setup(withTheme({ use: 'kept', kept }));
    const end = holdSave(saveConfig);
    await press('Notifications');
    await user.click(await screen.findByRole('switch', { name: 'Play a sound' }));
    await press('Themes');
    await press(button);
    if (button !== 'Save') await press('Delete');
    end({ saved: true, config: withTheme({ use: 'kept', kept: { ...kept, name: 'Forest' } }) });
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(2));
    expect(stored()).toMatchObject({ use: 'kept', kept: { name: 'Forest' } });
    expect(stored().saved.map((theme) => theme.name)).toEqual(names);
  });

  it('keeps the look in use when it came into use while its save waited', async () => {
    const { press, saveConfig, stored, user } = setup(withTheme({ use: 'neon', kept }));
    const end = holdSave(saveConfig);
    await press('Notifications');
    await user.click(await screen.findByRole('switch', { name: 'Play a sound' }));
    await press('Themes');
    await press('Save');
    end({ saved: true, config: withTheme({ use: 'kept', kept }) });
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(2));
    const { saved, use } = stored();
    expect(saved).toMatchObject([{ id: use, name: 'Deep water' }]);
  });

  it('does not bring an older look into use when the theme it replaces came into use', async () => {
    const saved = ['a', 'b', 'c', 'd', 'e'].map((id) => own(id));
    const { press, saveConfig, user } = setup(withTheme({ use: 'kept', kept, saved }));
    const end = holdSave(saveConfig);
    await press('Notifications');
    await user.click(await screen.findByRole('switch', { name: 'Play a sound' }));
    await press('Themes');
    await press('Save');
    await press('Replace and apply');
    const newer = { use: 'a', kept: { ...kept, name: 'Forest' }, saved };
    end({ saved: true, config: withTheme(newer) });
    expect(await screen.findByText(/The app uses “a” now/)).toBeVisible();
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });

  it('leaves an editor open that the owner opened while the look was saved', async () => {
    const { press, saveConfig, stored } = setup(withTheme({ use: 'kept', kept }));
    const end = holdSave(saveConfig);
    await press('Save');
    await press('Customize Neon');
    end({ saved: true, config: { ...defaultConfig(), theme: stored() } });
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toBeEnabled());
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('My Neon');
  });

  it('can be deleted', async () => {
    const { press, stored } = setup(withTheme({ use: 'kept', kept }));
    await press('Delete Deep water');
    await press('Delete');
    expect(stored()).toMatchObject({ use: 'midnight', kept: null, saved: [] });
  });
});

describe('the theme editor', () => {
  const setColor = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it('saves a copy of a built-in theme and leaves the app as it is', async () => {
    const { press, stored } = setup(withTheme({}));
    await press('Customize Neon');
    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    expect(name).toHaveValue('My Neon');
    await press('Sidebar');
    setColor('Accent', '#00ff00');
    await press('Save');
    const [saved] = stored().saved as unknown as Theme[];
    expect(stored().use).toBe('midnight');
    expect(saved).toMatchObject({ name: 'My Neon', sections: { sidebar: { accent: '#00ff00' } } });
    expect(saved).not.toHaveProperty('seasonal');
    expect(accent()).toBe(midnightAccent);
    expect(await screen.findByRole('button', { name: 'Apply My Neon' })).toHaveFocus();
  });

  it('saves and applies', async () => {
    const { press, stored } = setup(withTheme({}));
    await press('Customize Midnight');
    setColor('Accent', '#00ff00');
    await press('Save and apply');
    expect(stored().use).toBe(stored().saved[0]!.id);
    await waitFor(() => expect(accent()).toBe('#00ff00'));
  });

  it('changes and renames a saved theme in its place', async () => {
    const { press, stored, user } = setup(withTheme({ saved: [own('ocean'), own('paper')] }));
    await press('Edit ocean');
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(name, 'Lake ');
    await press('Save');
    expect(stored().saved).toMatchObject([{ id: 'ocean', name: 'Lake' }, { id: 'paper' }]);
  });

  it('saves a changed theme in use with a change of the app, or as a new theme', async () => {
    const { press, stored } = setup(withTheme({ use: 'ocean', saved: [own('ocean')] }));
    await press('Edit ocean');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    setColor('Accent', '#00ff00');
    await press('Save as a new theme');
    expect(stored()).toMatchObject({
      use: 'ocean',
      saved: [
        { id: 'ocean', base: { accent: midnightAccent } },
        { name: 'ocean 2', base: { accent: '#00ff00' } },
      ],
    });
  });

  function setupAtThemeLimit() {
    // Each gallery card renders a miniature app. Keep the interactive preview in the editor.
    const { ThemeSample } = previews;
    const sample = vi
      .spyOn(previews, 'ThemeSample')
      .mockImplementation((props) => (props.onPick ? <ThemeSample {...props} /> : <></>));
    onTestFinished(() => sample.mockRestore());
    const saved = ['a', 'b', 'c', 'd', 'e'].map((id) => own(id));
    return { ...setup(withTheme({ use: 'a', saved })), saved };
  }

  it('asks which theme a sixth one replaces, and does not offer the one in use', async () => {
    const { press, stored, saveConfig } = setupAtThemeLimit();
    await press('Customize Neon');
    await press('Save');
    const dialog = await screen.findByRole('dialog', { name: 'Replace a saved theme?' });
    expect(within(dialog).getAllByRole('radio')).toHaveLength(4);
    expect(within(dialog).queryByRole('radio', { name: 'a' })).toBeNull();
    expect(saveConfig).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'c' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1));
    expect(stored().use).toBe('a');
    const names = stored().saved.map((theme) => theme.name);
    expect(names).toEqual(['a', 'b', 'My Neon', 'd', 'e']);
  });

  it('asks again when the chosen theme came into use in another window', async () => {
    const { client, press, saved, saveConfig, stored } = setupAtThemeLimit();
    await press('Customize Neon');
    await press('Save');
    const dialog = await screen.findByRole('dialog', { name: 'Replace a saved theme?' });
    await userEvent.click(within(dialog).getByRole('radio', { name: 'c' }));
    act(() => client.setQueryData(keys.config, withTheme({ use: 'c', saved })));
    expect(await within(dialog).findByRole('radio', { name: 'a' })).not.toBeChecked();
    expect(within(dialog).queryByRole('radio', { name: 'c' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Replace' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Replace' }));
    expect(saveConfig).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'a' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1));
    expect(stored().use).toBe('c');
    expect(stored().saved.map((theme) => theme.name)).toEqual(['My Neon', 'b', 'c', 'd', 'e']);
  });

  it('does not replace a theme that came into use while the save waited', async () => {
    const { press, saved, saveConfig, user } = setupAtThemeLimit();
    const end = holdSave(saveConfig);
    await press('Notifications');
    await user.click(await screen.findByRole('switch', { name: 'Play a sound' }));
    await press('Themes');
    await press('Customize Neon');
    await press('Save');
    const dialog = await screen.findByRole('dialog', { name: 'Replace a saved theme?' });
    await user.click(within(dialog).getByRole('radio', { name: 'c' }));
    await user.click(within(dialog).getByRole('button', { name: 'Replace' }));
    end({ saved: true, config: withTheme({ use: 'c', saved }) });
    expect(await within(dialog).findByText(/The app uses “c” now/)).toBeVisible();
    expect(within(dialog).queryByRole('radio', { name: 'c' })).toBeNull();
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });

  it('does not change the look of the app when the edited theme came into use', async () => {
    const saved = [own('ocean')];
    const { press, saveConfig, user } = setup(withTheme({ saved }));
    const end = holdSave(saveConfig);
    await press('Notifications');
    await user.click(await screen.findByRole('switch', { name: 'Play a sound' }));
    await press('Themes');
    await press('Edit ocean');
    setColor('Accent', '#00ff00');
    await press('Save');
    end({ saved: true, config: withTheme({ use: 'ocean', saved }) });
    expect(await screen.findByText(/The app uses “ocean” now/)).toBeVisible();
    expect(screen.getByLabelText('Accent')).toHaveValue('#00ff00');
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['changed', [own('ocean', { corners: 0 })], ['ocean', 'ocean 2']],
    ['was deleted', [], ['ocean']],
  ])('saves a new theme when the edited one %s in the meantime', async (what, now, names) => {
    const { client, press, stored } = setup(withTheme({ saved: [own('ocean')] }));
    await press('Edit ocean');
    setColor('Accent', '#00ff00');
    act(() => client.setQueryData(keys.config, withTheme({ saved: now })));
    expect(
      await screen.findByText(new RegExp(`“ocean” ${what} after you opened it`)),
    ).toBeVisible();
    await press('Save and apply');
    const { saved, use } = stored();
    expect(saved.map((theme) => theme.name)).toEqual(names);
    expect(saved.slice(0, -1)).toEqual(now);
    expect(saved.at(-1)).toMatchObject({ id: use, base: { accent: '#00ff00' } });
  });

  it('does not save over a theme that changed while the save waited', async () => {
    const { press, saveConfig, user } = setup(withTheme({ saved: [own('ocean')] }));
    const end = holdSave(saveConfig);
    await press('Notifications');
    await user.click(await screen.findByRole('switch', { name: 'Play a sound' }));
    await press('Themes');
    await press('Edit ocean');
    setColor('Accent', '#00ff00');
    await press('Save');
    end({ saved: true, config: withTheme({ saved: [own('ocean', { corners: 0 })] }) });
    expect(await screen.findByRole('button', { name: 'Save as a new theme' })).toBeEnabled();
    expect(screen.getByLabelText('Accent')).toHaveValue('#00ff00');
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });

  it('shows the shade that code gets in Changes', async () => {
    const { press } = setup(withTheme({}));
    await press('Customize Midnight');
    await press('Code');
    setColor('Keyword, as text', '#e0e0ff');
    expect(screen.queryByText(/Keyword$/, { selector: 'li' })).toBeNull();
    await press('Changes');
    setColor('Background, as text', '#ffffff');
    setColor('Panels, as text', '#ffffff');
    await press('Code');
    expect(screen.getByText(/Keyword$/, { selector: 'li' })).toBeVisible();
  });

  it('shows the shade that text gets, and does not save a theme without a readable one', async () => {
    const { press } = setup(withTheme({}));
    await press('Customize Midnight');
    setColor('Accent', '#202060');
    expect(screen.getByText(/shows these colors in a shade that reads better/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    setColor('Panels', '#ffffff');
    expect(screen.getByRole('alert')).toHaveTextContent('Whole app: no text color is readable');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save and apply' })).toBeDisabled();
  });

  it('takes the moving drawings out of a theme that has them', async () => {
    const { user, press, stored } = setup(withTheme({}));
    await press('Customize Midnight');
    expect(screen.queryByText('Moving drawings')).toBeNull();
    await press('Cancel');
    await press('Customize Christmas');
    await user.click(screen.getByRole('button', { name: 'Remove the moving drawings' }));
    expect(screen.queryByText('Moving drawings')).toBeNull();
    await press('Save');
    expect(stored().saved[0]).toMatchObject({ scenes: [] });
  });

  it('gives a section the value of the whole app back', async () => {
    const { press, stored } = setup(withTheme({}));
    await press('Customize Midnight');
    await press('Overview');
    setColor('Accent', '#00ff00');
    await press('Accent: use the value of the whole app');
    await press('Save');
    expect(stored().saved[0]!.sections).toEqual(midnight.sections);
  });

  it('takes the name of another font, and ignores one that is not a font name', async () => {
    const { press, stored, user } = setup(withTheme({}));
    await press('Customize Midnight');
    await user.selectOptions(screen.getByLabelText('Code font'), 'Another font');
    const font = screen.getByLabelText('Code font, name');
    await user.clear(font);
    await user.type(font, 'Fira Code, monospace');
    await user.type(font, '; color: red');
    expect(font).toBeInvalid();
    await press('Save');
    expect(stored().saved[0]).toMatchObject({
      base: { codeFont: "'Fira Code', monospace" },
    });
  });

  it('keeps the edits while another page shows, and asks before it drops them', async () => {
    const config = withTheme({});
    const first = setup(config);
    await first.press('Customize Midnight');
    setColor('Accent', '#00ff00');
    first.unmount();
    const { press, saveConfig } = setup(config);
    expect(await screen.findByLabelText('Accent')).toHaveValue('#00ff00');
    await press('Cancel');
    await press('Discard');
    expect(await screen.findByRole('button', { name: 'Apply Neon' })).toBeVisible();
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('takes no edits until every save that waits has ended', async () => {
    const { press, saveConfig, stored } = setup(withTheme({}));
    const result = (): SaveConfigResult => ({
      saved: true,
      config: { ...defaultConfig(), theme: stored() },
    });
    const endFirst = holdSave(saveConfig);
    const endSecond = holdSave(saveConfig);
    const endLast = holdSave(saveConfig);
    await press('Apply Neon');
    await press('Apply Christmas');
    await press('Customize Midnight');
    endFirst(result());
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled();
    endSecond(result());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toBeEnabled());
    await press('Save');
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled();
    endLast(result());
    expect(await screen.findByRole('button', { name: 'Edit My Midnight' })).toBeVisible();
  });

  it('waits for a save from before the owner left the page, and closes after it', async () => {
    const { press, saveConfig, stored } = setup(withTheme({}));
    const end = holdSave(saveConfig);
    await press('Customize Midnight');
    await press('Save');
    await press('General');
    await press('Themes');
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled();
    end({ saved: true, config: { ...defaultConfig(), theme: stored() } });
    expect(await screen.findByRole('button', { name: 'Edit My Midnight' })).toBeVisible();
    expect(sessionStorage).toHaveLength(0);
  });

  it('names the session states whose dot is hard to see', async () => {
    const { press } = setup(withTheme({}));
    await press('Customize Midnight');
    await press('Session states');
    setColor('Working, as text', '#151518');
    expect(screen.getByText(/hard to see in the sidebar: Working/)).toBeVisible();
  });

  it('gives its place to the search, and comes back after it', async () => {
    const { press, user } = setup(withTheme({ saved: [own('ocean')] }));
    await press('Customize Midnight');
    const search = screen.getByRole('searchbox', { name: 'Search settings' });
    await user.type(search, 'theme');
    expect(screen.getByText(/The editor holds “My Midnight”/)).toBeVisible();
    for (const name of ['ocean', 'neon']) {
      await user.clear(search);
      await user.type(search, name);
      expect(screen.getByText(/The editor holds “My Midnight”/)).toBeVisible();
    }
    await user.clear(search);
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('My Midnight');
  });

  it('takes no edits while a save is on its way, which the end of the save would drop', async () => {
    const { press, saveConfig } = setup(withTheme({}));
    const end = holdSave(saveConfig);
    await press('Customize Midnight');
    await press('Save');
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Accent, as text' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    end({ saved: false, config: null, error: 'The disk is full.' });
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toBeEnabled());
  });

  it('shows each section that the owner picks in the sample', async () => {
    const { container, press, user } = setup(withTheme({}));
    await press('Customize Midnight');
    const sections = within(screen.getByRole('list', { name: 'Sections' }));
    for (const id of sectionIds) {
      await user.click(sections.getByRole('button', { name: sectionLabels[id] }));
      const picked = [...container.querySelectorAll('[data-picked]')];
      expect(picked.map((element) => element.getAttribute('data-section'))).toEqual([id]);
    }
  });

  it('stays open with the reason when the theme cannot be saved', async () => {
    const { press, saveConfig } = setup(withTheme({}));
    saveConfig.mockResolvedValue({ saved: false, config: null, error: 'The disk is full.' });
    await press('Customize Midnight');
    await press('Save');
    expect(await screen.findByText('The disk is full.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('My Midnight');
  });
});
