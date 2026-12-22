import { basename } from 'node:path';
import type { Session } from '@sessionhub/protocol';
import { repositoryForGrouping } from '../git/git.ts';

type Repository = NonNullable<Session['repository']>;
type Lookup = typeof repositoryForGrouping;
type Paths = Awaited<ReturnType<Lookup>>;

/**
 * The repositories of session folders, looked up once per folder. `get` and `paths`
 * answer from what is known, start a lookup for a new folder, and call `onFound` with the
 * folder when one ends.
 */
export class RepositoryNames {
  private readonly known = new Map<string, Paths>();
  private readonly pending = new Set<string>();
  private readonly onFound: (cwd: string) => void;
  private readonly lookup: Lookup;

  constructor(onFound: (cwd: string) => void, lookup: Lookup = repositoryForGrouping) {
    this.onFound = onFound;
    this.lookup = lookup;
  }

  /** The repository of `cwd`, null outside one, or undefined while it is not known yet. */
  get(cwd: string): Repository | null | undefined {
    const found = this.paths(cwd);
    return (
      found && {
        name: basename(found.main),
        path: found.main,
        worktree: found.worktree && basename(found.worktree),
      }
    );
  }

  /** Checkout paths for the project, null outside a repository, or undefined while git looks it up. */
  paths(cwd: string): Paths | undefined {
    if (this.known.has(cwd)) return this.known.get(cwd);
    this.look(cwd);
    return undefined;
  }

  /** Lets the next lookup try again when git found no repository. */
  forgetMiss(cwd: string): void {
    if (this.known.get(cwd) !== null) return;
    this.known.delete(cwd);
  }

  private look(cwd: string): void {
    if (!this.pending.has(cwd)) {
      this.pending.add(cwd);
      void this.lookup(cwd)
        .catch(() => null)
        .then((found) => {
          this.pending.delete(cwd);
          this.known.set(cwd, found);
          this.onFound(cwd);
        });
    }
  }
}
