import { describe, expect, it } from 'vitest';
import { projectStep, session } from '../../test/fixtures.ts';
import { describeChange } from './planChange.ts';

const steps = [
  projectStep({ id: 'a', title: 'Agree on the format' }),
  projectStep({ id: 'b', title: 'Export command' }),
];
const sessions = [session({ id: 's1', title: 'Export API' })];

describe('describeChange', () => {
  it('shows the proposed summary in full, so the owner sees what they approve', () => {
    expect(describeChange({ kind: 'summary', text: 'Export and import.' }, steps, sessions)).toBe(
      'Change the summary to: Export and import.',
    );
  });

  it('says that an empty summary clears it', () => {
    expect(describeChange({ kind: 'summary', text: '  ' }, steps, sessions)).toBe(
      'Clear the summary',
    );
  });

  it('names the steps and sessions of a change by their titles', () => {
    expect(describeChange({ kind: 'move', stepId: 'b', after: 'a' }, steps, sessions)).toBe(
      'Move the step "Export command" after the step "Agree on the format"',
    );
    expect(describeChange({ kind: 'assign', stepId: 'a', sessionId: 's1' }, steps, sessions)).toBe(
      'Give the step "Agree on the format" to Export API',
    );
  });

  it('names a step that is gone as such', () => {
    expect(describeChange({ kind: 'remove', stepId: 'x' }, steps, sessions)).toBe(
      'Remove a step that is gone',
    );
  });

  it('shows the owner the prerequisites and destination they approve', () => {
    const change = { kind: 'declare', stepId: 'b' } as const;
    expect(
      describeChange({ ...change, waitsFor: ['a'], repository: '/src/api' }, steps, sessions),
    ).toMatch(/Export command.*Agree on the format.*\/src\/api/);
    expect(describeChange({ ...change, waitsFor: [], repository: null }, steps, sessions)).toMatch(
      /Export command.*no prerequisites.*no repository/,
    );
  });
});
