/** What one agent needs in a new session worktree before it starts there. */
export interface WorktreePreparer {
  /**
   * Marks the folder `worktree` as trusted in the agent's own trust record when the folder
   * `mainCheckout` is trusted there already. Leaves the record alone otherwise. `configDir`
   * is the session's agent configuration folder, or null for the agent's default.
   */
  trust(mainCheckout: string, worktree: string, configDir: string | null): Promise<void>;
  /**
   * Patterns, relative to the repository root, of files that the agent keeps for each
   * folder and that sessionhub copies into a new session worktree.
   */
  readonly extraCopyFiles: readonly string[];
}

/** The preparer of the agent called `agent`, or null when the agent needs none. */
export function preparerFor(_agent: string): WorktreePreparer | null {
  return null;
}
