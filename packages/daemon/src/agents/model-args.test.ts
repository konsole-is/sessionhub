import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { modelTemplate } from '@sessionhub/protocol';
import { checkedModel, modelArgs } from './model-args.ts';

describe('modelTemplate', () => {
  it('is the model arguments of the agent configuration', () => {
    expect(modelTemplate('fake', { command: 'fake', resume: null, model: '-m {model}' })).toBe(
      '-m {model}',
    );
  });

  it('falls back to the built-in agent with the same name and command', () => {
    expect(modelTemplate('claude', { command: 'claude', resume: null })).toBe('--model {model}');
  });

  it('treats blank arguments and arguments without {model} as absent', () => {
    for (const model of ['', '  ', '--fast'])
      expect(modelTemplate('claude', { command: 'claude', resume: null, model })).toBe(
        '--model {model}',
      );
    expect(modelTemplate('fake', { command: 'fake', resume: null, model: ' ' })).toBeUndefined();
  });

  it('is undefined for an agent that the configuration and the built-in agents give no model', () => {
    expect(modelTemplate('fake', { command: 'fake', resume: null })).toBeUndefined();
    // Another command can take other arguments than the built-in agent of that name.
    expect(modelTemplate('claude', { command: 'my-claude', resume: null })).toBeUndefined();
  });
});

describe('modelArgs', () => {
  /** The arguments that a shell gives a program for the words of `template`. */
  const shellArgs = (template: string, model: string): string[] =>
    JSON.parse(
      execFileSync(
        'sh',
        [
          '-c',
          `"${process.execPath}" -e 'console.log(JSON.stringify(process.argv.slice(1)))' --${modelArgs(template)}`,
        ],
        { env: { SESSIONHUB_MODEL: model }, encoding: 'utf8' },
      ),
    ) as string[];
  const model = `sonnet --settings=/tmp/example $HOME 'a"b`;

  it('gives the model as one argument wherever the template quotes it', () => {
    expect(shellArgs('--model {model}', model)).toEqual(['--model', model]);
    expect(shellArgs(`--model '{model}'`, model)).toEqual(['--model', model]);
    expect(shellArgs('--model "{model}"', model)).toEqual(['--model', model]);
    expect(shellArgs('--model "vendor/{model}"', model)).toEqual(['--model', `vendor/${model}`]);
    expect(shellArgs(`--model 'vendor/{model}'`, model)).toEqual(['--model', `vendor/${model}`]);
    expect(shellArgs('--model=vendor/{model}', model)).toEqual([`--model=vendor/${model}`]);
  });

  it('keeps the quotes and escapes of the rest of the template', () => {
    expect(shellArgs(`--note 'a "b' --path a\\ b --model {model}`, 'opus')).toEqual([
      '--note',
      'a "b',
      '--path',
      'a b',
      '--model',
      'opus',
    ]);
  });
});

describe('checkedModel', () => {
  it('gives an alias or a full model id without the spaces around it', () => {
    expect(checkedModel('sonnet')).toBe('sonnet');
    expect(checkedModel(' claude-opus-5-5[1m] ')).toBe('claude-opus-5-5[1m]');
  });

  it('refuses a blank model, an option, a control character and a long name', () => {
    for (const model of ['', '   ', '--settings=x', ' -p', 'son\nnet', 'a'.repeat(201)])
      expect(() => checkedModel(model)).toThrow(expect.objectContaining({ code: 'invalid' }));
  });

  it('refuses a control character or extra length also at the ends of the name', () => {
    for (const model of ['\nsonnet', 'sonnet\t', `sonnet${' '.repeat(200)}`])
      expect(() => checkedModel(model)).toThrow(expect.objectContaining({ code: 'invalid' }));
  });
});
