import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** The test files that do not pass on Windows yet, as paths from the repository root. */
export const windowsPending: readonly string[] = [
  'apps/desktop/src/main/daemon-connection.test.ts',
  'apps/desktop/src/main/login-shell.test.ts',
  'apps/desktop/src/main/open-path.test.ts',
  'apps/desktop/src/main/page-url.test.ts',
  'packages/cli/src/commands/commands.test.ts',
  'packages/cli/src/process-tree.test.ts',
  'packages/daemon/src/agents/claude-adapter.test.ts',
  'packages/daemon/src/agents/mcp-tools.test.ts',
  'packages/daemon/src/agents/worktree-preparers.test.ts',
  'packages/daemon/src/changes/changes-service.test.ts',
  'packages/daemon/src/changes/pull-request-base.test.ts',
  'packages/daemon/src/config.test.ts',
  'packages/daemon/src/coverage/parse.test.ts',
  'packages/daemon/src/git/diff-parser.test.ts',
  'packages/daemon/src/git/git.test.ts',
  'packages/daemon/src/hosts/github/github-host.test.ts',
  'packages/daemon/src/install/claude-install.test.ts',
  'packages/daemon/src/launcher/launcher.test.ts',
  'packages/daemon/src/private-dir.test.ts',
  'packages/daemon/src/projects/identity.test.ts',
  'packages/daemon/src/projects/project-service.test.ts',
  'packages/daemon/src/projects/project-sessions.test.ts',
  'packages/daemon/src/pty/background-commands.test.ts',
  'packages/daemon/src/pty/spawn-helper.test.ts',
  'packages/daemon/src/review-sessions/review-comments.test.ts',
  'packages/daemon/src/review-sessions/review-poller.test.ts',
  'packages/daemon/src/review-sessions/review-session-service.test.ts',
  'packages/daemon/src/review-sessions/submit.test.ts',
  'packages/daemon/src/review/ci-logs.test.ts',
  'packages/daemon/src/review/ci-sender.test.ts',
  'packages/daemon/src/review/review-service.test.ts',
  'packages/daemon/src/server/socket-server.test.ts',
  'packages/daemon/src/spool.test.ts',
  'packages/daemon/src/store/store.test.ts',
  'packages/daemon/src/worktrees/git-worktrees.test.ts',
  'packages/daemon/src/worktrees/hooks.test.ts',
  'packages/daemon/src/worktrees/main-checkout-watch.test.ts',
  'packages/daemon/src/worktrees/remove-unused.test.ts',
  'packages/daemon/src/worktrees/session-worktree.test.ts',
  'packages/daemon/src/worktrees/worktree-service.test.ts',
  'packages/daemon/test/daemon.test.ts',
  'packages/daemon/test/main.test.ts',
  'packages/protocol/src/node.test.ts',
];

/**
 * The files of `windowsPending` in the folder `project`, relative to it, for the `exclude`
 * of its tests. Empty on other systems. Throws on every system when a file of the list does
 * not exist, so that a renamed test does not stay out of sight.
 */
export function pendingFor(
  project: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const root = join(import.meta.dirname, '..');
  const missing = windowsPending.filter((file) => !existsSync(join(root, file)));
  if (missing.length > 0)
    throw new Error(`test/windows-pending.ts lists files that do not exist: ${missing.join(', ')}`);
  if (platform !== 'win32') return [];
  return windowsPending
    .filter((file) => file.startsWith(`${project}/`))
    .map((file) => file.slice(project.length + 1));
}
