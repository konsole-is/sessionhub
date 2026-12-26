import { createContext, use, useLayoutEffect, useState } from 'react';
import { useQuery, useQueries, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  RpcError,
  type DiffFile,
  type LauncherEntry,
  type Project,
  type RequestedReviews,
  type ReviewCandidate,
  type Topic,
} from '@sessionhub/protocol';
import { bridge, request } from './bridge.ts';
import {
  changesFromOlderDaemon,
  configFromOlderDaemon,
  projectsFromOlderDaemon,
} from './older-daemon.ts';

export const keys = {
  sessions: ['sessions'] as const,
  overview: (sessionId: string) => ['overview', sessionId] as const,
  changes: (sessionId: string) => ['changes', sessionId] as const,
  terminals: (sessionId: string) => ['terminals', sessionId] as const,
  worktrees: (sessionId: string) => ['worktrees', sessionId] as const,
  git: (sessionId: string) => ['git', sessionId] as const,
  file: (
    sessionId: string,
    root: string,
    path: string,
    side: FileSide,
    source: string,
    pin: string | null,
  ) => ['file', sessionId, root, path, side, source, pin] as const,
  allFiles: ['file'] as const,
  patches: ['patch'] as const,
  restart: ['restart'] as const,
  install: ['install'] as const,
  installChange: ['installChange'] as const,
  config: ['config'] as const,
  launcher: (query: string) => ['launcher', query] as const,
  repositories: ['repositories'] as const,
  setupFolders: ['setup', 'folders'] as const,
  setupGithub: ['setup', 'github'] as const,
  speechModels: ['speechModels'] as const,
  review: (sessionId: string) => ['reviews', sessionId] as const,
  // Under `projects`, so that the notice of that topic marks the list and each project stale.
  projects: ['projects'] as const,
  project: (projectId: string) => ['projects', projectId] as const,
};

export const useSessions = () =>
  useQuery({ queryKey: keys.sessions, queryFn: () => request('sessions.list', {}) });

const noProjects: Project[] = [];

/** The query of the projects, oldest first. A daemon without projects gives an empty list. */
export const useProjectsQuery = () =>
  useQuery({
    queryKey: keys.projects,
    queryFn: () => projectsFromOlderDaemon(request('projects.list', {})),
  });

/** The projects, oldest first. Empty while they load, on an error, and from a daemon without projects. */
export const useProjects = (): Project[] => useProjectsQuery().data ?? noProjects;

/** The plan, sessions, repositories and pending changes of one project. */
export const useProject = (projectId: string) =>
  useQuery({
    queryKey: keys.project(projectId),
    queryFn: () => request('projects.get', { projectId }),
  });

export const useOverview = (sessionId: string) =>
  useQuery({
    queryKey: keys.overview(sessionId),
    queryFn: () => request('overview.get', { sessionId, pagedActivity: true }),
  });

const gitQuery = (sessionId: string) => ({
  queryKey: keys.git(sessionId),
  queryFn: () => request('git.get', { sessionId }),
});

export const useProjectGit = (sessionIds: string[]) =>
  useQueries({ queries: sessionIds.map(gitQuery) });

/** The pull requests and issues of a session and its child sessions. */
export const useGit = (sessionId: string) => useQuery(gitQuery(sessionId));

export const useWorktrees = (sessionId: string, active: boolean) =>
  useQuery({
    enabled: active,
    queryKey: keys.worktrees(sessionId),
    queryFn: () => request('worktrees.list', { sessionId }),
    // A process that starts or leaves a worktree, and a commit in it, send no event.
    refetchInterval: 30_000,
  });

/** Terminal links share the file list without starting the background checks. */
export const changesQuery = (sessionId: string) => ({
  queryKey: keys.changes(sessionId),
  // Terminal links can reuse a list for five seconds between lookups.
  gcTime: 5000,
  queryFn: async () => {
    const { features } = await bridge().daemonInfo();
    const params = features.includes('changes-summary')
      ? { sessionId, mode: 'summary' as const }
      : { sessionId };
    return changesFromOlderDaemon(await request('changes.get', params));
  },
});

