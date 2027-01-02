import { createContext, use, useCallback, useLayoutEffect, useMemo, useState } from 'react';
import {
  useQuery,
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  RpcError,
  type DiffFile,
  type Feature,
  type LauncherEntry,
  type ParamsOf,
  type Project,
  type RequestedReviews,
  type ReviewCandidate,
  type Topic,
  type Workspace,
} from '@sessionhub/protocol';
import { isDone } from '../features/changes/review-order.ts';
import { bridge, request } from './bridge.ts';
import { FolderReads } from './folder-reads.ts';
import {
  changesFromOlderDaemon,
  configFromOlderDaemon,
  projectsFromOlderDaemon,
} from './older-daemon.ts';

export const keys = {
  sessions: ['sessions'] as const,
  overview: (sessionId: string) => ['overview', sessionId] as const,
  changes: (sessionId: string) => ['changes', sessionId] as const,
  /** Starts as `changes`, so a change of the session reaches its folders too. */
  changesFolder: (sessionId: string, root: string) => ['changes', sessionId, root] as const,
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

/** Terminal links can reuse a list for five seconds between lookups. */
const CHANGES_GC_MS = 5000;

/** The folders of a session. From a daemon that cannot read one folder at a time, also their files. */
const changesQuery = (sessionId: string) => ({
  queryKey: keys.changes(sessionId),
  gcTime: CHANGES_GC_MS,
  queryFn: async () => {
    const { features } = await bridge().daemonInfo();
    const params: ParamsOf<'changes.get'> = { sessionId };
    if (features.includes('changes-folders')) params.mode = 'folders';
    else if (features.includes('changes-summary')) params.mode = 'summary';
    return changesFromOlderDaemon(await request('changes.get', params));
  },
});

const readFolder = async (sessionId: string, root: string, mode: 'summary' | 'details') => {
  const { workspaces } = await request('changes.get', { sessionId, mode, roots: [root] });
  const workspace = workspaces.find((candidate) => candidate.root === root);
  if (!workspace) throw new RpcError(`${root} is not a folder of this session`, 'invalid');
  return workspace;
};

const folderQuery = (sessionId: string, root: string) => ({
  queryKey: keys.changesFolder(sessionId, root),
  gcTime: CHANGES_GC_MS,
  queryFn: () => readFolder(sessionId, root, 'summary'),
});

/** The folders at `roots` that load, with their files as of at most `staleTime` ms ago. */
export async function fetchFolders(
  client: QueryClient,
  sessionId: string,
  roots: string[],
  staleTime: number,
): Promise<Workspace[]> {
  const { features } = await bridge().daemonInfo();
  if (features.includes('changes-folders')) {
    const folders = await Promise.allSettled(
      roots.map((root) => client.fetchQuery({ ...folderQuery(sessionId, root), staleTime })),
    );
    return folders.flatMap((folder) => (folder.status === 'fulfilled' ? [folder.value] : []));
  }
  const { workspaces } = await client.fetchQuery({ ...changesQuery(sessionId), staleTime });
  return workspaces.filter((workspace) => roots.includes(workspace.root));
}

const folderReads = new WeakMap<QueryClient, FolderReads>();

function readsOf(client: QueryClient): FolderReads {
  let reads = folderReads.get(client);
  if (!reads) folderReads.set(client, (reads = new FolderReads()));
  return reads;
}

interface FolderResults {
  data: Array<Workspace | undefined>;
  updatedAt: number[];
  error: Array<Error | null>;
  settled: boolean[];
}

const folderResults = (results: Array<UseQueryResult<Workspace>>): FolderResults => ({
  data: results.map(({ data }) => data),
  updatedAt: results.map(({ dataUpdatedAt }) => dataUpdatedAt),
  error: results.map(({ error }) => error),
  settled: results.map(
    ({ data, isStale, isFetching, error }) =>
      !isFetching && (!!error || (data !== undefined && !isStale)),
  ),
});

const noFolders: Workspace[] = [];
const noRoots: ReadonlySet<string> = new Set();

/**
 * The changes of a session. The list of folders comes first, and each folder of it loads on its
 * own: it has `filesPending` until its files arrive. The folders at `urgent` load first. The
 * folders that `waits` picks load only when `urgent` names them. Hidden tabs keep their data and
 * refetch stale entries when they become active again.
 */
export function useChanges(
  sessionId: string,
  active = true,
  urgent: string[] = [],
  waits: (workspaces: Workspace[]) => Workspace[] = () => noFolders,
) {
  const client = useQueryClient();
  const reads = readsOf(client);
  const list = useQuery({ ...changesQuery(sessionId), enabled: active });
  const pending = list.data?.workspaces.filter((workspace) => workspace.filesPending) ?? noFolders;
  const waiting = new Set(waits(list.data?.workspaces ?? noFolders).map(({ root }) => root));
  // Before the queries below start their reads.
  useLayoutEffect(() => reads.prefer(urgent));
  const summaries = useQueries({
    queries: pending.map(({ root }) => {
      const query = folderQuery(sessionId, root);
      return {
        ...query,
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          reads.run({ root, details: false, signal }, query.queryFn),
        enabled:
          active &&
          (!waiting.has(root) ||
            urgent.includes(root) ||
            client.getQueryData(query.queryKey) !== undefined),
      };
    }),
    combine: folderResults,
  });
  const details = useQueries({
    queries: pending.map(({ root }, index) => ({
      // A check that finishes after the next summary belongs to the old list.
      queryKey: [
        'changeDetails',
        sessionId,
        root,
        client.getQueryState(keys.changesFolder(sessionId, root))?.dataUpdateCount,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        reads.run({ root, details: true, signal }, () => readFolder(sessionId, root, 'details')),
      enabled: active && !!summaries.data[index]?.detailsPending && summaries.settled[index]!,
      gcTime: 0,
    })),
    combine: folderResults,
  });
  // A daemon that sends every folder at once also checks them at once.
  const wholeDetails = useQuery({
    queryKey: [
      'changeDetails',
      sessionId,
      client.getQueryState(keys.changes(sessionId))?.dataUpdateCount,
    ],
    queryFn: () => request('changes.get', { sessionId, mode: 'details' }),
    enabled:
      active &&
      pending.length === 0 &&
      !!list.data?.workspaces.some((workspace) => workspace.detailsPending) &&
      !list.isFetching,
    gcTime: 0,
  });

  const whole = wholeDetails.data ?? list.data;
  // The folders at the end of the list, from the last time that all details were there. The order
  // changes only then, so that no section moves while the owner aims at it.
  const [last, setLast] = useState(noRoots);
  const { workspaces, done } = useMemo(() => {
    if (!whole || pending.length === 0) return { workspaces: whole?.workspaces, done: null };
    const files = new Map(
      pending.map(({ root }, index) => [root, details.data[index] ?? summaries.data[index]]),
    );
    const workspaces = whole.workspaces.map((workspace) => {
      const loaded = files.get(workspace.root);
      if (!loaded) return workspace;
      // The list has the newest state of the pull request, and only the list compares the folders.
      const { pullRequest = null, containedIn } = workspace;
      return { ...loaded, pullRequest, ...(containedIn ? { containedIn } : {}) };
    });
    const complete = pending.every(({ root }, index) => {
      if (waiting.has(root)) return true;
      // While a folder reloads, its old files are still here.
      if (!summaries.settled[index]) return false;
      if (summaries.error[index] || details.error[index]) return true;
      const loaded = files.get(root);
      return !!loaded && !loaded.detailsPending;
    });
    const done = complete ? new Set(workspaces.filter(isDone).map(({ root }) => root)) : null;
    return { workspaces, done };
    // `pending` and `waiting` come from `whole`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [whole, summaries, details]);
  if (done && done !== last) setLast(done);
  const data = useMemo(() => {
    if (!whole || !workspaces) return whole;
    const place = ({ root }: Workspace) => Number(last.has(root));
    return { ...whole, workspaces: [...workspaces].sort((a, b) => place(a) - place(b)) };
  }, [whole, workspaces, last]);

  const index = (root: string) => pending.findIndex((workspace) => workspace.root === root);
  const settled = (!list.isStale || !!list.error) && !list.isFetching;
  return {
    data,
    error: list.error ?? wholeDetails.error,
    /** The error of a folder that loads on its own. */
    folderError: (root: string): Error | null =>
      summaries.error[index(root)] ?? details.error[index(root)] ?? null,
    /** Whether the folder at `root`, or without one the list, is as new as the daemon can tell. */
    isSettled: (root?: string): boolean =>
      settled && (root === undefined || (summaries.settled[index(root)] ?? true)),
    /**
     * Whether the folder at `root` on screen is the newest one that arrived. A read can finish a
     * frame before React renders it.
     */
    isShown: useCallback(
      (root: string | undefined): boolean => {
        const shows = (queryKey: readonly unknown[], shownAt: number | undefined) => {
          const state = client.getQueryState(queryKey);
          return !state || (state.fetchStatus !== 'fetching' && state.dataUpdatedAt === shownAt);
        };
        if (!shows(keys.changes(sessionId), list.dataUpdatedAt)) return false;
        const at = (
          list.data?.workspaces.filter((workspace) => workspace.filesPending) ?? []
        ).findIndex((workspace) => workspace.root === root);
        return at < 0 || shows(keys.changesFolder(sessionId, root!), summaries.updatedAt[at]);
      },
      [client, sessionId, list.data, list.dataUpdatedAt, summaries.updatedAt],
    ),
  };
}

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

/** Whether the daemon names `feature`. Undefined while no daemon answered. */
export const useFeature = (feature: Feature): boolean | undefined =>
  useQuery({
    queryKey: ['daemon-feature', feature],
    queryFn: async () => {
      const { daemon, features } = await bridge().daemonInfo();
      return daemon === null ? null : features.includes(feature);
    },
    // The next daemon can be of another version.
    staleTime: 0,
    gcTime: 0,
  }).data ?? undefined;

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
// Activity page would keep jumps disabled until the next notice, and a stale
// project would not hold the decision that a clicked alert opens.
function cancelFirstReads(client: QueryClient, queryKey: readonly unknown[]) {
  void client.cancelQueries({
    queryKey,
    fetchStatus: 'fetching',
    predicate: ({ state }) => state.data === undefined,
  });
}

/** Marks the queries of a topic stale when the daemon says that its data changed. */
export function invalidateTopic(
  client: QueryClient,
  topic: Topic,
  sessionId?: string | null,
  root?: string,
): void {
  // Only the reviewed marks on the files of that folder changed.
  if (topic === 'changes' && sessionId && root !== undefined) {
    void client.invalidateQueries({ queryKey: keys.changesFolder(sessionId, root) });
    void client.invalidateQueries({ queryKey: keys.review(sessionId) });
    return;
  }
  if (topic === 'overview' || (topic === 'sessions' && !sessionId))
    cancelFirstReads(client, sessionId ? keys.overview(sessionId) : ['overview']);
  if (topic === 'projects') cancelFirstReads(client, keys.projects);
  if (topic === 'reviews')
    cancelFirstReads(client, sessionId ? keys.review(sessionId) : ['reviews']);
  if (topic === 'sessions') {
    cancelFirstReads(client, keys.sessions);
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
  const offChanged = bridge().on('changed', ({ topic, sessionId, root }) =>
    invalidateTopic(client, topic, sessionId, root),
  );
  const offConnection = bridge().onConnection((state) => {
    if (state === 'connected') {
      cancelFirstReads(client, ['overview']);
      cancelFirstReads(client, keys.projects);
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
