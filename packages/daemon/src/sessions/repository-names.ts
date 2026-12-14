import { basename } from 'node:path';
import type { Session } from '@sessionhub/protocol';
import { repository } from '../git/git.ts';

type Repository = NonNullable<Session['repository']>;
type Lookup = typeof repository;

/**
 * The repositories of session folders, looked up once per folder. `get` answers from
 * what is known, starts a lookup for a new folder, and calls `onFound` when one ends.
 */
export class RepositoryNames {
  private readonly known = new Map<string, Repository | null>();
  private readonly pending = new Set<string>();
  private readonly onFound: () => void;
  private readonly lookup: Lookup;

  constructor(onFound: () => void, lookup: Lookup = repository) {
    this.onFound = onFound;
    this.lookup = lookup;
  }

  /** The repository of `cwd`, null outside one, or undefined while it is not known yet. */
  get(cwd: string): Repository | null | undefined {
    if (this.known.has(cwd)) return this.known.get(cwd);
    if (!this.pending.has(cwd)) {
      this.pending.add(cwd);
      void this.lookup(cwd)
        .catch(() => null)
        .then((found) => {
          this.pending.delete(cwd);
          this.known.set(
            cwd,
            found && {
              name: basename(found.main),
              worktree: found.worktree && basename(found.worktree),
            },
          );
          this.onFound();
        });
    }
    return undefined;
  }
}
