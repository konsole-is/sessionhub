import type { HostCheck, PullRequestDetail } from '@sessionhub/protocol';

/** The outcome of all checks on one commit of a pull request. */
export interface CiResult {
  /** The full id of the commit. */
  commit: string;
  /** Skipped and neutral checks count as passed. */
  outcome: 'passed' | 'failed';
  total: number;
  /** The failed checks, in the order of the read. Empty for a pass. */
  failed: HostCheck[];
}

/** The checks of `detail` were read on its head commit. */
function onHead(detail: PullRequestDetail): boolean {
  return !!detail.checksCommit && detail.checksCommit === detail.headRefOid;
}

const names = (detail: PullRequestDetail) =>
  detail.checks
    .map((check) => check.name)
    .sort()
    .join('\0');

/** At least one check of `detail` runs on its head commit. */
export function checksRun(detail: PullRequestDetail): boolean {
  return onHead(detail) && detail.checks.some((check) => check.state === 'running');
}

/** The failed checks on the head commit of `detail`, or none while a check still runs there. */
export function failedChecks(detail: PullRequestDetail): HostCheck[] {
  if (!onHead(detail) || checksRun(detail)) return [];
  return detail.checks.filter((check) => check.state === 'failed');
}

/**
 * Names one run of `check`. A rerun on GitHub Actions gets a page of its own, so it gets another
 * name.
 */
export function checkKey(check: HostCheck): string {
  return `${check.name} ${check.url ?? ''}`;
}

/** A check of `current` runs now, or ran since the read `previous` of the same commit. */
export function checksReran(
  previous: PullRequestDetail | null,
  current: PullRequestDetail,
): boolean {
  if (checksRun(current)) return true;
  if (!previous || !settled(previous) || !settled(current)) return false;
  if (previous.checksCommit !== current.checksCommit) return false;
  // A check that ran between the two reads has another page or another state.
  const runs = (detail: PullRequestDetail) =>
    detail.checks
      .map((check) => `${checkKey(check)} ${check.state}`)
      .sort()
      .join('\0');
  return runs(previous) !== runs(current);
}

/** All checks of `detail` were read and are done on its head commit, and it has at least one. */
function settled(detail: PullRequestDetail): boolean {
  return (
    onHead(detail) && !detail.checksTruncated && detail.checks.length > 0 && !checksRun(detail)
  );
}

/**
 * The CI result of the read `current`, or null while there is none: when a check runs, when
 * the checks are not those of the head commit, or when the read `previous` before it did not
 * find the same commit with the same checks all done. A check that registers late then still
 * belongs to the result.
 */
export function ciResultOf(
  previous: PullRequestDetail | null,
  current: PullRequestDetail,
): CiResult | null {
  if (!previous || !settled(current) || !settled(previous)) return null;
  if (previous.checksCommit !== current.checksCommit) return null;
  if (names(previous) !== names(current)) return null;
  const failed = current.checks.filter((check) => check.state === 'failed');
  return {
    commit: current.checksCommit!,
    outcome: failed.length > 0 ? 'failed' : 'passed',
    total: current.checks.length,
    failed,
  };
}
