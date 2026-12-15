import { describe, expect, it } from 'vitest';
import { session } from '../../test/fixtures.ts';
import { restartLabel } from './label.ts';

const idle = { safe: true, midTurn: [], background: [], live: [], needsReopen: [] };

describe('restartLabel', () => {
  it('names the daemon when a restart is safe', () => {
    expect(restartLabel(idle)).toBe('Safe to restart daemon');
  });

  it('counts each busy session once, in the singular for one', () => {
    const one = session({ id: 's1' });
    expect(restartLabel({ ...idle, safe: false, midTurn: [one], background: [one] })).toBe(
      'Daemon busy: 1 session',
    );
  });

  it('counts sessions mid-turn and sessions with commands running together', () => {
    const status = {
      ...idle,
      safe: false,
      midTurn: [session({ id: 's1' })],
      background: [session({ id: 's2' }), session({ id: 's3' })],
    };
    expect(restartLabel(status)).toBe('Daemon busy: 3 sessions');
  });

  it('counts the sessions to reopen first', () => {
    expect(restartLabel({ ...idle, safe: false, needsReopen: [session({ id: 's1' })] })).toBe(
      '1 session to reopen',
    );
  });

  it('accepts a status from a daemon without background sessions', () => {
    const { background: _, ...older } = idle;
    expect(restartLabel({ ...older, safe: false, midTurn: [session({ id: 's1' })] })).toBe(
      'Daemon busy: 1 session',
    );
  });
});
