import { describe, expect, it } from 'vitest';
import { session } from '../../test/fixtures.ts';
import { restartLabel } from './label.ts';

const idle = { safe: true, midTurn: [], background: [], live: [], needsReopen: [] };

describe('restartLabel', () => {
  it('names the daemon when a restart is safe', () => {
    expect(restartLabel(idle)).toBe('Safe to restart daemon');
  });

  it('says only that the daemon is busy, without a count', () => {
    const status = {
      ...idle,
      safe: false,
      midTurn: [session({ id: 's1' })],
      background: [session({ id: 's2' }), session({ id: 's3' })],
    };
    expect(restartLabel(status)).toBe('Daemon busy');
  });

  it('counts the sessions to reopen first', () => {
    expect(restartLabel({ ...idle, safe: false, needsReopen: [session({ id: 's1' })] })).toBe(
      '1 session to reopen',
    );
  });
});
