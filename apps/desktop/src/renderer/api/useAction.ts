import { useCallback, useMemo, useRef, useState } from 'react';

export interface Action {
  /** True from the start of a run until it settles. */
  busy: boolean;
  /** The message of the last run that failed, until the next run starts or `dismiss` clears it. */
  error: string | null;
  /** Resolves true when `perform` succeeds. Resolves false, and never rejects, when it fails or when a run is still busy. */
  run: (perform: () => Promise<unknown>) => Promise<boolean>;
  dismiss: () => void;
}

/** A request that the owner starts with a click: one run at a time, and an error to show. */
export function useAction(): Action {
  // A ref, because a second click can come before React renders the busy state.
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (perform: () => Promise<unknown>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await perform();
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  const dismiss = useCallback(() => setError(null), []);

  return useMemo(() => ({ busy, error, run, dismiss }), [busy, error, run, dismiss]);
}
