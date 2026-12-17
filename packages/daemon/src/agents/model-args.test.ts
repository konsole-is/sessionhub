import { describe, expect, it } from 'vitest';
import { modelArgs, modelTemplate, rejectUnsafeModel } from './model-args.ts';

describe('modelTemplate', () => {
  it('is the model arguments of the agent configuration', () => {
    expect(modelTemplate('fake', { command: 'fake', resume: null, model: '-m {model}' })).toBe(
      '-m {model}',
    );
  });

  it('falls back to the built-in agent with the same name and command', () => {
    expect(modelTemplate('claude', { command: 'claude', resume: null })).toBe('--model {model}');
  });

  it('is undefined for an agent that the configuration and the built-in agents give no model', () => {
    expect(modelTemplate('fake', { command: 'fake', resume: null })).toBeUndefined();
    // Another command can take other arguments than the built-in agent of that name.
    expect(modelTemplate('claude', { command: 'my-claude', resume: null })).toBeUndefined();
  });
});

describe('modelArgs', () => {
  it('puts the variable in place of {model}, also where the owner quoted it', () => {
    expect(modelArgs('--model {model}')).toBe(' --model "$SESSIONHUB_MODEL"');
    expect(modelArgs(`--model '{model}'`)).toBe(' --model "$SESSIONHUB_MODEL"');
  });
});

describe('rejectUnsafeModel', () => {
  it('accepts an alias or a full model id', () => {
    expect(() => rejectUnsafeModel('sonnet')).not.toThrow();
    expect(() => rejectUnsafeModel('claude-opus-5-5[1m]')).not.toThrow();
  });

  it('refuses an empty model, an option, a control character and a long name', () => {
    for (const model of ['', '--settings=x', 'son\nnet', 'a'.repeat(201)])
      expect(() => rejectUnsafeModel(model)).toThrow(expect.objectContaining({ code: 'invalid' }));
  });
});
