import { describe, expect, it } from 'vitest';
import type { PlanChange } from '@sessionhub/protocol';
import { inCallOrder, type AgentPlanChange } from './plan-change-order.ts';

const add = (title: string, after?: string | null): AgentPlanChange => ({
  kind: 'add',
  title,
  sessionId: null,
  ...(after === undefined ? {} : { after }),
});

/** The step order that the changes give when applied one after the other, as the log does. */
function apply(plan: string[], changes: PlanChange[]): string[] {
  const order = [...plan];
  const place = (title: string, after: string | null) =>
    order.splice(after === null ? 0 : order.indexOf(after) + 1, 0, title);
  for (const change of changes) {
    if (change.kind === 'add') place(change.title, change.after);
    if (change.kind === 'remove') order.splice(order.indexOf(change.stepId), 1);
    if (change.kind === 'move') {
      order.splice(order.indexOf(change.stepId), 1);
      place(change.stepId, change.after);
    }
  }
  return order;
}

describe('inCallOrder', () => {
  it('puts three adds without after at the end, in the order of the call', () => {
    const plan = ['s1', 's2'];
    expect(apply(plan, inCallOrder([add('A'), add('B'), add('C')], plan))).toEqual([
      's1',
      's2',
      'A',
      'B',
      'C',
    ]);
  });

  it('puts adds without after in an empty plan in the order of the call', () => {
    expect(apply([], inCallOrder([add('A'), add('B')], []))).toEqual(['A', 'B']);
  });

  it('puts an add without after at the end when an earlier change removed the last step', () => {
    const plan = ['s1', 's2'];
    const changes = inCallOrder([{ kind: 'remove', stepId: 's2' }, add('A'), add('B')], plan);
    expect(apply(plan, changes)).toEqual(['s1', 'A', 'B']);
    expect(changes.filter((change) => change.kind === 'add')).not.toContainEqual(
      expect.objectContaining({ after: 's2' }),
    );
  });

  it('keeps an add with after a step, and an add with after null, where the call puts them', () => {
    const plan = ['s1', 's2'];
    const changes = inCallOrder([add('A'), add('B', 's1'), add('C', null), add('D', 's1')], plan);
    expect(apply(plan, changes)).toEqual(['C', 's1', 'D', 'B', 's2', 'A']);
  });

  it('keeps the place of new steps when a later move or remove changes the plan around them', () => {
    const plan = ['s1', 's2', 's3'];
    const changes = inCallOrder(
      [
        add('A'),
        { kind: 'move', stepId: 's3', after: 's1' },
        add('B', 's2'),
        { kind: 'remove', stepId: 's2' },
        add('C'),
      ],
      plan,
    );
    expect(apply(plan, changes)).toEqual(['s1', 's3', 'B', 'A', 'C']);
  });

  it('keeps the other changes in the order of the call, before the adds', () => {
    const plan = ['s1'];
    const rename: PlanChange = { kind: 'rename', stepId: 's1', title: 'Parser' };
    const summary: PlanChange = { kind: 'summary', text: 'CSV export' };
    expect(inCallOrder([summary, add('A'), rename], plan)).toEqual([
      summary,
      rename,
      { kind: 'add', title: 'A', after: 's1', sessionId: null },
    ]);
  });

  it('refuses an add or a move after a step that the plan does not hold at that point', () => {
    for (const changes of [
      [{ kind: 'remove', stepId: 's1' } as const, add('A', 's1')],
      [add('A', 'gone')],
      [{ kind: 'move', stepId: 's1', after: 'gone' } as const],
    ])
      expect(() => inCallOrder(changes, ['s1', 's2'])).toThrow(
        expect.objectContaining({ code: 'unknown_step' }),
      );
  });
});
