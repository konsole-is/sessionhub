# Clean up archived session worktrees

Sessionhub starts sessions in separate Git worktrees. A session must rename
its branch before pushing. Archive only removes unused worktrees on the
original branch and commit, so merged work often stays on disk indefinitely.
Archived sessions disappear from the sidebar, which makes the old Worktrees
tab hard to reach.

## Approaches

The owner asked for automatic cleanup and a way to remove old worktrees in
bulk. Reusing the single-worktree Remove action would also delete branches
and accept closed pull requests. The proposed cleanup only removes folders.
It keeps local and remote branches. It runs on archive and on explicit
request for old sessions. A background sweep would remove old folders
without giving the owner a chance to review them.

## When to remove a folder

Keep the existing cleanup for unused worktrees. For a merged pull request,
require an archived owner and the linked worktree that Sessionhub recorded
at launch. Check the repository, folder, and session marker. Require a merged
pull request that the session tracks for this repository, with the exact
branch name and current commit. A later commit, an open or closed pull
request, a detached checkout, or missing evidence keeps the folder.

Keep worktrees with local changes, untracked work, a Git lock, another
checkout inside, or a session or program that still uses the folder. Check
declared workspaces and Gemini conversations too. Git can remove ignored
files even when it reports a clean worktree. Keep local settings, environment
files and unknown ignored files for manual review. Allow common generated
output such as installed dependencies, coverage reports and build output.
The owner can still put personal files in those directories. The bulk
confirmation must say that generated files go with the folder.

Repeat the safety checks before removal. If a check fails or the checkout
changes, keep the folder. Use Git without force. Record the outcome in
activity. Keep the existing single-worktree Remove action separate.

## Old sessions

In Settings under Repositories, the owner can scan archived sessions across
repositories. Include both merged worktrees and unused worktrees that were
busy at archive time. For an unused worktree, require the original session
branch and base commit, no upstream, and the same folder and safety checks.
Keep both kinds of branches during bulk cleanup.

Show paths, branches, pull requests and reasons for keeping folders. Let
the owner select eligible worktrees and confirm the list before removal.
Check each selection again and report which folders went and which stayed.
A failure on one folder does not stop the rest.

Do not scan the backlog on startup. The daemon stops watching most archived
pull requests. During a scan, refresh a tracked open pull request before
deciding whether it now qualifies. If the host cannot confirm a merge,
keep the worktree. The initial inventory of this machine is read-only.
Keep that inventory outside Git because it contains private paths.
