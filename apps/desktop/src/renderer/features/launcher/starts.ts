import { useCallback, useMemo, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { ServerRestart, Session } from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { request } from '../../api/bridge.ts';
import { codeOf, restartFor } from '../../api/server-restart.ts';

export interface StartRequest {
  cwd: string;
  name: string;
  agent?: string;
  inMainCheckout?: boolean;
  projectId?: string;
  /** The steps of `projectId` that the session takes. The daemon writes its first prompt. */
  stepIds?: string[];
  /** Starts on `stepIds` also when one of them waits for another step. */
  ignoreWaits?: boolean;
  /**
   * With `approveWithoutReview`, sessionhub can approve when the agent finds nothing. With
   * `autoreview`, the agent runs the review.
   */
  review?: { slug: string; number: number; approveWithoutReview?: true; autoreview?: true };
}

type Params = {
  inMainCheckout?: true;
  warnIfWorktreeInUse?: true;
  ignoreWaits?: true;
  restartServer?: ServerRestart;
};

export interface Retry {
  label: string;
  params: Params;
}

/** A pending or failed request, or a session that awaits the end of its animation. */
export interface Start {
  /** Not a session id, so it never matches a session. */
  key: string;
  animation: 'matrix' | 'usb';
  name: string;
  cwd: string;
  agent: string | undefined;
  /** The project that the session joins, if any. */
  projectId?: string | undefined;
  stepIds?: string[] | undefined;
  review?: StartRequest['review'];
  /** The session the daemon returned, which can be an existing review. */
  sessionId: string | null;
  error: string | null;
  retry: Retry | null;
}

export interface Starts {
  list: Start[];
  /** Returns the start key. Picking a pending review again reuses its key and request. */
  begin: (start: StartRequest) => string;
  /** Sends the request again with the params of the retry that the failure offered. */
  retry: (key: string) => void;
  /** Drops a start, such as a failed one, or one whose session the sessions list now holds. */
  remove: (key: string) => void;
}

export function sameReview(start: Start, review: Start['review'] | null, repo?: string) {
  // A clone can still use the old name after GitHub renames the repository.
  return (
    !!start.review &&
    !!review &&
    start.review.number === review.number &&
    (start.review.slug === review.slug || start.cwd === repo)
  );
}

const KEY_PREFIX = 'start:';

/** Whether `id` is the key of a start, and not the id of a session. */
export const isStartKey = (id: string) => id.startsWith(KEY_PREFIX);

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

function retryFor(failure: unknown, params: Params): Retry | null {
  const code = codeOf(failure);
  const ignoreWaits = params.ignoreWaits ? { ignoreWaits: true as const } : {};
  const restart = restartFor(failure);
  if (restart)
    return { label: restart.label, params: { ...params, restartServer: restart.restartServer } };
  // The owner agreed to interrupt the conversations of that moment, not of a later retry.
  if (code === 'gemini_server_failed' || code === 'launch_failed')
    return {
      label: 'Retry',
      params: params.restartServer ? { ...params, restartServer: 'idle' } : params,
    };
  if (code === 'worktree_failed')
    return {
      label: 'Start in the main checkout',
      params: { inMainCheckout: true, ...ignoreWaits },
    };
  if (code === 'worktree_in_use')
    return {
      label: 'Start anyway',
      params: { ...(params.inMainCheckout ? { inMainCheckout: true } : {}), ...ignoreWaits },
    };
  // An agent recorded the wait after the page showed the step as ready.
  if (code === 'step_waits')
    return { label: 'Start anyway', params: { ...params, ignoreWaits: true } };
  return null;
}

async function startReview(
  client: QueryClient,
  repo: string,
  { number, approveWithoutReview, autoreview }: NonNullable<StartRequest['review']>,
) {
  const session = await request('reviews.start', {
    repo,
    number,
    ...(approveWithoutReview ? { approveWithoutReview } : {}),
    ...(autoreview ? { autoreview } : {}),
  });
  // The change notice can arrive later. An existing review can also return without a notice.
  if (client.getQueryData(keys.sessions) === undefined)
    void client.invalidateQueries({ queryKey: keys.sessions });
  else
    client.setQueryData<Session[]>(keys.sessions, (list = []) =>
      list.some((item) => item.id === session.id) ? list : [...list, session],
    );
  return session;
}

/**
 * The sessions that start while the daemon prepares them, such as while it creates their
 * worktree. The app shows each one at once, before the request returns.
 */
export function useStarts(): Starts {
  const client = useQueryClient();
  const [list, setList] = useState<Start[]>([]);
  // A ref, so that the retry of a click reads the current start, and a second click does nothing.
  const current = useRef(new Map<string, Start>());
  const running = useRef(new Set<string>());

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
      const pending = start.review
        ? startReview(client, start.cwd, start.review)
        : request('sessions.create', {
            cwd: start.cwd,
            ...params,
            startId: key,
            ...(start.agent ? { agent: start.agent } : {}),
            ...(start.projectId ? { projectId: start.projectId } : {}),
            ...(start.stepIds ? { stepIds: start.stepIds } : {}),
          });
      void pending
        .then(
          (session) => {
            const now = current.current.get(key);
            if (now) write(key, { ...now, sessionId: session.id });
          },
          (failure: unknown) => {
            const now = current.current.get(key);
            if (now)
              write(key, {
                ...now,
                error: messageOf(failure),
                retry: start.review ? { label: 'Retry', params: {} } : retryFor(failure, params),
              });
          },
        )
        .finally(() => running.current.delete(key));
    },
    [client, write],
  );

  const begin = useCallback(
    ({
      cwd,
      name,
      agent,
      inMainCheckout,
      projectId,
      stepIds,
      ignoreWaits,
      review,
    }: StartRequest) => {
      if (review) {
        const existing = [...current.current.values()].find((start) =>
          sameReview(start, review, cwd),
        );
        if (existing) {
          if (existing.error === null) return existing.key;
          write(existing.key, null);
        }
      }
      const key = `${KEY_PREFIX}${crypto.randomUUID()}`;
      write(key, {
        key,
        animation: Math.random() < 0.01 ? 'usb' : 'matrix',
        name,
        cwd,
        agent,
        projectId,
        stepIds,
        review,
        sessionId: null,
        error: null,
        retry: null,
      });
      // Without inMainCheckout, the daemon starts a session in a main checkout in a new
      // session worktree when the repository's setting says so.
      send(key, {
        ...(inMainCheckout ? { inMainCheckout: true } : {}),
        ...(ignoreWaits ? { ignoreWaits: true } : {}),
        warnIfWorktreeInUse: true,
      });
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
