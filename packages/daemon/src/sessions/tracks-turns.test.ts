import { describe, expect, it } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { TerminalHost } from '../pty/terminal-host.ts';
import { SessionService } from './session-service.ts';

function setup() {
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 'claude', agent: 'claude' }));
  store.insertSession(sessionRecord({ id: 'codex', agent: 'codex' }));
  store.insertSession(sessionRecord({ id: 'unknown', agent: 'no-such-agent' }));
  const service = new SessionService({
    store,
    host: new TerminalHost(),
    notifier: quietNotifier(),
    config: () => defaultConfig(),
  });
  return service;
}

describe('SessionService.tracksTurns', () => {
  it('is true for a session of an agent that reports its turns', () => {
    expect(setup().tracksTurns('claude')).toBe(true);
  });

  it('is false for an agent that does not report its turns, an unknown agent and an unknown session', () => {
    const service = setup();
    expect(service.tracksTurns('codex')).toBe(false);
    expect(service.tracksTurns('unknown')).toBe(false);
    expect(service.tracksTurns('missing')).toBe(false);
  });
});
