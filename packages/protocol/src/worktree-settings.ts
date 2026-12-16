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
    copyFiles: [...copyFiles, ...(entry?.copyFiles ?? [])],
    overridden: entry !== undefined,
  };
}

/**
 * The folder of a new session worktree: `template` with each `{repoParent}` replaced by the
 * folder that holds `mainCheckout`, each `{repo}` by the folder name of `mainCheckout`, and
 * each `{id}` by `id`. It does not expand `~` and changes nothing else in the template.
 */
export function sessionWorktreePath(template: string, mainCheckout: string, id: string): string {
  const trimmed = mainCheckout.replace(/\/+$/, '');
  const slash = trimmed.lastIndexOf('/');
  const values: Record<string, string> = {
    repoParent: trimmed.slice(0, slash),
    repo: trimmed.slice(slash + 1),
    id,
  };
  // One pass, so a placeholder inside a filled-in value stays as it is.
  return template.replace(/\{(repoParent|repo|id)\}/g, (_match, name: string) => values[name]!);
}
