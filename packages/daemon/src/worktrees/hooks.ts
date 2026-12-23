import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRegularFile } from '../fs/regular-file.ts';
import { SESSION_BRANCH_PREFIX } from './session-worktree-names.ts';

/**
 * The marker in the private git folder of a worktree (`<common git dir>/worktrees/<name>/`)
 * that names the session that made the worktree.
 */
export const MARKER_FILE = 'sessionhub-session';

/** Without hard links, both writers publish a directory containing the complete owner file. */
export function markerOwnerPath(marker: string): string {
  return lstatSync(marker, { throwIfNoEntry: false })?.isDirectory()
    ? join(marker, 'owner')
    : marker;
}

export function readMarker(marker: string): string | null {
  try {
    const file = readRegularFile(markerOwnerPath(marker), 4096);
    if (!file || file.truncated) return null;
    return file.bytes.toString('utf8').trim() || null;
  } catch {
    return null;
  }
}

/**
 * The hooks that git documents in githooks(5) and runs from `core.hooksPath`, less
 * push-to-checkout: when that file exists, git runs it in place of its own update of the
 * working tree, so a forwarder would change what a push does to a repository without it.
 */
export const GIT_HOOK_NAMES = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-push',
  'pre-receive',
  'update',
  'proc-receive',
  'post-receive',
  'post-update',
  'reference-transaction',
  'pre-auto-gc',
  'post-rewrite',
  'sendemail-validate',
  'p4-changelist',
  'p4-prepare-changelist',
  'p4-post-changelist',
  'p4-pre-submit',
  'post-index-change',
] as const;

/*
 * One script, installed under every hook name. It finds the hooks folder that git would
 * use without sessionhub's entry by running git with only the configuration entries that
 * came before it, and hands the call on to the hook of that name there. It finds its
 * entry by its folder, so it does not depend on a variable that a tool can drop while it
 * passes on the GIT_CONFIG_* variables. In post-checkout, after `git worktree add`, it
 * first writes the marker. In pre-push of a session, it first refuses a push that names a
 * placeholder branch, so that no remote gets a branch name that sessionhub chose. It lets a
 * push that deletes such a branch from the remote through.
 */
const SCRIPT = `#!/bin/sh
# Written by sessionhub. It runs the repository's own hook of this name.
name=\${0##*/}
kept=
if [ "$name" = post-checkout ] && [ -n "$SESSIONHUB_SESSION" ] && [ "$3" = 1 ]; then
  case "$1" in
    *[!0]*) ;;
    *)
      gitdir=$(git rev-parse --absolute-git-dir 2>/dev/null)
      common=$(cd "$(git rev-parse --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P)
      if [ -n "$gitdir" ] && [ -n "$common" ] && [ "$(cd "$gitdir" && pwd -P)" != "$common" ]; then
        marker="$gitdir/${MARKER_FILE}"
        if [ ! -e "$marker" ] && [ ! -L "$marker" ] && stage=$(mktemp -d "$marker.XXXXXXXX"); then
          claim="$stage/${MARKER_FILE}"
          if mkdir "$claim"; then
            owner="$claim/owner"
            if (umask 077; printf '%s\\n' "$SESSIONHUB_SESSION" > "$owner") && ! ln -n "$owner" "$marker" 2>/dev/null; then
              mv -n "$claim" "$gitdir/" 2>/dev/null || :
            fi
            rm -f "$owner"
            rmdir "$claim" 2>/dev/null || :
          fi
          rmdir "$stage" 2>/dev/null || :
        fi
      fi
      ;;
  esac
fi
if [ "$name" = pre-push ] && [ -n "$SESSIONHUB_SESSION" ]; then
  input=$(cat)
  kept=1
  placeholder=
  while read -r local_ref local_sha remote_ref remote_sha; do
    case "$local_sha" in *[!0]*) ;; *) continue ;; esac
    # A push of HEAD names the source as it was typed.
    case "$local_ref" in refs/*) ;; *) local_ref=$(git rev-parse --symbolic-full-name "$local_ref" 2>/dev/null) ;; esac
    case "$local_ref" in refs/heads/${SESSION_BRANCH_PREFIX}*) placeholder=\${local_ref#refs/heads/} ;; esac
    case "$remote_ref" in refs/heads/${SESSION_BRANCH_PREFIX}*) placeholder=\${remote_ref#refs/heads/} ;; esac
    [ -n "$placeholder" ] && break
  done <<EOF
$input
EOF
  if [ -n "$placeholder" ]; then
    printf 'sessionhub: the branch %s still has its placeholder name. Rename it with git branch -m <name>, using a name that fits the task, then push again.\\n' "$placeholder" >&2
    exit 1
  fi
fi
here=$(cd "\${0%/*}" && pwd -P)
count=\${GIT_CONFIG_COUNT:-0}
case "$count" in ''|*[!0-9]*) count=0 ;; esac
index=0
i=0
while [ "$i" -lt "$count" ]; do
  eval "key=\\\${GIT_CONFIG_KEY_$i-} value=\\\${GIT_CONFIG_VALUE_$i-}"
  case "$key" in
    [Cc][Oo][Rr][Ee].[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh])
      [ "$(cd "$value" 2>/dev/null && pwd -P)" = "$here" ] && index=$i
      ;;
  esac
  i=$((i + 1))
done
own=$(GIT_CONFIG_COUNT=$index git rev-parse --git-path hooks 2>/dev/null) || exit 0
case "$own" in /* | [A-Za-z]:[\\\\/]*) ;; *) own="$(pwd -P)/$own" ;; esac
[ "$(cd "$own" 2>/dev/null && pwd -P)" = "$here" ] && exit 0
[ -x "$own/$name" ] || exit 0
if [ -n "$kept" ]; then
  if [ -n "$input" ]; then printf '%s\\n' "$input"; fi | "$own/$name" "$@"
  exit
fi
exec "$own/$name" "$@"
`;

/**
 * Writes sessionhub's hooks folder `dir`: one executable script for each name in
 * GIT_HOOK_NAMES. Safe to call again; a script that git runs meanwhile sees the old file
 * or the new one, never a part of one.
 */
export function installGitHooks(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of GIT_HOOK_NAMES) {
    const path = join(dir, name);
    let current: string | null = null;
    try {
      current = readFileSync(path, 'utf8');
    } catch {
      // Not written yet.
    }
    if (current !== SCRIPT) {
      const temporary = `${path}.${process.pid}.tmp`;
      writeFileSync(temporary, SCRIPT, { mode: 0o755 });
      renameSync(temporary, path);
    }
    chmodSync(path, 0o755);
  }
}

/**
 * `env` with sessionhub's hooks folder `hooksDir` as `core.hooksPath`, added after the git
 * configuration entries that `env` already has.
 */
export function hookEnv(env: Record<string, string>, hooksDir: string): Record<string, string> {
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10);
  const index = Number.isInteger(count) && count > 0 ? count : 0;
  return {
    ...env,
    GIT_CONFIG_COUNT: String(index + 1),
    [`GIT_CONFIG_KEY_${index}`]: 'core.hooksPath',
    [`GIT_CONFIG_VALUE_${index}`]: hooksDir,
  };
}