/** Hidden tabs keep their data and refetch stale entries when they become active again. */
export const useChanges = (sessionId: string, active = true) => {
  const client = useQueryClient();
  const summary = useQuery({ ...changesQuery(sessionId), enabled: active });
  const pending = summary.data?.workspaces.some((workspace) => workspace.detailsPending);
  // A check that finishes after the next summary belongs to the old list.
  const generation = client.getQueryState(keys.changes(sessionId))?.dataUpdateCount;
  const details = useQuery({
    queryKey: ['changeDetails', sessionId, generation],
    queryFn: () => request('changes.get', { sessionId, mode: 'details' }),
    enabled: active && !!pending && !summary.isFetching,
    gcTime: 0,
  });
  return {
    data: details.data ?? summary.data,
    summary: summary.data,
    error: summary.error ?? details.error,
    isStale: summary.isStale,
    isFetching: summary.isFetching,
  };
};

export function isFileTooLarge(error: Error | null, path: string) {
  return (
    error instanceof RpcError &&
    (error.code === 'too_large' ||
      (error.code === 'invalid' && error.message === `${path} is too large to show`))
  );
}

function isOutdated(error: Error | null) {
  return error instanceof RpcError && error.code === 'outdated';
}

export function useChangePatch(
  sessionId: string,
  root: string,
  path: string,
  summary: DiffFile | undefined,
  active: boolean,
  source: Pick<ReturnType<typeof useFile>, 'data' | 'error' | 'isPlaceholderData' | 'isFetching'>,
  wholeFile: boolean,
) {
  const client = useQueryClient();
  const version = summary?.patchVersion;
  const { data, error, isFetching } = useQuery<DiffFile>({
    queryKey: [...keys.patches, sessionId, root, path, version],
    enabled: active && !!version,
    gcTime: 0,
    retry: (count, error) => count < 1 && !isOutdated(error),
    queryFn: () => request('changes.patch', { sessionId, root, path, version: version! }),
  });
  const outdated = isOutdated(error) || isOutdated(source.error);
  useLayoutEffect(() => {
    if (version && outdated)
      void client.invalidateQueries(
        { queryKey: keys.changes(sessionId) },
        { cancelRefetch: false },
      );
  }, [client, sessionId, version, outdated]);
  // The line composer lives in its row. Keep that row mounted during an edit.
  const symlink = !!summary?.symlink;
  const content = data && !source.isPlaceholderData ? (source.data ?? null) : null;
  const current = { sessionId, root, path, data, symlink, content };
  const [last, setLast] = useState(current);
  const sameFile = last.sessionId === sessionId && last.root === root && last.path === path;
  const previous = last.symlink && !wholeFile ? null : last.content;
  const missingSource =
    source.data === undefined &&
    previous !== null &&
    data?.status !== 'deleted' &&
    (wholeFile || (!symlink && !isFileTooLarge(source.error, path)));
  if (version && sameFile && last.data && (!data || source.isPlaceholderData || missingSource))
    return {
      data: last.data,
      content: previous,
      error,
      isFetching: isFetching || source.isFetching,
    };
  if (!sameFile || last.data !== data || last.content !== content || last.symlink !== symlink)
    setLast(current);
  return { data, content: symlink && !wholeFile ? null : content, error, isFetching };
}

export const useTerminals = (sessionId: string) =>
  useQuery({
    queryKey: keys.terminals(sessionId),
    queryFn: () => request('terminals.list', { sessionId }),
  });

/** The new side of a file, or its old side at the base, as for a file that the diff deletes. */
export type FileSide = 'head' | 'base';

/** Where the file view of the Changes parts reads the content of a file. */
export interface FileSource {
  /** Part of the query key, so that two sources never share the cache entry of a file. */
  name: string;
  /** False when `read` cannot give the base side. The file view then reads nothing for a deleted file. */
  readsBase: boolean;
  /** Null when the file does not exist on that side. */
  read: (
    sessionId: string,
    root: string,
    path: string,
    side: FileSide,
    version?: string,
  ) => Promise<string | null>;
  /**
   * The commit that a side reads, for a source whose commits move. It is part of the query key,
   * so a new commit reads the file again.
   */
  pin?: (side: FileSide) => string;
}

