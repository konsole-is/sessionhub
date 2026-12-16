/**
 * The start of the name of each branch that sessionhub creates for a session worktree. The
 * agent renames the branch before its first push.
 */
export const SESSION_BRANCH_PREFIX = 'session/';

/**
 * The first `length` characters of the session id, without its dashes, or all of them when
 * the id has fewer.
 */
export function shortId(sessionId: string, length = 8): string {
  return sessionId.replaceAll('-', '').slice(0, length);
}
