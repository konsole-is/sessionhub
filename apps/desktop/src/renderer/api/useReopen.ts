import { useState } from 'react';
import { request } from './bridge.ts';
import { restartFor } from './server-restart.ts';
import { useAction } from './useAction.ts';

/**
 * Reopens a session. After a failure that a server restart can fix, `restartLabel` names the
 * button that agrees to it, and the next `reopen` restarts the server.
 */
export function useReopen(sessionId: string) {
  const action = useAction();
  const [restart, setRestart] = useState<ReturnType<typeof restartFor>>(null);
  const reopen = () =>
    void action.run(async () => {
      try {
        await request('sessions.reopen', {
          sessionId,
          ...(restart ? { restartServer: restart.restartServer } : {}),
        });
        setRestart(null);
      } catch (failure) {
        setRestart(restartFor(failure));
        throw failure;
      }
    });
  return { busy: action.busy, error: action.error, restartLabel: restart?.label, reopen };
}