/** Reads the session's folder on disk, as the Changes tab does. */
export const filesSource: FileSource = {
  name: 'files',
  readsBase: false,
  read: (sessionId, root, path, _side, version) =>
    request('files.read', { sessionId, root, path, ...(version ? { version } : {}) }).then(
      (result) => result.content,
    ),
};

export const FileSourceContext = createContext<FileSource>(filesSource);

/**
 * The content of a file from the FileSourceContext. Null while it loads or when `path` is null.
 * `active` works as for useChanges.
 */
export const useFile = (
  sessionId: string,
  root: string,
  path: string | null,
  active = true,
  side: FileSide = 'head',
  version?: string,
) => {
  const source = use(FileSourceContext);
  return useQuery({
    queryKey: keys.file(
      sessionId,
      root,
      path ?? '',
      side,
      source.name,
      version ?? source.pin?.(side) ?? null,
    ),
    gcTime: 0,
    placeholderData: (previous, query) => {
      const key = query?.queryKey;
      return version &&
        key?.[1] === sessionId &&
        key[2] === root &&
        key[3] === path &&
        key[4] === side &&
        key[5] === source.name
        ? previous
        : undefined;
    },
    queryFn: () => source.read(sessionId, root, path!, side, version),
    enabled: path !== null && active,
  });
};

/** What the review view of a review session shows. `active` works as for useChanges. */
export const useReview = (sessionId: string, active = true) =>
  useQuery({
    queryKey: keys.review(sessionId),
    gcTime: 0,
    queryFn: async () => {
      const view = await request('reviews.get', { sessionId });
      // An older daemon leaves this out.
      return { ...view, suggestions: view.suggestions ?? null };
    },
    enabled: active,
  });

/** The file at `path` in the commit `commit` of a sent review. */
export const useCommitFile = (sessionId: string, path: string, commit: string) =>
  useQuery({
    queryKey: keys.file(sessionId, '', path, 'head', 'sentReview', commit),
    queryFn: () => request('reviews.readCommitFile', { sessionId, path, commit }),
    // A commit does not change, but one that a failed fetch missed can come later.
    staleTime: ({ state }) => (state.data && !state.data.gone ? Infinity : 0),
  });

/**
 * Reads the files of a review session at the pinned commits `head` and `base`. When the read
 * fails with the code `outdated`, `onOutdated` runs, so the view can read the review again.
 */
export const reviewFileSource = ({
  head,
  base,
  onOutdated,
}: {
  head: string;
  base: string;
  onOutdated: () => void;
}): FileSource => {
  const pin = (side: FileSide) => (side === 'head' ? head : base);
  return {
    name: 'reviews',
    readsBase: true,
    pin,
    read: async (sessionId, _root, path, side) => {
      try {
        const result = await request('reviews.readFile', { sessionId, path, side, at: pin(side) });
        return result.content;
      } catch (failure) {
        if (failure instanceof RpcError && failure.code === 'outdated') onOutdated();
        throw failure;
      }
    },
  };
};

export const useRestartStatus = () =>
  useQuery({
    queryKey: keys.restart,
    queryFn: () => request('restart.status', {}),
    // A command that an agent starts or ends sends no event.
    refetchInterval: 5000,
  });

export const useInstallStatus = () =>
  useQuery({
    queryKey: keys.install,
    queryFn: async () => {
      const [both, gemini] = await Promise.all([
        request('install.status', { agent: 'both' }),
        request('install.status', { agent: 'gemini' }),
      ]);
      // Older daemons return Claude folders for an unknown agent.
      return [...both, ...gemini.filter((status) => status.agent === 'gemini')];
    },
    // The CLI and the agents change these files too, so a page that opens reads them again.
    staleTime: 0,
  });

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

const supportsSetupChecks = async () =>
  (await bridge().daemonInfo()).features.includes('setup-checks');

/** The folders of the launcher and the suggested ones. Null from a daemon that cannot count. */
export const useSetupFolders = () =>
  useQuery({
    queryKey: keys.setupFolders,
    queryFn: async () => ((await supportsSetupChecks()) ? request('setup.folders', {}) : null),
    // The daemon sends no notice when a repository appears on disk.
    staleTime: 0,
  });

