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
    expect(text).toContain('sessionhub MCP tools');
    expect(text).toContain('Do not run a review loop of your own');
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
