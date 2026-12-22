import { claudePreparer } from './claude-trust.ts';
import { codexPreparer } from './codex-trust.ts';
import { geminiPreparer } from './gemini-trust.ts';

/** What one agent needs in a new session worktree before it starts there. */
export interface WorktreePreparer {
  /**
   * Trusts `worktree` only if the agent's existing trust record parses and trusts
   * `mainCheckout`. Both paths must be real. Pass the session's agent configuration
   * folder as `configDir`, or null for the agent's default.
   * Checks `afterWait` after lock waits and `mayTrust` before writing. False skips the write.
   * Rejects if the write fails.
   */
  trust(
    mainCheckout: string,
    worktree: string,
    configDir: string | null,
    mayTrust?: () => boolean,
    afterWait?: () => Promise<boolean>,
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
