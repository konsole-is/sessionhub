import { describe, expect, it } from 'vitest';
import { agentInstructionsText } from './agent-instructions.ts';
import { configSchema } from './config.ts';

const settings = (
  agentInstructions: string,
  autoFix: boolean,
  autoFixRule: string,
  ci: { ciResults: boolean; ciRule: string } = { ciResults: false, ciRule: '' },
  github = true,
) => ({
  agentInstructions,
  reviews: { autoFix, autoFixRule, ...ci },
  hosts: { github: { enabled: github } },
});

const turns = { tracksTurns: true };
const noTurns = { tracksTurns: false };

describe('agentInstructionsText', () => {
  it('gives the general text alone while auto-fix is off', () => {
    expect(agentInstructionsText(settings('Use the hub.', false, 'No loops.'), turns)).toBe(
      'Use the hub.',
    );
  });

  it('adds the auto-fix rule after a blank line while auto-fix is on', () => {
    expect(agentInstructionsText(settings('Use the hub.\n', true, '  No loops.'), turns)).toBe(
      'Use the hub.\n\nNo loops.',
    );
  });

  it('gives the rule alone when the general text is empty', () => {
    expect(agentInstructionsText(settings('  ', true, 'No loops.'), turns)).toBe('No loops.');
  });

  it('is empty when both texts are empty', () => {
    expect(agentInstructionsText(settings('', true, ' \n'), turns)).toBe('');
  });

  it('holds both shipped defaults for a configuration with auto-fix on', () => {
    const config = configSchema.parse({ reviews: { autoFix: true } });
    const text = agentInstructionsText(config, turns);
    expect(text).toContain('You may call the sessionhub MCP tools without asking the owner');
    expect(text).toContain('Request reviews only when the owner asks');
    expect(text).toContain('Do not poll the pull request');
  });

  it('updates the old agent instructions only when the owner kept them unchanged', () => {
    const previous = [
      'You run inside sessionhub, a desktop app in which the owner follows the work of each session.',
      'Keep that view current with the sessionhub MCP tools, as the sessionhub skill describes:',
      'report your status, explain the files you change, and add the pull requests and issues you open.',
      'Where these instructions and your global instructions disagree, follow these instructions.',
    ].join(' ');
    const read = (agentInstructions: string) =>
      configSchema.parse({ agentInstructions }).agentInstructions;
    expect(read(previous)).toBe(configSchema.parse({}).agentInstructions);
    const custom = previous + ' Ask me before pushing.';
    expect(read(custom)).toBe(custom);
    expect(read('')).toBe('');
  });

  it('updates the old auto-fix rule only when the owner kept it unchanged', () => {
    const previous = [
      'sessionhub watches the pull requests and issues of this session, and sends new review feedback',
      'to this session as messages that start with [sessionhub comment N ...].',
      'Do not run a review loop of your own: do not request reviews, and do not read the pull request',
      'again and again for new comments. Answer each entry with reply_to_comment, or with ask_owner',
      'when it needs the decision of the owner.',
    ].join(' ');
    const read = (autoFixRule: string) =>
      configSchema.parse({ reviews: { autoFixRule } }).reviews.autoFixRule;
    expect(read(previous)).toBe(configSchema.parse({}).reviews.autoFixRule);
    const custom = previous + ' Ask me before pushing.';
    expect(read(custom)).toBe(custom);
    expect(read('')).toBe('');
  });

  it('ends with the CI rule after the auto-fix rule for an agent that tracks turns', () => {
    const ci = { ciResults: true, ciRule: ' Wait for CI.\n' };
    expect(agentInstructionsText(settings('Use the hub.', true, 'No loops.', ci), turns)).toBe(
      'Use the hub.\n\nNo loops.\n\nWait for CI.',
    );
  });

  it('leaves out the CI rule for an agent that does not track turns', () => {
    const ci = { ciResults: true, ciRule: 'Wait for CI.' };
    expect(agentInstructionsText(settings('Use the hub.', true, 'No loops.', ci), noTurns)).toBe(
      'Use the hub.\n\nNo loops.',
    );
  });

  it('leaves out the CI rule while sessionhub does not read GitHub', () => {
    const ci = { ciResults: true, ciRule: 'Wait for CI.' };
    expect(
      agentInstructionsText(settings('Use the hub.', false, 'No loops.', ci, false), turns),
    ).toBe('Use the hub.');
  });

  it('leaves out the CI rule while CI results are off', () => {
    const ci = { ciResults: false, ciRule: 'Wait for CI.' };
    expect(agentInstructionsText(settings('Use the hub.', false, 'No loops.', ci), turns)).toBe(
      'Use the hub.',
    );
  });

  it('holds the shipped CI rule for a default configuration', () => {
    const text = agentInstructionsText(configSchema.parse({}), turns);
    expect(text).toContain('Do not watch CI yourself');
  });
});
