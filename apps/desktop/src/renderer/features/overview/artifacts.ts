import type { Artifact, ArtifactKind, PullRequestStatus } from '@sessionhub/protocol';
import type { Tone } from '../../components/Badge.tsx';
import { plural } from '../../components/format.ts';

export type ArtifactFilter = 'all' | ArtifactKind;

export const filterLabels: Record<ArtifactFilter, string> = {
  all: 'All',
  pr: 'Pull requests',
  issue: 'Issues',
  claude: 'Agent artifacts',
  file: 'Files',
  other: 'Links',
};

/** The filters worth showing: "All" and each kind the session has. */
export function availableFilters(artifacts: Artifact[]): ArtifactFilter[] {
  const kinds = new Set(artifacts.map((artifact) => artifact.kind));
  return (['all', 'pr', 'issue', 'claude', 'file', 'other'] as const).filter(
    (filter) => filter === 'all' || kinds.has(filter),
  );
}

export function filterArtifacts(artifacts: Artifact[], filter: ArtifactFilter): Artifact[] {
  return filter === 'all' ? artifacts : artifacts.filter((artifact) => artifact.kind === filter);
}

export interface PrBadge {
  tone: Tone;
  text: string;
  title?: string;
  /** The badge opens the unresolved review threads. */
  opensThreads?: boolean;
}

/** The status of a pull request as badges: state, checks, review decision and unresolved threads. */
export function prBadges(pr: PullRequestStatus, includeState = true): PrBadge[] {
  const badges: PrBadge[] = [];
  if (includeState) {
    if (pr.state === 'merged') badges.push({ tone: 'done', text: 'Merged' });
    else if (pr.state === 'closed') badges.push({ tone: 'neutral', text: 'Closed' });
    else if (pr.state === 'draft') badges.push({ tone: 'neutral', text: 'Draft' });
  }
  const { checks } = pr;
  if (checks.failed > 0) {
    badges.push({
      tone: 'danger',
      text:
        checks.failing.length === 1
          ? `${checks.failing[0]} failed`
          : `${checks.failed} checks failed`,
      title: checks.failing.join(', '),
    });
  } else if (checks.running > 0) {
    badges.push({ tone: 'accent', text: `Checks running ${checks.passed}/${checks.total}` });
  } else if (checks.total > 0) {
    badges.push({ tone: 'done', text: 'Checks pass' });
  }

  if (pr.reviewDecision === 'approved') badges.push({ tone: 'done', text: 'Approved' });
  else if (pr.reviewDecision === 'changes_requested')
    badges.push({ tone: 'attention', text: 'Changes requested' });
  else if (pr.reviewDecision === 'review_required')
    badges.push({ tone: 'neutral', text: 'Review required' });

  if (pr.unresolvedThreads > 0) {
    badges.push({
      tone: 'attention',
      text: `${plural(pr.unresolvedThreads, 'unresolved thread')}`,
      opensThreads: true,
    });
  }
  return badges;
}
