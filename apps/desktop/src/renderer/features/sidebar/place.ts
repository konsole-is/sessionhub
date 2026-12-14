import type { Session } from '@sessionhub/protocol';
import { basename } from '../../components/format.ts';

/**
 * Where a session works, for its line in the sidebar: the repository name, then the
 * worktree name when it is not already the title. The folder name outside a
 * repository, and until the daemon names the repository.
 */
export function sessionPlace(session: Session): string {
  const repository = session.repository;
  if (!repository) return basename(session.cwd);
  const { name, worktree } = repository;
  return worktree && worktree !== session.title && worktree !== name
    ? `${name} · ${worktree}`
    : name;
}
