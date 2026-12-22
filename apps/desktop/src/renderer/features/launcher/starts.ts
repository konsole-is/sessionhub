import { useCallback, useMemo, useRef, useState } from 'react';
import { request } from '../../api/bridge.ts';

/** What the launcher asks for: the folder, its name, the agent, where in the repository, and the project. */
export interface StartRequest {
  cwd: string;
  name: string;
  agent?: string;
  inMainCheckout?: boolean;
  projectId?: string;
}

type Params = { inMainCheckout?: true; warnIfWorktreeInUse?: true };

/** How a start goes on after a refusal: in the main checkout, or with no question. */
export interface Retry {
  label: string;
  params: Params;
}

/** A session that the owner started and that the daemon did not store yet. */
export interface Start {
  /** Not a session id, so it never matches a session. */
  key: string;
  animation: 'matrix' | 'usb';
  name: string;
  cwd: string;
  agent: string | undefined;
  /** The project that the session joins, if any. */
  projectId?: string | undefined;
  /** The id of the session once the daemon stored it and launched its agent. */
  sessionId: string | null;
  error: string | null;
  retry: Retry | null;
}

export interface Starts {
  list: Start[];
  /** Sends the request and returns the key of the new start. */
  begin: (start: StartRequest) => string;
  /** Sends the request again with the params of the retry that the failure offered. */
  retry: (key: string) => void;
  /** Drops a start, such as a failed one, or one whose session the sessions list now holds. */
  remove: (key: string) => void;
}

const KEY_PREFIX = 'start:';

/** Whether `id` is the key of a start, and not the id of a session. */
export const isStartKey = (id: string) => id.startsWith(KEY_PREFIX);

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const codeOf = (failure: unknown) =>
  failure instanceof Error && 'code' in failure ? failure.code : undefined;

function retryFor(failure: unknown, params: Params): Retry | null {
  const code = codeOf(failure);
  if (code === 'worktree_failed')
    return { label: 'Start in the main checkout', params: { inMainCheckout: true } };
  if (code === 'worktree_in_use')
    return {
      label: 'Start anyway',
      params: params.inMainCheckout ? { inMainCheckout: true } : {},
    };
  return null;
}

/**
 * The sessions that start while the daemon prepares them, such as while it creates their
 * worktree. The app shows each one at once, before the request returns.
 */
export function useStarts(): Starts {
  const [list, setList] = useState<Start[]>([]);
  // A ref, so that the retry of a click reads the current start, and a second click does nothing.
  const current = useRef(new Map<string, Start>());
  const running = useRef(new Set<string>());
  const count = useRef(0);

  const write = useCallback((key: string, start: Start | null) => {
    if (start) current.current.set(key, start);
    else current.current.delete(key);
    setList([...current.current.values()]);
  }, []);

  const send = useCallback(
    (key: string, params: Params) => {
      const start = current.current.get(key);
      if (!start || running.current.has(key)) return;
      running.current.add(key);
      write(key, { ...start, error: null, retry: null });
      void request('sessions.create', {
        cwd: start.cwd,
        ...params,
        ...(start.agent ? { agent: start.agent } : {}),
        ...(start.projectId ? { projectId: start.projectId } : {}),
      })
        .then(
          (session) => {
            const now = current.current.get(key);
            if (now) write(key, { ...now, sessionId: session.id });
          },
          (failure: unknown) => {
            const now = current.current.get(key);
            if (now)
              write(key, { ...now, error: messageOf(failure), retry: retryFor(failure, params) });
          },
        )
        .finally(() => running.current.delete(key));
    },
    [write],
  );

  const begin = useCallback(
    ({ cwd, name, agent, inMainCheckout, projectId }: StartRequest) => {
      count.current += 1;
      const key = `${KEY_PREFIX}${count.current}`;
      write(key, {
        key,
        animation: Math.random() < 0.01 ? 'usb' : 'matrix',
        name,
        cwd,
        agent,
        projectId,
        sessionId: null,
        error: null,
        retry: null,
      });
      // Without inMainCheckout, the daemon starts a session in a main checkout in a new
      // session worktree when the repository's setting says so.
      send(key, { ...(inMainCheckout ? { inMainCheckout: true } : {}), warnIfWorktreeInUse: true });
      return key;
    },
    [send, write],
  );

  const retry = useCallback(
    (key: string) => {
      const params = current.current.get(key)?.retry?.params;
      if (params) send(key, params);
    },
    [send],
  );

  const remove = useCallback((key: string) => write(key, null), [write]);

  return useMemo(() => ({ list, begin, retry, remove }), [list, begin, retry, remove]);
}
