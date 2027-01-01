import { describe, expect, it } from 'vitest';
import { DEFAULT_CI_INSTRUCTIONS, DEFAULT_CI_RULE } from './agent-instructions.ts';
import { configSchema, stepZoom } from './config.ts';
import { DEFAULT_FOLLOW_INSTRUCTIONS } from './review-messages.ts';

it('opens and resumes Gemini in the native shared terminal', () => {
  expect(configSchema.parse({}).agents.gemini).toEqual({
    command: 'agy --server',
    resume: 'agy --server --conversation {id}',
    model: '--model {model}',
    prompt: '--prompt-interactive {prompt}',
  });
});

describe('agent default models', () => {
  it('keeps separate model choices and leaves the arguments alone', () => {
    const { agents } = configSchema.parse({
      agents: {
        claude: { command: 'claude', defaultModel: ' sonnet ', model: '-m {model}' },
        codex: { command: 'codex', defaultModel: 'custom/id' },
      },
    });
    expect(agents.claude).toMatchObject({ defaultModel: 'sonnet', model: '-m {model}' });
    expect(agents.codex?.defaultModel).toBe('custom/id');
    expect(configSchema.parse({}).agents.claude?.defaultModel).toBeUndefined();
  });

  it('refuses invalid model names before saving', () => {
    for (const defaultModel of [' ', ' --settings', 'x\ny', 'x'.repeat(201)]) {
      const agents = { claude: { command: 'claude', defaultModel } };
      expect(configSchema.safeParse({ agents }).success).toBe(false);
    }
  });

  it('requires model arguments when a custom start command has a default model', () => {
    const codex = { command: 'codex --profile work', defaultModel: 'work-model' };
    expect(configSchema.safeParse({ agents: { codex } }).success).toBe(false);
    const agents = { codex: { ...codex, model: '--model {model}' } };
    expect(configSchema.safeParse({ agents }).success).toBe(true);
  });
});

describe('configSchema session loading animations', () => {
  it('enables animations for existing files and preserves an explicit opt-out', () => {
    expect(configSchema.parse({}).sessionLoadingAnimations).toBe(true);
    expect(configSchema.parse({ sessionLoadingAnimations: false }).sessionLoadingAnimations).toBe(
      false,
    );
  });
});

describe('configSchema reviews CI results', () => {
  it('turns CI results on with the default rule and instructions', () => {
    const { reviews } = configSchema.parse({});
    expect(reviews.ciResults).toBe(true);
    expect(reviews.ciRule).toBe(DEFAULT_CI_RULE);
    expect(reviews.ciInstructions).toBe(DEFAULT_CI_INSTRUCTIONS);
  });

  it('gives the CI defaults also when the file sets other review settings', () => {
    const { reviews } = configSchema.parse({ reviews: { autoFix: true } });
    expect(reviews.ciResults).toBe(true);
    expect(reviews.ciRule).toBe(DEFAULT_CI_RULE);
  });

  it('keeps the CI values that the file gives', () => {
    const { reviews } = configSchema.parse({
      reviews: { ciResults: false, ciRule: 'Rule.', ciInstructions: 'Fix it.' },
    });
    expect(reviews).toMatchObject({ ciResults: false, ciRule: 'Rule.', ciInstructions: 'Fix it.' });
  });
});

describe('configSchema review start instructions', () => {
  it('are empty by default, also when the file sets other review settings', () => {
    expect(configSchema.parse({}).reviews.startInstructions).toBe('');
    const { reviews } = configSchema.parse({ reviews: { autoFix: true } });
    expect(reviews.startInstructions).toBe('');
  });
});

describe('configSchema instructions after a review', () => {
  it('have a default that a file can replace, also with nothing', () => {
    const read = (reviews: object) => configSchema.parse({ reviews }).reviews.follow.instructions;
    expect(configSchema.parse({}).reviews.follow.instructions).toBe(DEFAULT_FOLLOW_INSTRUCTIONS);
    expect(read({ autoFix: true })).toBe(DEFAULT_FOLLOW_INSTRUCTIONS);
    expect(read({ follow: {} })).toBe(DEFAULT_FOLLOW_INSTRUCTIONS);
    expect(read({ follow: { instructions: '' } })).toBe('');
    expect(read({ follow: { instructions: 'x'.repeat(4000) } })).toHaveLength(4000);
    expect(() => read({ follow: { instructions: 'x'.repeat(4001) } })).toThrow(
      'the instructions must not be longer than 4000 characters',
    );
  });
});

describe('configSchema shortcuts', () => {
  it('gives a configuration without shortcuts an empty entry', () => {
    expect(configSchema.parse({}).shortcuts).toEqual({});
  });

  it('keeps the shortcuts that the file gives, also null and names that the app does not know', () => {
    const shortcuts = {
      rename: 'Alt+N',
      archive: null,
      noSuchAction: 'Alt+Q',
      editor: 'not a key',
    };
    expect(configSchema.parse({ shortcuts }).shortcuts).toEqual(shortcuts);
  });

  it('loads a configuration whose shortcuts hold a value that is not a key string', () => {
    const shortcuts = { archive: false, rename: 7, editor: 'Mod+Shift+E' };
    expect(configSchema.safeParse({ shortcuts }).success).toBe(true);
    expect(configSchema.parse({ shortcuts }).shortcuts).toEqual(shortcuts);
  });
});

