import { basename } from 'node:path';
import type { Session } from '@sessionhub/protocol';
import { repository } from '../git/git.ts';

type Repository = NonNullable<Session['repository']>;
type Lookup = typeof repository;

/**
 * The repositories of session folders, looked up once per folder. `get` and `mainCheckout`
 * answer from what is known, start a lookup for a new folder, and call `onFound` with the
 * folder when one ends.
 */
export class RepositoryNames {
  private readonly known = new Map<string, Repository | null>();
  /** The path of the main checkout of each looked-up folder, null outside a repository. */
  private readonly mains = new Map<string, string | null>();
  private readonly pending = new Set<string>();
  private readonly onFound: (cwd: string) => void;
  private readonly lookup: Lookup;

  constructor(onFound: (cwd: string) => void, lookup: Lookup = repository) {
    this.onFound = onFound;
    this.lookup = lookup;
  }

  /** The repository of `cwd`, null outside one, or undefined while it is not known yet. */
  get(cwd: string): Repository | null | undefined {
    if (this.known.has(cwd)) return this.known.get(cwd);
    this.look(cwd);
    return undefined;
  }

  /** The path of the main checkout of `cwd`, null outside a repository, or undefined while it is not known yet. */
  mainCheckout(cwd: string): string | null | undefined {
    if (this.mains.has(cwd)) return this.mains.get(cwd);
    this.look(cwd);
    return undefined;
  }

  /** Lets the next `get` or `mainCheckout` look `cwd` up again when git found no repository there. */
  forgetMiss(cwd: string): void {
    if (this.known.get(cwd) !== null) return;
    this.known.delete(cwd);
    this.mains.delete(cwd);
  }

  private look(cwd: string): void {
    if (!this.pending.has(cwd)) {
      this.pending.add(cwd);
      void this.lookup(cwd)
        .catch(() => null)
        .then((found) => {
          this.pending.delete(cwd);
          this.mains.set(cwd, found ? found.main : null);
          this.known.set(
            cwd,
            found && {
              name: basename(found.main),
              worktree: found.worktree && basename(found.worktree),
            },
          );
          this.onFound(cwd);
        });
    }
  }
}
