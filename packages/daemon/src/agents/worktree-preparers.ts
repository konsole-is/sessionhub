import { claudePreparer } from './claude-trust.ts';
import { codexPreparer } from './codex-trust.ts';
import { geminiPreparer } from './gemini-trust.ts';

/** What one agent needs in a new session worktree before it starts there. */
export interface WorktreePreparer {
  /**
   * Marks the folder `worktree` as trusted in the agent's own trust record when the folder
   * `mainCheckout` is trusted there already. Leaves the record alone otherwise, and also
   * when the record does not exist or does not parse. `configDir` is the session's agent
   * configuration folder, or null for the agent's default. Both paths must be real.
   * Skips the write if `mayTrust` returns false. Rejects if the write fails.
   */
  trust(
    mainCheckout: string,
    worktree: string,
    configDir: string | null,
    mayTrust?: () => boolean,
  ): Promise<void>;
  /**
   * Patterns, relative to the repository root, of files that the agent keeps for each
   * folder and that sessionhub copies into a new session worktree.
   */
  readonly extraCopyFiles: readonly string[];
}

const PREPARERS: Record<string, WorktreePreparer> = {
  claude: claudePreparer,
  codex: codexPreparer,
  gemini: geminiPreparer,
};

/** The preparer of the agent called `agent`, or null when the agent needs none. */
export function preparerFor(agent: string): WorktreePreparer | null {
  return Object.hasOwn(PREPARERS, agent) ? PREPARERS[agent]! : null;
}
