import { describe, expect, it } from 'vitest';
import { gitPhases } from './ProjectGitPage.tsx';

describe('gitPhases', () => {
  const holder = (stepId: string) => 'session-' + stepId;

  it('names the session of a step that the phase itself links to', () => {
    const [phase] = gitPhases([{ title: 'Export', state: 'doing', stepId: 'a' }], holder);
    expect(phase!.sessionIds).toEqual(['session-a']);
  });

  it('names the sessions of the steps under the phase', () => {
    const [phase] = gitPhases(
      [
        {
          title: 'Export',
          state: 'doing',
          items: [
            { title: 'Daemon', state: 'done', stepId: 'a' },
            { title: 'Notes', state: 'next' },
          ],
        },
      ],
      holder,
    );
    expect(phase!.sessionIds).toEqual(['session-a']);
  });

  it('numbers the steps across the whole plan', () => {
    const phases = gitPhases([
      { title: 'One', state: 'done', items: [{ title: 'A', state: 'done' }] },
      { title: 'Two', state: 'next', items: [{ title: 'B', state: 'next' }] },
    ]);
    expect(phases.map((phase) => phase.steps!.map((step) => step.position))).toEqual([[1], [2]]);
  });
});
