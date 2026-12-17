import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReviewCandidate, ReviewCandidates } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { StartReview } from './StartReview.tsx';

const candidate = (patch: Partial<ReviewCandidate> & Pick<ReviewCandidate, 'number'>) =>
  ({
    slug: 'acme/widgets-api',
    url: `https://github.com/acme/widgets-api/pull/${patch.number}`,
    title: 'A change',
    author: 'sam',
    headRefName: 'feat/change',
    baseRefName: 'main',
    draft: false,
    reviewRequested: false,
    repoPath: '/work/widgets-api',
    ...patch,
  }) satisfies ReviewCandidate;

const candidates: ReviewCandidates = {
  repositories: [
    { slug: 'acme/widgets-api', name: 'widgets-api', path: '/work/widgets-api' },
    { slug: 'acme/widgets-web', name: 'widgets-web', path: '/work/widgets-web' },
  ],
  pullRequests: [
    candidate({
      number: 412,
      title: 'fix: renew the lease before it expires',
      headRefName: 'fix/lease-renewal',
      reviewRequested: true,
    }),
    candidate({
      number: 409,
      title: 'feat: backup schedule in the config',
      headRefName: 'feat/backup-schedule',
    }),
    candidate({
      number: 401,
      title: 'chore: bump the HTTP client',
      headRefName: 'deps/http-client',
      author: 'renovate',
      draft: true,
    }),
    candidate({
      number: 88,
      slug: 'acme/design-tokens',
      title: 'feat: dark theme tokens',
      headRefName: 'feat/dark-tokens',
      author: 'kim',
      reviewRequested: true,
      repoPath: null,
    }),
  ],
  error: null,
};

const meta = {
  title: 'Reviews/StartReview',
  component: StartReview,
  args: { onClose: () => {}, onStarted: () => {} },
  parameters: {
    bridge: {
      handlers: {
        'reviews.candidates': () => candidates,
        'reviews.start': () =>
          session({
            id: 'r1',
            review: {
              slug: 'acme/widgets-api',
              number: 412,
              title: 'fix: renew the lease before it expires',
              author: 'sam',
            },
          }),
      },
    },
  },
} satisfies Meta<typeof StartReview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Requested: Story = {};

export const GitHubReadFailed: Story = {
  parameters: {
    bridge: {
      handlers: {
        'reviews.candidates': () => ({
          ...candidates,
          pullRequests: candidates.pullRequests.filter((item) => !item.reviewRequested),
          error: 'Could not read the review requests from GitHub: gh is not signed in.',
        }),
      },
    },
  },
};

export const NothingToReview: Story = {
  parameters: {
    bridge: {
      handlers: {
        'reviews.candidates': () => ({ repositories: [], pullRequests: [], error: null }),
      },
    },
  },
};
