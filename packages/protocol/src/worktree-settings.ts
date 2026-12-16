import type { Config } from './config.ts';

/** The worktree settings that apply to one repository. */
export interface RepositoryWorktreeSettings {
  startSessionsInWorktree: boolean;
  /** The folder template of a new session worktree, such as `{repoParent}/{repo}-{id}`. */
  path: string;
  /** The patterns of ignored files that sessionhub copies into a new session worktree. */
  copyFiles: string[];
  /** True when the configuration has an entry for the repository. */
  overridden: boolean;
}

/**
 * The settings for the repository whose main checkout is the folder `mainCheckout`. The
 * keys of `config.worktrees.repositories` are real paths, so the caller must pass a real
 * path. The `copyFiles` of the repository add to the global list.
 */
export function resolveWorktreeSettings(
  config: Config,
  mainCheckout: string,
): RepositoryWorktreeSettings {
  const { startSessionsInWorktree, path, copyFiles, repositories } = config.worktrees;
  const entry = Object.hasOwn(repositories, mainCheckout) ? repositories[mainCheckout] : undefined;
  return {
    startSessionsInWorktree: entry?.startSessionsInWorktree ?? startSessionsInWorktree,
    path,
    copyFiles: [...new Set([...copyFiles, ...(entry?.copyFiles ?? [])])],
    overridden: entry !== undefined,
  };
}
