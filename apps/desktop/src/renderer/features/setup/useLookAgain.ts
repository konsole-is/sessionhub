import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import { bridge } from '../../api/bridge.ts';

const RECONNECT_MS = 15_000;

/** Resolves when the app connects to the daemon again, or after RECONNECT_MS. */
function reconnected(): Promise<void> {
  return new Promise((resolve) => {
    let left = false;
    const done = () => {
      clearTimeout(timer);
      off();
      resolve();
    };
    const timer = setTimeout(done, RECONNECT_MS);
    const off = bridge().onConnection((state) => {
      if (state !== 'connected') left = true;
      else if (left) done();
    });
  });
}

/**
 * Lets the daemon find a program that the user just installed, then reads `queryKey` again.
 * `refused` says that a session or a terminal runs, so the daemon did not restart. `looked` says
 * that the last look ended.
 */
export function useLookAgain(queryKey: QueryKey) {
  const client = useQueryClient();
  const [state, setState] = useState<'idle' | 'looking' | 'refused' | 'looked'>('idle');
  const [error, setError] = useState<string | null>(null);
  const look = async () => {
    setState('looking');
    setError(null);
    try {
      const back = reconnected();
      if (!(await bridge().lookAgain())) return setState('refused');
      await back;
      await client.refetchQueries({ queryKey });
      setState('looked');
    } catch (failure) {
      setError((failure as Error).message);
      setState('idle');
    }
  };
  return { state, error, look: () => void look() };
}
