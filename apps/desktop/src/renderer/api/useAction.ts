import { useCallback, useMemo, useRef, useState } from 'react';

export interface Action {
  /** True from the start of a run until it settles. */
  busy: boolean;
  /** The message of the last run that failed, until the next run starts. */
  error: string | null;
  /** Resolves true when `perform` succeeds. Resolves false, and never rejects, when it fails or when a run is still busy. */
  run: (perform: () => Promise<unknown>) => Promise<boolean>;
}

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** A request that the owner starts with a click: one run at a time, and an error to show. */
export function useAction(): Action {
  // A ref, because two calls in one event, or from a listener outside React such as a shortcut,
  // come before React renders the busy state.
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
      setError(messageOf(failure));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);

  return useMemo(() => ({ busy, error, run }), [busy, error, run]);
}

export interface KeyedAction {
  /** The busy state and the error of the runs for one key. */
  get: (key: string) => Pick<Action, 'busy' | 'error'>;
  /** As Action.run, with one run at a time for each key. */
  run: (key: string, perform: () => Promise<unknown>) => Promise<boolean>;
}

const idle = { busy: false, error: null };

/** One action for each key, such as a session, so that a busy key does not block another. */
export function useKeyedAction(): KeyedAction {
  const running = useRef(new Set<string>());
  const [states, setStates] = useState<Record<string, Pick<Action, 'busy' | 'error'>>>({});

  const run = useCallback(async (key: string, perform: () => Promise<unknown>) => {
    if (running.current.has(key)) return false;
    running.current.add(key);
    const set = (state: Pick<Action, 'busy' | 'error'>) =>
      setStates((current) => ({ ...current, [key]: state }));
    set({ busy: true, error: null });
    try {
      await perform();
      set(idle);
      return true;
    } catch (failure) {
      set({ busy: false, error: messageOf(failure) });
      return false;
    } finally {
      running.current.delete(key);
    }
  }, []);
  const get = useCallback((key: string) => states[key] ?? idle, [states]);

  return useMemo(() => ({ get, run }), [get, run]);
}
