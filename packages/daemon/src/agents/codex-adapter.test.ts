import { describe, expect, it, vi } from 'vitest';
import type { HookEventParams } from '@sessionhub/protocol';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import { CodexAdapter } from './codex-adapter.ts';
import { CodexInbox } from './codex-inbox.ts';

const THREAD = '01a289eb-65e1-7433-8a5f-46b2d51483c5';

function setup() {
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 'S', agent: 'codex' }));
  store.insertSession(sessionRecord({ id: 'C', agent: 'claude' }));
  const setInbox = vi.fn();
  const programOf = ({ agent }: { agent: string }) => (agent === 'codex' ? 'codex' : null);
  return { store, setInbox, adapter: new CodexAdapter({ store, env: {}, programOf, setInbox }) };
}

const start = (patch: Partial<HookEventParams> = {}): HookEventParams => ({
  agent: 'codex',
  event: 'SessionStart',
  payload: { session_id: THREAD },
  sessionEnv: 'S',
  configDir: null,
  ancestors: [],
  at: 1,
  ...patch,
});

describe('CodexAdapter', () => {
  it('records the id of the Codex session and gives the session an inbox', () => {
    const { store, setInbox, adapter } = setup();
    expect(adapter.handle(start({ configDir: '/home/me/.codex2' }))?.id).toBe('S');
    expect(store.getSession('S')).toMatchObject({
      agentSessionId: THREAD,
      configDir: '/home/me/.codex2',
    });
    expect(setInbox).toHaveBeenCalledExactlyOnceWith('S', expect.any(CodexInbox));
  });

  it('gives no inbox for a start that the hook spooled, because that agent can be gone', () => {
    const { store, setInbox, adapter } = setup();
    adapter.handle(start(), true);
    expect(store.getSession('S')!.agentSessionId).toBe(THREAD);
    expect(setInbox).not.toHaveBeenCalled();
  });

  it.each([
    ['an id that is not one of Codex', { payload: { session_id: '$(id)' } }],
    ['another event', { event: 'Stop' }],
    ['no session', { sessionEnv: null }],
    ['a session of another agent', { sessionEnv: 'C' }],
  ])('ignores an event with %s', (_, patch) => {
    const { setInbox, adapter } = setup();
    expect(adapter.handle(start(patch))).toBeNull();
    expect(setInbox).not.toHaveBeenCalled();
  });
});
