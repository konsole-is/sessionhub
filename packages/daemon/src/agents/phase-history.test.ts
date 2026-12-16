import type { Phase } from '@sessionhub/protocol';
import { describe, expect, it } from 'vitest';
import { keepPhaseHistory } from './phase-history.ts';

const pr = (n: number) => `https://github.com/acme/widgets/pull/${n}`;

describe('keepPhaseHistory', () => {
  it('keeps a done phase that the new report leaves out, in its old place', () => {
    const previous: Phase[] = [
      { title: 'Design', state: 'done' },
      { title: 'Build', state: 'done' },
      { title: 'Ship', state: 'doing' },
    ];
    const next: Phase[] = [
      { title: 'Design', state: 'done' },
      { title: 'Ship', state: 'done' },
    ];
    const { phases, kept } = keepPhaseHistory(previous, next);
    expect(phases.map((phase) => phase.title)).toEqual(['Design', 'Build', 'Ship']);
    expect(kept).toEqual(['the phase "Build"']);
  });

  it('keeps a done phase left out at the start before the first phase', () => {
    const { phases } = keepPhaseHistory(
      [
        { title: 'Old', state: 'done' },
        { title: 'Now', state: 'doing' },
      ],
      [{ title: 'Now', state: 'doing' }],
    );
    expect(phases.map((phase) => phase.title)).toEqual(['Old', 'Now']);
  });

  it('lets a report drop a phase or step that is not done', () => {
    const previous: Phase[] = [
      {
        title: 'Build',
        state: 'doing',
        items: [
          { title: 'Plan', state: 'next' },
          { title: 'Code', state: 'doing' },
        ],
      },
      { title: 'Maybe later', state: 'next' },
    ];
    const next: Phase[] = [
      { title: 'Build', state: 'doing', items: [{ title: 'Code', state: 'doing' }] },
    ];
    expect(keepPhaseHistory(previous, next)).toEqual({ phases: next, kept: [] });
  });

  it('keeps the done steps of a phase that the new report sends without steps', () => {
    const previous: Phase[] = [
      {
        title: 'Settings',
        state: 'done',
        items: [
          { title: 'Shortcuts', state: 'done', pullRequest: pr(39) },
          { title: 'Settings page', state: 'done', pullRequest: pr(42) },
        ],
      },
    ];
    const { phases, kept } = keepPhaseHistory(previous, [{ title: 'Settings', state: 'done' }]);
    expect(phases).toEqual(previous);
    expect(kept).toEqual([
      'the step "Shortcuts" of "Settings"',
      'the step "Settings page" of "Settings"',
    ]);
  });

  it('keeps a pull request link that the new report leaves out of a phase or step', () => {
    const previous: Phase[] = [
      {
        title: 'Worktrees',
        state: 'doing',
        pullRequest: pr(51),
        items: [{ title: 'Marker hook', state: 'done', pullRequest: pr(50) }],
      },
    ];
    const next: Phase[] = [
      { title: 'Worktrees', state: 'done', items: [{ title: 'Marker hook', state: 'done' }] },
    ];
    const { phases, kept } = keepPhaseHistory(previous, next);
    expect(phases).toEqual([
      {
        title: 'Worktrees',
        state: 'done',
        links: [{ kind: 'pr', url: pr(51), number: 51 }],
        pullRequest: pr(51),
        items: [
          {
            title: 'Marker hook',
            state: 'done',
            links: [{ kind: 'pr', url: pr(50), number: 50 }],
            pullRequest: pr(50),
          },
        ],
      },
    ]);
    expect(kept).toEqual([
      'the pull request of "Worktrees"',
      'the pull request of the step "Marker hook" of "Worktrees"',
    ]);
  });

  it('keeps a dropped pull request among the links, and lets the other links go', () => {
    const issue = 'https://github.com/acme/widgets/issues/9';
    const previous: Phase[] = [
      {
        title: 'Build',
        state: 'doing',
        links: [
          { kind: 'issue', url: issue, number: 9 },
          { kind: 'pr', url: pr(51), number: 51 },
          { kind: 'file', path: 'src/a.ts' },
        ],
      },
    ];
    const next: Phase[] = [
      { title: 'Build', state: 'doing', links: [{ kind: 'web', url: 'https://example.com/' }] },
    ];
    const { phases, kept } = keepPhaseHistory(previous, next);
    expect(phases[0]!.links).toEqual([
      { kind: 'web', url: 'https://example.com/' },
      { kind: 'pr', url: pr(51), number: 51 },
    ]);
    expect(phases[0]!.pullRequest).toBe(pr(51));
    expect(kept).toEqual(['the pull request of "Build"']);
  });

  it('counts a done step as kept when the new report moved it into another phase', () => {
    const previous: Phase[] = [
      { title: 'Fixes', state: 'doing', items: [{ title: 'Restart dialog', state: 'done' }] },
    ];
    const next: Phase[] = [
      { title: 'Fixes', state: 'doing', items: [] },
      { title: 'Restart', state: 'done', items: [{ title: 'Restart dialog', state: 'done' }] },
    ];
    expect(keepPhaseHistory(previous, next)).toEqual({ phases: next, kept: [] });
  });

  it('counts a done phase as kept when the new report made it a step', () => {
    const previous: Phase[] = [{ title: 'Coverage reminder', state: 'done' }];
    const next: Phase[] = [
      {
        title: 'Follow-up fixes',
        state: 'done',
        items: [{ title: 'Coverage reminder', state: 'done' }],
      },
    ];
    expect(keepPhaseHistory(previous, next)).toEqual({ phases: next, kept: [] });
  });

  it('keeps everything done when the new report has no phases', () => {
    const previous: Phase[] = [
      { title: 'Design', state: 'done' },
      { title: 'Build', state: 'doing' },
    ];
    expect(keepPhaseHistory(previous, []).phases).toEqual([{ title: 'Design', state: 'done' }]);
  });
});
