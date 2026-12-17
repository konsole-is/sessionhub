import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { LauncherEntry, Topic } from '@sessionhub/protocol';
import { bridge, request } from './bridge.ts';
import { changesFromOlderDaemon, configFromOlderDaemon } from './older-daemon.ts';

export const keys = {
  sessions: ['sessions'] as const,
  overview: (sessionId: string) => ['overview', sessionId] as const,
  changes: (sessionId: string) => ['changes', sessionId] as const,
  terminals: (sessionId: string) => ['terminals', sessionId] as const,
  worktrees: (sessionId: string) => ['worktrees', sessionId] as const,
  git: (sessionId: string) => ['git', sessionId] as const,
  file: (sessionId: string, root: string, path: string) => ['file', sessionId, root, path] as const,
  allFiles: ['file'] as const,
  restart: ['restart'] as const,
  install: ['install'] as const,
  config: ['config'] as const,
  launcher: (query: string) => ['launcher', query] as const,
  repositories: ['repositories'] as const,
  speechModels: ['speechModels'] as const,
};

export const useSessions = () =>
  useQuery({ queryKey: keys.sessions, queryFn: () => request('sessions.list', {}) });

export const useOverview = (sessionId: string) =>
  useQuery({
    queryKey: keys.overview(sessionId),
    queryFn: () => request('overview.get', { sessionId }),
  });

/** The pull requests and issues of a session and its child sessions. */
export const useGit = (sessionId: string) =>
  useQuery({ queryKey: keys.git(sessionId), queryFn: () => request('git.get', { sessionId }) });

export const useWorktrees = (sessionId: string) =>
  useQuery({
    queryKey: keys.worktrees(sessionId),
    queryFn: () => request('worktrees.list', { sessionId }),
    // A process that starts or leaves a worktree, and a commit in it, send no event.
    refetchInterval: 30_000,
  });

/**
 * With `active` false, the query keeps its data and does not refetch. When `active` turns true,
 * a query that went stale in the meantime refetches.
 */
/** The query of a session's Changes view, for a read outside a component. */
export const changesQuery = (sessionId: string) => ({
  queryKey: keys.changes(sessionId),
  queryFn: () => request('changes.get', { sessionId }).then(changesFromOlderDaemon),
});

export const useChanges = (sessionId: string, active = true) =>
  useQuery({ ...changesQuery(sessionId), enabled: active });

export const useTerminals = (sessionId: string) =>
  useQuery({
    queryKey: keys.terminals(sessionId),
    queryFn: () => request('terminals.list', { sessionId }),
  });

/** The current content of a file. Null while it loads or when `path` is null. `active` works as for useChanges. */
export const useFile = (sessionId: string, root: string, path: string | null, active = true) =>
  useQuery({
    queryKey: keys.file(sessionId, root, path ?? ''),
    queryFn: () =>
      request('files.read', { sessionId, root, path: path! }).then((result) => result.content),
    enabled: path !== null && active,
  });

export const useRestartStatus = () =>
  useQuery({
    queryKey: keys.restart,
    queryFn: () => request('restart.status', {}),
    // A command that an agent starts or ends sends no event.
    refetchInterval: 5000,
  });

export const useInstallStatus = () =>
  useQuery({ queryKey: keys.install, queryFn: () => request('install.status', {}) });

/** The query of the configuration, for useConfig and for a read outside a component. */
export const configQuery = {
  queryKey: keys.config,
  queryFn: async () => configFromOlderDaemon(await request('config.get', {})),
};

export const useConfig = () => useQuery(configQuery);

export const useLauncher = (query: string) =>
  useQuery({
    queryKey: keys.launcher(query),
    queryFn: () => request('launcher.search', { query }),
    // The daemon sends no notice when a repository appears on disk, so each open searches again.
    staleTime: 0,
    placeholderData: (previous: LauncherEntry[] | undefined) => previous,
  });

export const useRepositories = () =>
  useQuery({
    queryKey: keys.repositories,
    queryFn: () => request('repositories.list', {}),
    // The daemon sends no notice when a repository appears on disk.
    staleTime: 0,
  });

/** Marks the queries of a topic stale when the daemon says that its data changed. */
export function invalidateTopic(
  client: QueryClient,
  topic: Topic,
  sessionId?: string | null,
): void {
  if (topic === 'sessions') {
    void client.invalidateQueries({ queryKey: keys.sessions });
    void client.invalidateQueries({ queryKey: keys.restart });
    void client.invalidateQueries({ queryKey: ['overview'] });
    void client.invalidateQueries({ queryKey: keys.config });
    void client.invalidateQueries({ queryKey: keys.repositories });
    void client.invalidateQueries({ queryKey: keys.install });
    return;
  }
  void client.invalidateQueries({ queryKey: sessionId ? [topic, sessionId] : [topic] });
  if (topic === 'changes') void client.invalidateQueries({ queryKey: keys.allFiles });
}

/** Keeps every query current: the daemon pushes a notice when data changes. */
export function connectQueries(client: QueryClient): () => void {
  const offChanged = bridge().on('changed', ({ topic, sessionId }) =>
    invalidateTopic(client, topic, sessionId),
  );
  const offConnection = bridge().onConnection((state) => {
    if (state === 'connected') void client.invalidateQueries();
  });
  return () => {
    offChanged();
    offConnection();
  };
}

/** The pull requests that the owner can review, for the StartReview picker. */
export const useReviewCandidates = () =>
  useQuery({
    queryKey: ['reviewCandidates'],
    queryFn: () => request('reviews.candidates', {}),
    // A new pull request on GitHub sends no event, so each open of the picker reads again.
    staleTime: 0,
  });
