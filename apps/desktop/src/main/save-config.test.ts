import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { changedCommands, describeChanges, saveConfig } from './save-config.ts';

const base = (): Config => ({
  ...defaultConfig(),
  agents: { claude: { command: 'claude', resume: 'claude --resume {id}', prompt: '-- {prompt}' } },
  editor: 'code -g {file}:{line}',
  externalTerminal: 'x-terminal-emulator --working-directory={dir}',
});

function daemon(current: Config) {
  return {
    getConfig: vi.fn(async () => current),
    setConfig: vi.fn(async (config: Config) => config),
  };
}

describe('changedCommands', () => {
  it('finds no change when only other settings differ', () => {
    const after = { ...base(), scanDepth: 5, roots: ['~/work'] };
    expect(changedCommands(base(), after)).toEqual([]);
  });

  it('names a changed editor and external terminal command with the old and the new value', () => {
    const after = { ...base(), editor: 'zed {file}:{line}', externalTerminal: 'kitty -d {dir}' };
    expect(changedCommands(base(), after)).toEqual([
      { label: 'Editor command', before: 'code -g {file}:{line}', after: 'zed {file}:{line}' },
      {
        label: 'External terminal command',
        before: 'x-terminal-emulator --working-directory={dir}',
        after: 'kitty -d {dir}',
      },
    ]);
  });

  it('names each changed command of an agent', () => {
    const after = base();
    after.agents = {
      claude: { command: 'claude --verbose', resume: null, prompt: '-- {prompt}' },
    };
    expect(changedCommands(base(), after)).toEqual([
      { label: 'claude start command', before: 'claude', after: 'claude --verbose' },
      { label: 'claude resume command', before: 'claude --resume {id}', after: null },
    ]);
  });

  it('counts an added agent and a removed agent as changes', () => {
    const after = base();
    after.agents = { fake: { command: 'fake-agent', resume: null } };
    expect(changedCommands(base(), after)).toEqual([
      { label: 'claude start command', before: 'claude', after: null },
      { label: 'claude resume command', before: 'claude --resume {id}', after: null },
      { label: 'claude prompt arguments', before: '-- {prompt}', after: null },
      { label: 'fake start command', before: null, after: 'fake-agent' },
    ]);
  });

  it('names changed model arguments of an agent', () => {
    const after = base();
    after.agents = { claude: { ...base().agents.claude!, model: '--model {model}' } };
    expect(changedCommands(base(), after)).toEqual([
      { label: 'claude model arguments', before: null, after: '--model {model}' },
    ]);
  });
});

describe('describeChanges', () => {
  it('shows each change with its old and new command, and marks a missing one', () => {
    expect(
      describeChanges([
        { label: 'Editor command', before: 'code', after: 'zed' },
        { label: 'fake start command', before: null, after: 'fake-agent' },
      ]),
    ).toBe(
      'Editor command\nOld: code\nNew: zed\n\nfake start command\nOld: (none)\nNew: fake-agent',
    );
  });
});

describe('saveConfig', () => {
  it('saves a change to other settings without asking', async () => {
    const fake = daemon(base());
    const confirm = vi.fn(async () => true);
    const next = { ...base(), scanDepth: 5 };
    expect(await saveConfig(fake, next, confirm)).toEqual({ saved: true, config: next });
    expect(confirm).not.toHaveBeenCalled();
    expect(fake.setConfig).toHaveBeenCalledWith(next);
  });

  it('asks before it saves a changed editor command, and saves after a yes', async () => {
    const fake = daemon(base());
    const confirm = vi.fn(async () => true);
    const next = { ...base(), editor: 'zed {file}:{line}' };
    expect(await saveConfig(fake, next, confirm)).toEqual({ saved: true, config: next });
    expect(confirm).toHaveBeenCalledWith([
      { label: 'Editor command', before: 'code -g {file}:{line}', after: 'zed {file}:{line}' },
    ]);
    expect(fake.setConfig).toHaveBeenCalledWith(next);
  });

  it('saves nothing after a no, and gives back the saved configuration', async () => {
    const fake = daemon(base());
    const next = { ...base(), editor: 'zed {file}:{line}' };
    expect(await saveConfig(fake, next, async () => false)).toEqual({
      saved: false,
      config: base(),
    });
    expect(fake.setConfig).not.toHaveBeenCalled();
  });

  it('asks before it saves an added agent', async () => {
    const fake = daemon(base());
    const confirm = vi.fn(async () => false);
    const next = base();
    next.agents = { ...next.agents, fake: { command: 'fake-agent', resume: null } };
    await saveConfig(fake, next, confirm);
    expect(confirm).toHaveBeenCalledOnce();
    expect(fake.setConfig).not.toHaveBeenCalled();
  });

  it('refuses a value that the schema refuses, with the message of the schema', async () => {
    const fake = daemon(base());
    const confirm = vi.fn(async () => true);
    const next = { ...base(), terminal: { ...base().terminal, fontSize: 40 } };
    const result = await saveConfig(fake, next, confirm);
    expect(result).toMatchObject({ saved: false, config: base() });
    expect(result.error).toMatch(/32/);
    expect(confirm).not.toHaveBeenCalled();
    expect(fake.setConfig).not.toHaveBeenCalled();
  });

  it('refuses a value that is not a configuration at all', async () => {
    const fake = daemon(base());
    const result = await saveConfig(fake, 'not a config', async () => true);
    expect(result).toMatchObject({ saved: false, config: base() });
    expect(result.error).toBeTruthy();
    expect(fake.setConfig).not.toHaveBeenCalled();
  });

  it('reports a failed write as not saved, with its message', async () => {
    const fake = daemon(base());
    fake.setConfig.mockRejectedValueOnce(new Error('the disk is full'));
    const result = await saveConfig(fake, { ...base(), scanDepth: 4 }, async () => true);
    expect(result).toEqual({ saved: false, config: base(), error: 'the disk is full' });
  });
});
