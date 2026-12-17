import { describe, expect, it } from 'vitest';
import { defaultConfig, WAIT_MS } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { TerminalHost } from '../pty/terminal-host.ts';
import { SessionService } from './session-service.ts';

/** A session service with one session that has waited on CI on #120 since the time 1000. */
function setup() {
  const store = memoryStore();
  store.insertSession(
    sessionRecord({ id: 'a', state: 'waiting', attention: 'CI on #120', waitingSince: 1000 }),
  );
  const service = new SessionService({
    store,
    host: new TerminalHost(),
    notifier: quietNotifier(),
    config: () => defaultConfig(),
  });
  return { store, service };
}

describe('SessionService.expireWaits', () => {
  it('leaves a wait alone until it is an hour old', () => {
    const { store, service } = setup();
    expect(service.expireWaits(1000 + WAIT_MS - 1)).toBe(0);
    expect(store.getSession('a')).toMatchObject({ state: 'waiting', waitingSince: 1000 });
  });

  it('shows a wait that is an hour old as needing the owner', () => {
    const { store, service } = setup();
    expect(service.expireWaits(1000 + WAIT_MS)).toBe(1);
    expect(store.getSession('a')).toMatchObject({
      state: 'needs_you',
      attention: 'Waited an hour on CI on #120 without news',
      attentionKind: 'overdue',
      waitingSince: null,
    });
    expect(store.activityOf(['a']).map((entry) => entry.text)).toContain(
      'Waited an hour on CI on #120 without news',
    );
  });

  it('counts the hour from the last wait that the agent set', () => {
    const { store, service } = setup();
    store.updateSession('a', { state: 'waiting', attention: 'CI on #120', waitingSince: 5000 });
    expect(service.expireWaits(1000 + WAIT_MS)).toBe(0);
    expect(store.getSession('a')!.state).toBe('waiting');
  });

  it('keeps a wait open past the hour while keep says so', () => {
    const { store, service } = setup();
    expect(service.expireWaits(1000 + WAIT_MS, (id) => id === 'a')).toBe(0);
    expect(store.getSession('a')).toMatchObject({ state: 'waiting', waitingSince: 1000 });
  });

  it('ends a wait past the hour once keep no longer says so', () => {
    const { store, service } = setup();
    service.expireWaits(1000 + WAIT_MS, () => true);
    expect(service.expireWaits(1000 + WAIT_MS + 1, () => false)).toBe(1);
    expect(store.getSession('a')).toMatchObject({ state: 'needs_you', attentionKind: 'overdue' });
  });

  it.each(['starting', 'working', 'waiting', 'needs_you'] as const)(
    'keeps a wait open past the hour while a child session is %s',
    (state) => {
      const { store, service } = setup();
      store.insertSession(sessionRecord({ id: 'c', parentId: 'a', state }));
      expect(service.expireWaits(1000 + WAIT_MS)).toBe(0);
      expect(store.getSession('a')).toMatchObject({ state: 'waiting', waitingSince: 1000 });
    },
  );

  it.each(['idle', 'ended'] as const)(
    'ends a wait past the hour when the only child session is %s',
    (state) => {
      const { store, service } = setup();
      store.insertSession(sessionRecord({ id: 'c', parentId: 'a', state }));
      expect(service.expireWaits(1000 + WAIT_MS)).toBe(1);
      expect(store.getSession('a')).toMatchObject({ state: 'needs_you', attentionKind: 'overdue' });
    },
  );

  it('ends the wait of a session that the daemon reopens after a restart', () => {
    const { store, service } = setup();
    service.recoverAfterStart();
    expect(store.getSession('a')).toMatchObject({ state: 'idle', waitingSince: null });
  });
});
