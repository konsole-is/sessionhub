import { isDone } from '../../desktop/src/shared/session-state';
import type { SampleSession } from './sessions';
import type { SessionView, Work } from './session-work';
import type { ReviewFilter, ReviewSide } from './review-threads';

export const gitFilters = ['Pull requests', 'Issues', 'All'] as const;
export type GitState = {
  filter?: (typeof gitFilters)[number];
  origin?: { panel: 'Repositories' | 'Activity'; thread?: string };
  status?: 'Waits for me' | 'Auto-fixed';
  query?: string;
  selected?: number;
  section?: 'Summary' | 'Conversation' | 'Checks' | 'Commits' | 'Pull requests';
  reviews?: boolean;
  thread?: string;
  threadFilter?: ReviewFilter;
  side?: ReviewSide;
};

export function backFromGit({ git, panel }: SessionView): Partial<SessionView> {
  if (git?.thread && (panel || git.origin?.thread !== git.thread)) {
    return { git: { ...git, thread: undefined, side: undefined } };
  }
  return {
    panel: panel ?? git?.origin?.panel,
    git: {
      ...git,
      origin: undefined,
      selected: undefined,
      thread: undefined,
      side: undefined,
      section: 'Summary',
    },
  };
}

export type GitItem = {
  number: number;
  title: string;
  description: string;
  author: string;
  status: 'Open' | 'Draft' | 'Merged' | 'Closed';
  branch?: string;
  commit?: string;
  comment: string;
  needsReview?: boolean;
  autoFixed?: boolean;
};

const iconPulls: GitItem[] = [
  {
    number: 83,
    title: 'Generate adaptive Android foregrounds',
    status: 'Open',
    author: 'Claude',
    branch: 'feat/adaptive-assets',
    description:
      'Render the foreground separately so launchers can apply their own mask without clipping the tentacles.',
    commit: 'Scale the foreground to the 66 dp safe area',
    comment: 'I checked the round and square masks. Both keep the outline visible.',
  },
  {
    number: 82,
    title: 'Define the icon safe area',
    status: 'Merged',
    author: 'Codex',
    branch: 'design/icon-mask',
    description: 'Keep the outermost points inside the launcher mask on small screens.',
    commit: 'Add circular and squircle mask fixtures',
    comment: 'The preview now includes both launcher shapes.',
  },
  {
    number: 81,
    title: 'Add a dark home screen preview',
    status: 'Open',
    author: 'Antigravity',
    branch: 'feat/dark-preview',
    description: 'Compare the icon against light and dark backgrounds at the same scale.',
    commit: 'Render the two backgrounds side by side',
    comment: 'Could we include the 40 px size in this comparison?',
  },
  {
    number: 79,
    title: 'Test the display name on iOS',
    status: 'Merged',
    author: 'Codex',
    branch: 'test/home-screen-label',
    description: 'Check that the label below the icon reads SessionHub.',
    commit: 'Cover the display name in the iOS config',
    comment: 'The generated plist uses the new name.',
  },
  {
    number: 78,
    title: 'Export launch assets from the master SVG',
    status: 'Merged',
    author: 'Claude',
    branch: 'build/export-icons',
    description: 'Use the same vector source for every exported size.',
    commit: 'Add the icon export command',
    comment: 'Regenerated all sizes from the approved vector.',
  },
  {
    number: 77,
    title: 'Validate asset sizes in CI',
    status: 'Merged',
    author: 'Codex',
    branch: 'ci/asset-sizes',
    description:
      'Reject a missing icon or an unexpected resolution before building mobile previews.',
    commit: 'Validate PNG dimensions during CI',
    comment: 'The test catches a 512 px iOS icon.',
  },
  {
    number: 76,
    title: 'Avoid clipped edges on round launchers',
    status: 'Closed',
    author: 'Antigravity',
    description: 'The old mask cut off the outer tentacles on round launchers.',
    comment: 'The safe area change fixed this on Android.',
  },
];

const cartPulls: GitItem[] = [
  {
    number: 216,
    title: 'Keep quantities on reconnect',
    status: 'Open',
    author: 'Claude',
    branch: 'fix/cart-quantities',
    commit: 'Merge saved quantities once',
    description: 'Reapply saved quantities without replacing items the shopper just added.',
    comment: 'The two-device test passes with the same item on both devices.',
  },
  {
    number: 211,
    title: 'Save an offline cart snapshot',
    status: 'Merged',
    author: 'Codex',
    branch: 'feat/cart-snapshot',
    commit: 'Save cart on connection loss',
    description: 'Store the last cart locally when the network drops.',
    comment: 'Verified that an empty cart stays empty.',
  },
];

export function gitNumbers(session: SampleSession) {
  switch (session.exampleId ?? session.id) {
    case 'project-rollout':
      return { pull: 712, issue: 706 };
    case 'notifications':
      return { pull: 92, issue: 90 };
    case 'cart':
      return { pull: 217, issue: 208 };
    case 'stale':
      return { pull: 205, issue: 199 };
    case 'search':
      return { pull: 48, issue: 44 };
    case 'checkout':
      return { pull: 135, issue: 129 };
    case 'totals':
      return { pull: 128, issue: 119 };
    case 'release':
      return { pull: 34, issue: 31 };
    default:
      return { pull: 84, issue: 80 };
  }
}

export function gitItems(session: SampleSession, work: Work): GitItem[] {
  if (session.launch) return [];
  const { pull, issue } = gitNumbers(session);
  const completed = isDone(session);
  const needsReview = session.state === 'needs_you';
  return [
    {
      number: pull,
      title: session.title,
      status: completed ? 'Merged' : session.state === 'ended' ? 'Closed' : 'Draft',
      author: session.agent,
      branch: work.branch,
      description: work.summary,
      commit: work.steps[0],
      comment: session.updates?.at(-1) ?? session.message,
    },
    {
      number: issue,
      title: work.steps.at(-1) ?? session.title,
      status: completed ? 'Closed' : 'Open',
      author: session.agent,
      description: work.summary,
      comment: session.message,
      needsReview,
    },
    ...(work.branch === 'feat/app-icon'
      ? iconPulls
      : work.branch === 'fix/restore-cart'
        ? cartPulls
        : []),
  ];
}

export type RepositoryRecord = {
  id: string;
  title: string;
  computer: string;
  name: string;
  path: string;
  items: Pick<GitItem, 'number' | 'title' | 'branch' | 'status'>[];
};

export function repositoryRecord(session: SampleSession, work: Work): RepositoryRecord {
  const { id, title, computer, destination } = session;
  return {
    id,
    title,
    computer,
    name: destination.name,
    path: destination.path,
    items: gitItems(session, work).map(({ number, title, branch, status }) => ({
      number,
      title,
      branch,
      status,
    })),
  };
}
