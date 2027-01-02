import type { Session } from '@sessionhub/protocol';
import { describe, expect, it } from 'vitest';
import { trayView } from './tray-view.ts';

let made = 0;
const session = (over: Partial<Session>): Session =>
  ({
    id: `s${++made}`,
    title: 'Fix the cart',
    state: 'working',
    review: null,
    done: null,
    ...over,
  }) as Session;
const done = { at: 1, clearedAt: null } as Session['done'];

describe('trayView', () => {
  it('counts a session with questions once for attention and keeps its working count', () => {
    const question = {
      id: 'q1',
      groupId: 'g',
      title: 'Ready?',
      options: [],
      at: 1,
      status: 'terminal' as const,
    };
    const pendingQuestions = [question, { ...question, id: 'q2' }];
    const view = trayView([
      session({ id: 'busy' }),
      session({ id: 'asking', pendingQuestions }),
      session({ state: 'needs_you', pendingQuestions }),
    ]);
    expect(view.summary).toBe('2 need you, 2 working');
    expect(view.rows.map(({ id }) => id).slice(0, 2)).toContain('asking');
  });

  it('puts the sessions that need the user first, then by state', () => {
    const view = trayView([
      session({ id: 'idle', state: 'idle' }),
      session({ id: 'waiting', state: 'waiting' }),
      session({ id: 'working' }),
      session({ id: 'needs', state: 'needs_you' }),
    ]);
    expect(view.rows.map(({ id }) => id)).toEqual(['needs', 'working', 'waiting', 'idle']);
    expect(view).toMatchObject({ waiting: 1, working: 1, more: 0 });
  });

  it.each([
    [['needs_you', 'working', 'starting'], '1 needs you, 2 working'],
    [['needs_you', 'needs_you'], '2 need you'],
    [['working'], '1 working'],
    [['idle'], 'No agent is working'],
    [[], 'No agent is working'],
  ] as const)('sums up %j', (states, summary) => {
    expect(trayView(states.map((state) => session({ state }))).summary).toBe(summary);
  });

  it('leaves out ended sessions, and done ones except live reviews', () => {
    const review = {} as Session['review'];
    const view = trayView([
      session({ state: 'ended' }),
      session({ state: 'archived' }),
      session({ state: 'idle', done }),
      session({ id: 'review', state: 'idle', done, review }),
    ]);
    expect(view.rows.map(({ id }) => id)).toEqual(['review']);
  });

  it('says how the pull request of a review ended, unless the review needs the user', () => {
    const review = { ended: 'merged' } as Session['review'];
    const view = trayView([
      session({ state: 'needs_you', review }),
      session({ state: 'idle', review }),
      session({ state: 'idle', review: {} as Session['review'] }),
    ]);
    expect(view.rows.map(({ ended }) => ended)).toEqual([undefined, 'merged', undefined]);
  });

  it('shows eight sessions and counts the others', () => {
    const view = trayView(Array.from({ length: 11 }, () => session({})));
    expect(view.rows).toHaveLength(8);
    expect(view.more).toBe(3);
  });

  it('shows no session while the daemon is away', () => {
    expect(trayView(null)).toEqual({
      waiting: 0,
      working: 0,
      summary: 'Connecting…',
      rows: [],
      more: 0,
    });
  });

  it('keeps the attention dot on a merged review until its question closes', () => {
    const review = { ended: 'merged' } as Session['review'];
    const asking = session({
      state: 'idle',
      review,
      pendingQuestions: [
        { id: 'q', groupId: 'g', title: 'Ready?', options: [], at: 1, status: 'terminal' },
      ],
    });
    const [row] = trayView([asking]).rows;
    expect(row?.state).toBe('needs_you');
    expect(row).not.toHaveProperty('ended');
    expect(trayView([{ ...asking, pendingQuestions: [] }]).rows[0]?.ended).toBe('merged');
  });
});