describe('configSchema prompts', () => {
  it('gives a configuration without prompts an empty list', () => {
    expect(configSchema.parse({}).prompts).toEqual([]);
  });

  it('keeps the saved prompts in their order, also one that is half typed', () => {
    const prompts = [
      { name: 'Review loop', text: 'Run the review loop.' },
      { name: 'New prompt', text: '' },
    ];
    expect(configSchema.parse({ prompts }).prompts).toEqual(prompts);
  });
});

describe('configSchema terminal.shellRows', () => {
  it('opens at most two shell rows by default, also when the file sets other terminal settings', () => {
    expect(configSchema.parse({}).terminal.shellRows).toBe(2);
    expect(configSchema.parse({ terminal: { fontSize: 15 } }).terminal.shellRows).toBe(2);
  });

  it('takes a whole number from 1 to 4, and refuses any other', () => {
    for (const shellRows of [1, 4])
      expect(configSchema.parse({ terminal: { shellRows } }).terminal.shellRows).toBe(shellRows);
    for (const shellRows of [0, 5, 2.5])
      expect(configSchema.safeParse({ terminal: { shellRows } }).success).toBe(false);
  });

  it('takes the old shellColumns setting as shellRows when the file has no shellRows', () => {
    const parsed = configSchema.parse({ terminal: { fontSize: 15, shellColumns: 3 } }).terminal;
    expect(parsed).toMatchObject({ fontSize: 15, shellRows: 3 });
    expect(parsed).not.toHaveProperty('shellColumns');
  });

  it('keeps shellRows when the file has both settings', () => {
    expect(
      configSchema.parse({ terminal: { shellRows: 1, shellColumns: 3 } }).terminal.shellRows,
    ).toBe(1);
  });

  it('refuses an old shellColumns setting outside 1 to 4', () => {
    expect(configSchema.safeParse({ terminal: { shellColumns: 5 } }).success).toBe(false);
  });
});

describe('configSchema speech', () => {
  it('gives a configuration without speech the Moonshine model, and mutes other apps', () => {
    expect(configSchema.parse({}).speech).toEqual({ model: 'moonshine-base', muteOthers: true });
  });

  it('mutes other apps in a configuration from before the setting', () => {
    expect(configSchema.parse({ speech: { model: 'parakeet-ultra' } }).speech.muteOthers).toBe(
      true,
    );
  });

  it('keeps the mute of other apps off', () => {
    expect(configSchema.parse({ speech: { muteOthers: false } }).speech.muteOthers).toBe(false);
  });

  it.each(['parakeet-tdt-0.6b', 'parakeet-ultra'])('keeps the model %s', (model) => {
    expect(configSchema.parse({ speech: { model } }).speech.model).toBe(model);
  });

  it('refuses a speech model that it does not know', () => {
    expect(configSchema.safeParse({ speech: { model: 'whisper' } }).success).toBe(false);
  });
});

describe('configSchema hosts.github', () => {
  it('polls GitHub by default', () => {
    expect(configSchema.parse({}).hosts.github).toEqual({
      enabled: true,
      liveIntervalMinutes: 2,
      idleIntervalMinutes: 15,
    });
  });

  it('gives each parse its own hosts block', () => {
    const first = configSchema.parse({});
    first.hosts.github.enabled = false;
    expect(configSchema.parse({}).hosts.github.enabled).toBe(true);
  });

  it('reads the github block of a file from before the rename', () => {
    const github = { enabled: false, liveIntervalMinutes: 5, idleIntervalMinutes: 30 };
    const parsed = configSchema.parse({ github });
    expect(parsed.hosts.github).toEqual(github);
    expect(parsed).not.toHaveProperty('github');
  });

  it('keeps hosts.github over an old github block in the same file', () => {
    const parsed = configSchema.parse({
      github: { enabled: false },
      hosts: { github: { enabled: true, liveIntervalMinutes: 3, idleIntervalMinutes: 20 } },
    });
    expect(parsed.hosts.github.liveIntervalMinutes).toBe(3);
    expect(parsed.hosts.github.enabled).toBe(true);
  });
});

describe('zoom', () => {
  it('is 100 percent for a file from before the setting', () => {
    expect(configSchema.parse({}).zoom).toBe(100);
  });

  it.each([75, 105, 200])('takes %d', (zoom) => {
    expect(configSchema.parse({ zoom }).zoom).toBe(zoom);
  });

  it.each([70, 103, 205, '100'])('refuses %j', (zoom) => {
    expect(configSchema.safeParse({ zoom }).success).toBe(false);
  });
});

describe('stepZoom', () => {
  it('moves one step and stops at both ends', () => {
    expect(stepZoom(100, 1)).toBe(105);
    expect(stepZoom(100, -1)).toBe(95);
    expect(stepZoom(200, 1)).toBe(200);
    expect(stepZoom(75, -1)).toBe(75);
  });
});
