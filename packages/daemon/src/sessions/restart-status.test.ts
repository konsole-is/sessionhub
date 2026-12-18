import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Session, type SessionState } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import type { ProcessRow } from '../pty/background-commands.ts';
import type { TerminalHost } from '../pty/terminal-host.ts';
import { SessionService } from './session-service.ts';

/** Agent terminals whose shell has the process id 100 plus the number of the session. */
class FakeHost extends EventEmitter {
  pid(id: string): number | null {
    return 100 + Number(id.replace('term-', ''));
  }
}

/** The process tree of a shell `shell` whose agent `shell + 1000` runs a command in a group of its own. */
const busy = (shell: number): ProcessRow[] => [
  { pid: shell, ppid: 1, pgid: shell, tpgid: shell + 1000, name: 'bash' },
  { pid: shell + 1000, ppid: shell, pgid: shell + 1000, tpgid: shell + 1000, name: 'claude' },
  { pid: shell + 2000, ppid: shell + 1000, pgid: shell + 2000, tpgid: -1, name: 'bash' },
];

function setup(
  sessions: Array<{
    state: SessionState;
    agent?: string;
    attentionKind?: Session['attentionKind'];
  }>,
  rows: ProcessRow[],
) {
  const store = memoryStore();
  sessions.forEach(({ state, agent = 'claude', attentionKind }, index) => {
    store.insertSession(
      sessionRecord({
        id: `s${index}`,
        state,
        agent,
        ...(attentionKind ? { attention: 'Merge it?', attentionKind } : {}),
      }),
    );
    store.insertTerminal({
      id: `term-${index}`,
      sessionId: `s${index}`,
      kind: 'agent',
      title: '',
      cwd: '/r',
    });
  });
  const readProcesses = vi.fn(async () => rows);
  const service = new SessionService({
    store,
    host: new FakeHost() as unknown as TerminalHost,
    notifier: quietNotifier(),
    config: () => defaultConfig(),
    readProcesses,
  });
  return { service, readProcesses };
}

describe('SessionService.restartStatus', () => {
  it('is not safe when an idle Claude Code session still runs commands', async () => {
    const { service } = setup([{ state: 'idle' }, { state: 'idle' }], busy(100));
    const status = await service.restartStatus();
    expect(status.safe).toBe(false);
    expect(status.midTurn).toEqual([]);
    expect(status.background!.map((session) => session.id)).toEqual(['s0']);
  });

  it('counts a session that waits on a question as between turns', async () => {
    const { service } = setup(
      [
        { state: 'needs_you', attentionKind: 'question' },
        { state: 'needs_you', attentionKind: 'permission' },
      ],
      busy(100),
    );
    const status = await service.restartStatus();
    expect(status.midTurn.map((session) => session.id)).toEqual(['s1']);
    expect(status.background!.map((session) => session.id)).toEqual(['s0']);
  });

  it('counts a waiting session as busy, and an overdue one as between turns', async () => {
    const { service } = setup(
      [{ state: 'waiting' }, { state: 'needs_you', attentionKind: 'overdue' }],
      busy(999),
    );
    const status = await service.restartStatus();
    expect(status.midTurn.map((session) => session.id)).toEqual(['s0']);
    expect(status.safe).toBe(false);
  });

  it('is safe when no idle agent runs commands', async () => {
    const { service } = setup([{ state: 'idle' }], busy(999));
    expect(await service.restartStatus()).toMatchObject({ safe: true, background: [] });
  });

  it('does not check other agents, whose helpers can run in groups of their own', async () => {
    const { service } = setup([{ state: 'idle', agent: 'codex' }], busy(100));
    expect(await service.restartStatus()).toMatchObject({ safe: true, background: [] });
  });

  it('reads no processes when no Claude Code session is idle', async () => {
    const { service, readProcesses } = setup([{ state: 'working' }, { state: 'ended' }], []);
    const status = await service.restartStatus();
    expect(readProcesses).not.toHaveBeenCalled();
    expect(status.safe).toBe(false);
    expect(status.midTurn.map((session) => session.id)).toEqual(['s0']);
  });

  it('reads the processes once for checks close together', async () => {
    const { service, readProcesses } = setup([{ state: 'idle' }], []);
    await service.restartStatus();
    await service.restartStatus();
    expect(readProcesses).toHaveBeenCalledOnce();
  });
});