/** Whether the GitHub CLI works. Null from a daemon that cannot tell. */
export const useSetupGithub = () =>
  useQuery({
    queryKey: keys.setupGithub,
    queryFn: async () => ((await supportsSetupChecks()) ? request('setup.github', {}) : null),
    // The user signs in with a command outside the app.
    staleTime: 0,
  });

// Invalidation alone reuses a pending first read. A stale overview or first
// Activity page would keep jumps disabled until the next notice.
function cancelOpeningOverview(client: QueryClient, sessionId?: string | null) {
  void client.cancelQueries({
    queryKey: sessionId ? keys.overview(sessionId) : ['overview'],
    fetchStatus: 'fetching',
    predicate: ({ state }) => state.data === undefined,
  });
}

/** Marks the queries of a topic stale when the daemon says that its data changed. */
export function invalidateTopic(
  client: QueryClient,
  topic: Topic,
  sessionId?: string | null,
): void {
  if (topic === 'overview' || (topic === 'sessions' && !sessionId))
    cancelOpeningOverview(client, sessionId);
  if (topic === 'sessions') {
    void client.invalidateQueries({ queryKey: keys.sessions });
    void client.invalidateQueries({ queryKey: keys.restart });
    if (sessionId) return;
    void client.invalidateQueries({ queryKey: ['overview'] });
    void client.invalidateQueries({ queryKey: keys.config });
    void client.invalidateQueries({ queryKey: keys.repositories });
    void client.invalidateQueries({ queryKey: keys.install });
    return;
  }
  void client.invalidateQueries({ queryKey: sessionId ? [topic, sessionId] : [topic] });
  if (topic === 'changes') {
    // Successful reads pinned to a summary version reload with that file's next edit.
    void client.invalidateQueries({
      queryKey: keys.allFiles,
      predicate: ({ queryKey, state }) =>
        queryKey[5] !== filesSource.name || !queryKey[6] || state.status === 'error',
    });
    void client.invalidateQueries({
      queryKey: sessionId ? [...keys.patches, sessionId] : keys.patches,
      predicate: ({ state }) => state.status === 'error',
    });
    // The threads, the grouping and the reviewed marks of a review session send `changes`.
    void client.invalidateQueries({ queryKey: sessionId ? keys.review(sessionId) : ['reviews'] });
  }
  // A new pinned head changes the files that a review session reads.
  if (topic === 'reviews')
    void client.invalidateQueries({ queryKey: sessionId ? ['file', sessionId] : keys.allFiles });
}

/** Keeps every query current: the daemon pushes a notice when data changes. */
export function connectQueries(client: QueryClient): () => void {
  const offChanged = bridge().on('changed', ({ topic, sessionId }) =>
    invalidateTopic(client, topic, sessionId),
  );
  const offConnection = bridge().onConnection((state) => {
    if (state === 'connected') {
      cancelOpeningOverview(client);
      void client.invalidateQueries();
    }
  });
  return () => {
    offChanged();
    offConnection();
  };
}

/** Where the StartReview picker gets its pull requests from. */
export type ReviewSource =
  { kind: 'repository'; path: string } | { kind: 'requested' } | { kind: 'link'; url: string };

/** The repositories of the StartReview picker. A new clone sends no event, so each open reads again. */
export const useReviewRepositories = () =>
  useQuery({
    queryKey: ['reviewRepositories'],
    queryFn: () => request('reviews.repositories', {}),
    staleTime: 0,
  });

const complete = (pullRequests: ReviewCandidate[]): RequestedReviews => ({
  pullRequests,
  incomplete: null,
});

/**
 * The pull requests of `source`, or no read for null. A link gives one, or none when the code
 * host does not have it. A change on the code host sends no event, so each new use reads again.
 */
export const useReviewPullRequests = (source: ReviewSource | null, enabled: boolean) =>
  useQuery({
    queryKey: ['reviewPullRequests', source],
    queryFn: async () => {
      if (source!.kind === 'repository')
        return complete(await request('reviews.openPullRequests', { repo: source!.path }));
      if (source!.kind === 'requested') return request('reviews.requested', {});
      const found = await request('reviews.resolveLink', { url: source!.url });
      return complete(found ? [found] : []);
    },
    enabled: source !== null && enabled,
    staleTime: 0,
  });
