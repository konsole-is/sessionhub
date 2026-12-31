import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  defaultConfig,
  DEFAULT_AGENT_INSTRUCTIONS,
  type Config,
  type Feature,
} from '@sessionhub/protocol';
import type { SaveConfigResult } from '../../../shared/bridge.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from './SettingsView.tsx';
import { findTab, openSettings, tabButton } from './settingsTestSetup.tsx';

const config = (patch: Partial<Config> = {}): Config => ({
  ...defaultConfig(),
  roots: ['~/Documents'],
  pinned: ['~/Documents/widgets-api'],
  ...patch,
});

const setup = (current = config()) => {
  const bridge = installBridge({ 'config.get': () => current });
  const onClose = vi.fn();
  renderWithQueries(<SettingsView onClose={onClose} />);
  return { ...bridge, onClose, user: userEvent.setup() };
};

const savedConfig = (saveConfig: ReturnType<typeof installBridge>['saveConfig']) =>
  saveConfig.mock.calls.at(-1)![0];

const openSection = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(await findTab(name));

describe('SettingsView', () => {
  it('saves the default autopilot prompt separately from instructions for every session', async () => {
    const { user, saveConfig } = setup(config({ autopilotPrompt: 'Run tests.' }));
    await openSection(user, 'Agents');
    const prompt = await screen.findByRole('textbox', { name: 'Default autopilot prompt' });
    expect(prompt).toHaveValue('Run tests.');
    await user.clear(prompt);
    await user.type(prompt, 'Review each step.');
    await user.tab();
    expect(savedConfig(saveConfig)).toMatchObject({
      autopilotPrompt: 'Review each step.',
      agentInstructions: DEFAULT_AGENT_INSTRUCTIONS,
    });
  });

  it('finds the autopilot prompt when the daemon answers during a search', async () => {
    let answer!: (features: Feature[]) => void;
    const features = new Promise<Feature[]>((resolve) => (answer = resolve));
    const { user } = await openSettings('general', {}, features);
    await user.click(screen.getByRole('searchbox'));
    await user.paste('autopilot');
    expect(screen.getByRole('status')).toHaveTextContent('No setting matches.');
    answer(['project-autopilot']);
    expect(await screen.findByRole('textbox', { name: 'Default autopilot prompt' })).toBeVisible();
    expect(tabButton('Agents')).toHaveAccessibleDescription('1 match');
  });

  it('hides the autopilot prompt on older daemons', async () => {
    await openSettings('agents', {}, []);
    expect(screen.getByRole('textbox', { name: 'Instructions for each session' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: /autopilot/i })).toBeNull();
  });

  it('saves the session loading animations switch in General', async () => {
    const { user, saveConfig } = setup();
    const toggle = await screen.findByRole('switch', { name: 'Session loading animations' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(savedConfig(saveConfig).sessionLoadingAnimations).toBe(false);
    await user.click(toggle);
    expect(savedConfig(saveConfig).sessionLoadingAnimations).toBe(true);
  });

  it('keeps Claude configuration folders in Agents and out of General', async () => {
    const { user, saveConfig } = setup();
    await findTab('General');
    const folders = { name: 'Claude configuration folders' };
    expect(screen.queryByRole('group', folders)).not.toBeInTheDocument();
    await openSection(user, 'Agents');
    const claude = within(screen.getByRole('group', folders));
    await user.type(claude.getByRole('textbox', { name: 'New folder' }), '~/work-claude{Enter}');
    expect(savedConfig(saveConfig).claudeConfigDirs).toEqual(['~/.claude', '~/work-claude']);
  });

  it('adds and removes folders in the newest list when the save waits for another one', async () => {
    const { user, saveConfig } = setup();
    let end!: (result: SaveConfigResult) => void;
    saveConfig.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
    await user.click(await screen.findByRole('switch', { name: 'Session loading animations' }));
    const pinned = within(screen.getByRole('group', { name: 'Pinned folders' }));
    await user.type(pinned.getByRole('textbox', { name: 'New folder' }), '~/new{Enter}');
    await user.click(pinned.getByRole('button', { name: 'Remove ~/Documents/widgets-api' }));
    end({ saved: true, config: config({ pinned: ['~/Documents/widgets-api', '~/other'] }) });
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(3));
    expect(savedConfig(saveConfig).pinned).toEqual(['~/other', '~/new']);
  });

  it('keeps Agents usable when an older daemon omits Codex folders', async () => {
    const older = config();
    Reflect.deleteProperty(older, 'codexConfigDirs');
    const { user } = setup(older);
    await openSection(user, 'Agents');
    expect(screen.getByRole('group', { name: 'Claude configuration folders' })).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Extra Codex configuration folders' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Codex' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Claude Code' })).toBeVisible();
  });

  it('adds and removes extra Codex folders independently of Claude folders', async () => {
    const { user, saveConfig } = setup();
    await openSection(user, 'Agents');
    expect(screen.getByRole('link', { name: 'Codex' })).toHaveAttribute('href', '#settings-codex');
    const codex = within(screen.getByRole('group', { name: 'Extra Codex configuration folders' }));
    await user.type(codex.getByRole('textbox', { name: 'New folder' }), '~/.codex-work{Enter}');
    expect(savedConfig(saveConfig).codexConfigDirs).toEqual(['~/.codex-work']);
    expect(savedConfig(saveConfig).claudeConfigDirs).toEqual(['~/.claude']);
    await user.click(await codex.findByRole('button', { name: 'Remove ~/.codex-work' }));
    expect(savedConfig(saveConfig).codexConfigDirs).toEqual([]);
  });

  it('puts the focus on its heading when it opens', async () => {
    setup();
    expect(await screen.findByRole('heading', { name: 'Settings' })).toHaveFocus();
  });

  it('shows only the chosen section', async () => {
    const { user } = setup();
    expect(await screen.findByRole('spinbutton', { name: 'Search depth' })).toBeInTheDocument();
    await openSection(user, 'Terminal');
    expect(tabButton('Terminal')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('spinbutton', { name: 'Font size' })).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: 'Search depth' })).not.toBeInTheDocument();
  });

  it('opens on the section that it is given', async () => {
    installBridge({ 'config.get': () => config() });
    renderWithQueries(<SettingsView onClose={() => {}} initialSection="terminal" />);
    expect(await screen.findByRole('spinbutton', { name: 'Font size' })).toBeInTheDocument();
    expect(tabButton('Terminal')).toHaveAttribute('aria-current', 'page');
  });

  it('moves between the sections with Up and Down', async () => {
    const { user } = setup();
    await screen.findByRole('spinbutton', { name: 'Search depth' });
    tabButton('General').focus();
    await user.keyboard('{ArrowDown}');
    expect(tabButton('Themes')).toHaveFocus();
    expect(tabButton('Themes')).toHaveAttribute('aria-current', 'page');
  });

  it('moves between the sections with Left and Right, for the row of a narrow page', async () => {
    const { user } = setup();
    await screen.findByRole('spinbutton', { name: 'Search depth' });
    tabButton('General').focus();
    await user.keyboard('{ArrowRight}');
    expect(tabButton('Themes')).toHaveFocus();
    expect(tabButton('Themes')).toHaveAttribute('aria-current', 'page');
    await user.keyboard('{ArrowLeft}');
    expect(tabButton('General')).toHaveFocus();
    // Alt and an arrow is a shortcut of the app, such as the one for the next session.
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(tabButton('General')).toHaveFocus();
  });

  it('saves a folder added to the folders that the launcher searches', async () => {
    const { user, saveConfig } = setup();
    const roots = await screen.findByRole('group', { name: 'Folders that the launcher searches' });
    await user.type(within(roots).getByRole('textbox', { name: 'New folder' }), '~/work');
    await user.click(within(roots).getByRole('button', { name: 'Add' }));
    expect(savedConfig(saveConfig).roots).toEqual(['~/Documents', '~/work']);
  });

  it('saves a pinned folder list without the folder that was removed', async () => {
    const { user, saveConfig } = setup();
    const pinned = await screen.findByRole('group', { name: 'Pinned folders' });
    await user.click(
      within(pinned).getByRole('button', { name: 'Remove ~/Documents/widgets-api' }),
    );
    expect(savedConfig(saveConfig).pinned).toEqual([]);
  });

  it('saves a changed editor command on Enter', async () => {
    const { user, saveConfig } = setup();
    const editor = await screen.findByRole('textbox', { name: 'Editor command' });
    await user.clear(editor);
    await user.type(editor, 'zed {{file}:{{line}{Enter}');
    expect(savedConfig(saveConfig).editor).toBe('zed {file}:{line}');
  });

  it('puts the saved command back in the field when the owner cancels the save', async () => {
    const { user, saveConfig } = setup();
    saveConfig.mockImplementation(async () => ({ saved: false, config: config() }));
    const editor = await screen.findByRole('textbox', { name: 'Editor command' });
    await user.clear(editor);
    await user.type(editor, 'zed {{file}:{{line}{Enter}');
    await waitFor(() => expect(editor).toHaveValue(config().editor));
  });

  it('shows a refused value next to its field', async () => {
    const { user, saveConfig } = setup();
    saveConfig.mockImplementation(async () => ({
      saved: false,
      config: config(),
      error: 'Too big: expected number to be <=32',
    }));
    await openSection(user, 'Terminal');
    const fontSize = screen.getByRole('spinbutton', { name: 'Font size' });
    await user.clear(fontSize);
    await user.type(fontSize, '40{Enter}');
    expect(savedConfig(saveConfig).terminal.fontSize).toBe(40);
    await waitFor(() => expect(fontSize).toHaveAccessibleDescription(/<=32/));
  });

  it('saves the choice of what a right click does, and the most shell rows', async () => {
    const { user, saveConfig } = setup();
    await openSection(user, 'Terminal');
    await user.click(screen.getByRole('radio', { name: 'Opens a menu' }));
    expect(savedConfig(saveConfig).terminal.rightClick).toBe('menu');
    const rows = screen.getByRole('radiogroup', { name: 'Most shell rows' });
    await user.click(within(rows).getByRole('radio', { name: '3' }));
    expect(savedConfig(saveConfig).terminal.shellRows).toBe(3);
  });

  it('saves an empty resume command as no resume command', async () => {
    const { user, saveConfig } = setup();
    await openSection(user, 'Agents');
    await user.click(screen.getByRole('button', { name: 'claude' }));
    const claude = screen.getByRole('group', { name: 'claude' });
    const resume = within(claude).getByRole('textbox', { name: 'Resume command' });
    await user.clear(resume);
    await user.tab();
    expect(saveConfig).not.toHaveBeenCalled();
    await user.click(within(claude).getByRole('button', { name: 'Save Resume command' }));
    expect(savedConfig(saveConfig).agents.claude!.resume).toBeNull();
  });

  it('saves the model arguments of an agent, and drops them when the field is cleared', async () => {
    const { user, saveConfig } = setup();
    await openSection(user, 'Agents');
    await user.click(screen.getByRole('button', { name: 'claude' }));
    const claude = screen.getByRole('group', { name: 'claude' });
    const model = within(claude).getByRole('textbox', { name: 'Model arguments' });
    await user.clear(model);
    await user.type(model, '-m {{model}');
    await user.click(within(claude).getByRole('button', { name: 'Save Model arguments' }));
    expect(savedConfig(saveConfig).agents.claude!.model).toBe('-m {model}');
    await user.clear(model);
    await user.click(within(claude).getByRole('button', { name: 'Save Model arguments' }));
    expect(savedConfig(saveConfig).agents.claude).not.toHaveProperty('model');
  });

  it('saves the instructions for each session, and offers the default back once they changed', async () => {
    const { user, saveConfig } = setup();
    await openSection(user, 'Agents');
    const field = screen.getByRole('textbox', { name: 'Instructions for each session' });
    expect(field).toHaveValue(DEFAULT_AGENT_INSTRUCTIONS);
    const reset = { name: 'Reset instructions for each session to the default' };
    expect(screen.queryByRole('button', reset)).not.toBeInTheDocument();
    await user.clear(field);
    await user.type(field, 'Report to the hub.');
    await user.tab();
    expect(savedConfig(saveConfig).agentInstructions).toBe('Report to the hub.');
  });

  it('puts back the default instructions for each session', async () => {
    const { user, saveConfig } = setup(config({ agentInstructions: 'Report to the hub.' }));
    await openSection(user, 'Agents');
    await user.click(
      screen.getByRole('button', { name: 'Reset instructions for each session to the default' }),
    );
    expect(savedConfig(saveConfig).agentInstructions).toBe(DEFAULT_AGENT_INSTRUCTIONS);
  });

  it('shows each agent on one closed line with its start command', async () => {
    const current = config();
    current.agents.local = { command: 'my-agent', resume: null };
    const { user } = setup(current);
    await openSection(user, 'Agents');
    const claude = screen.getByRole('button', { name: 'claude' });
    expect(claude).toHaveAttribute('aria-expanded', 'false');
    expect(claude).toHaveAccessibleDescription(/Default.*claude/);
    expect(screen.getByRole('button', { name: 'gemini' })).toHaveAccessibleDescription(
      'agy --server',
    );
    expect(screen.getByRole('button', { name: 'local' })).toHaveAccessibleDescription(
      /cannot resume/,
    );
    expect(screen.queryByRole('textbox', { name: 'Start command' })).not.toBeInTheDocument();
    await user.click(claude);
    expect(claude).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(screen.getByRole('group', { name: 'claude' })).getByRole('textbox', {
        name: 'Start command',
      }),
    ).toHaveValue('claude');
    await user.click(claude);
    expect(screen.queryByRole('group', { name: 'claude' })).not.toBeInTheDocument();
  });

  it('opens an added agent, so that its commands can be set at once', async () => {
    const { user } = setup();
    await openSection(user, 'Agents');
    await user.type(screen.getByRole('textbox', { name: 'New agent name' }), 'fake{Enter}');
    expect(await screen.findByRole('button', { name: 'fake' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('keeps an agent open with the refused command while a save of its commands is refused', async () => {
    const { user, saveConfig } = setup();
    saveConfig.mockResolvedValue({ saved: false, config: null, error: 'The command is wrong.' });
    await openSection(user, 'Agents');
    const claude = screen.getByRole('button', { name: 'claude' });
    await user.click(claude);
    const command = screen.getByRole('textbox', { name: 'Start command' });
    await user.clear(command);
    await user.type(command, 'claud');
    await user.click(screen.getByRole('button', { name: 'Save Start command' }));
    await user.click(claude);
    expect(claude).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('The command is wrong.');
    expect(screen.getByRole('textbox', { name: 'Start command' })).toHaveValue('claud');
  });

  it.each(['Start command', 'Resume command'])(
    'warns while the %s starts more than the agent, and still saves it',
    async (label) => {
      const { user, saveConfig } = setup();
      await openSection(user, 'Agents');
      await user.click(screen.getByRole('button', { name: 'claude' }));
      const command = screen.getByRole('textbox', { name: label });
      expect(command).not.toHaveAccessibleDescription(/does more than start the agent/);
      await user.type(command, ' | less');
      expect(command).toHaveAccessibleDescription(/does more than start the agent/);
      await user.click(screen.getByRole('button', { name: `Save ${label}` }));
      const { claude } = savedConfig(saveConfig).agents;
      expect(label === 'Start command' ? claude!.command : claude!.resume).toMatch(/ \| less$/);
      await user.clear(command);
      await user.type(command, 'claude');
      expect(command).not.toHaveAccessibleDescription(/does more than start the agent/);
    },
  );

  it('saves an added agent and a changed default agent', async () => {
    const { user, saveConfig } = setup();
    await openSection(user, 'Agents');
    await user.type(screen.getByRole('textbox', { name: 'New agent name' }), 'fake{Enter}');
    expect(savedConfig(saveConfig).agents.fake).toEqual({ command: 'fake', resume: null });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Default agent' }), 'codex');
    expect(savedConfig(saveConfig).defaultAgent).toBe('codex');
  });

  it('shows the logo of each agent in the list of agents and in the default agent choices', async () => {
    const { user } = setup();
    await openSection(user, 'Agents');
    const logo = (element: HTMLElement) => element.querySelector('[data-provider]');
    const choice = screen.getByRole('combobox', { name: 'Default agent' });
    for (const agent of ['claude', 'codex', 'gemini']) {
      expect(logo(screen.getByRole('button', { name: agent, expanded: false }))).toHaveAttribute(
        'data-provider',
        agent,
      );
      expect(logo(within(choice).getByRole('option', { name: agent }))).toHaveAttribute(
        'data-provider',
        agent,
      );
    }
  });

  it('saves the switches of the Windows and Git tabs', async () => {
    const { user, saveConfig } = setup();
    await openSection(user, 'Windows');
    await user.click(screen.getByRole('switch', { name: /floating panel when the window/ }));
    expect(savedConfig(saveConfig).panelOnMinimize).toBe(false);
    await user.click(screen.getByRole('switch', { name: /Keep sessionhub in the system tray/ }));
    expect(savedConfig(saveConfig).closeToTray).toBe(false);
    await openSection(user, 'Git');
    await user.click(screen.getByRole('switch', { name: /Check GitHub/ }));
    expect(savedConfig(saveConfig).hosts.github.enabled).toBe(false);
  });

  it('offers no tray switch for an older daemon, which cannot save it', async () => {
    const older = config();
    Reflect.deleteProperty(older, 'closeToTray');
    const { user } = setup(older);
    await openSection(user, 'Windows');
    expect(screen.queryByRole('switch', { name: /Keep sessionhub in/ })).not.toBeInTheDocument();
    expect(screen.getByText('Restart the daemon to change this setting.')).toBeVisible();
  });

  it('saves the zoom, and names the keys that change it', async () => {
    const { user, saveConfig } = setup();
    const zoomIn = await screen.findByRole('button', { name: 'Zoom in' });
    expect(screen.getByRole('group', { name: 'Zoom' })).toHaveTextContent(
      'Ctrl + and Ctrl - change it from anywhere, and Ctrl 0 resets it.',
    );
    await user.click(zoomIn);
    await waitFor(() => expect(saveConfig).toHaveBeenCalled(), { timeout: 2000 });
    expect(savedConfig(saveConfig).zoom).toBe(105);
  });

  it('names no zoom key that is off', async () => {
    setup({ ...config(), shortcuts: { zoomIn: null, zoomReset: null } });
    const zoom = await screen.findByRole('group', { name: 'Zoom' });
    expect(zoom).toHaveTextContent('Ctrl - changes it from anywhere.');
    expect(zoom).not.toHaveTextContent('resets');
  });

  it('offers no zoom for an older daemon, which cannot save it', async () => {
    const older = config();
    Reflect.deleteProperty(older, 'zoom');
    setup(older);
    expect(await screen.findByText('Restart the daemon to change this setting.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Zoom in' })).not.toBeInTheDocument();
  });

  it('says that XWayland applies when the app starts again', async () => {
    const { user } = setup();
    await openSection(user, 'Windows');
    expect(screen.getByRole('switch', { name: /XWayland/ })).toHaveAccessibleDescription(
      /starts again/,
    );
  });

  it('closes on Escape and on Back', async () => {
    const { user, onClose } = setup();
    await screen.findByRole('heading', { name: 'Settings' });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('stays open on an Escape that closes an open list of agents', async () => {
    const { user, onClose } = setup();
    await openSection(user, 'Agents');
    const choice = screen.getByRole('combobox', { name: 'Default agent' });
    const option = within(choice).getByRole('option', { name: 'codex' });
    // Prevented, the key does not close the list.
    expect(fireEvent.keyDown(option, { key: 'Escape' })).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(choice, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('takes back an unsaved edit on Escape before it closes', async () => {
    const { user, onClose, saveConfig } = setup();
    const editor = await screen.findByRole('textbox', { name: 'Editor command' });
    await user.type(editor, ' --wait');
    await user.keyboard('{Escape}');
    expect(editor).toHaveValue(config().editor);
    expect(onClose).not.toHaveBeenCalled();
    expect(saveConfig).not.toHaveBeenCalled();
  });
});
