import { describe, expect, it, vi } from 'vitest';
import type { RestartStatus, Session } from '@sessionhub/protocol';
import { notSafeReason, restartDaemon } from './restart-daemon.ts';

const session = { id: 's1' } as Session;
const status = (change: Partial<RestartStatus>): RestartStatus => ({
  safe: true,
  midTurn: [],
  background: [],
  live: [],
  needsReopen: [],
  ...change,
});

function daemon(current: RestartStatus) {
  return { restartStatus: vi.fn(async () => current), restartDaemon: vi.fn(async () => {}) };
}

describe('restartDaemon', () => {
  it('restarts at once when that is safe', async () => {
    const fake = daemon(status({}));
    const confirm = vi.fn(async () => true);
    expect(await restartDaemon(fake, confirm)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(fake.restartDaemon).toHaveBeenCalledOnce();
  });

  it('asks first when work would be cut off, and restarts after a yes', async () => {
    const fake = daemon(status({ safe: false, midTurn: [session] }));
    const confirm = vi.fn(async () => true);
    expect(await restartDaemon(fake, confirm)).toBe(true);
    expect(confirm).toHaveBeenCalledWith('1 session is in the middle of a turn.');
    expect(fake.restartDaemon).toHaveBeenCalledOnce();
  });

  it('leaves the daemon running after a no', async () => {
    const fake = daemon(status({ safe: false, background: [session, session] }));
    expect(await restartDaemon(fake, async () => false)).toBe(false);
    expect(fake.restartDaemon).not.toHaveBeenCalled();
  });
});

describe('notSafeReason', () => {
  it('names both reasons, in the plural where there are more', () => {
    expect(
      notSafeReason(status({ safe: false, midTurn: [session, session], background: [session] })),
    ).toBe(
      '2 sessions are in the middle of a turn. 1 session runs commands that their agent started.',
    );
  });
});
