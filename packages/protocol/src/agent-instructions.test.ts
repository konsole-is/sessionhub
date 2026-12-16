import { describe, expect, it } from 'vitest';
import { agentInstructionsText } from './agent-instructions.ts';
import { configSchema } from './config.ts';

const settings = (agentInstructions: string, autoFix: boolean, autoFixRule: string) => ({
  agentInstructions,
  reviews: { autoFix, autoFixRule },
});

describe('agentInstructionsText', () => {
  it('gives the general text alone while auto-fix is off', () => {
    expect(agentInstructionsText(settings('Use the hub.', false, 'No loops.'))).toBe(
      'Use the hub.',
    );
  });

  it('adds the auto-fix rule after a blank line while auto-fix is on', () => {
    expect(agentInstructionsText(settings('Use the hub.\n', true, '  No loops.'))).toBe(
      'Use the hub.\n\nNo loops.',
    );
  });

  it('gives the rule alone when the general text is empty', () => {
    expect(agentInstructionsText(settings('  ', true, 'No loops.'))).toBe('No loops.');
  });

  it('is empty when both texts are empty', () => {
    expect(agentInstructionsText(settings('', true, ' \n'))).toBe('');
  });

  it('holds both shipped defaults for a configuration with auto-fix on', () => {
    const config = configSchema.parse({ reviews: { autoFix: true } });
    const text = agentInstructionsText(config);
    expect(text).toContain('sessionhub MCP tools');
    expect(text).toContain('Do not run a review loop of your own');
  });
});
