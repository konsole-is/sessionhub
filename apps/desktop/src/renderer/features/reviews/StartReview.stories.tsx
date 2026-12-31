import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { defaultConfig, type ReviewCandidate } from '@sessionhub/protocol';
import type { StoryHandlers } from '../../stories/storyBridge.ts';
import { StartReview } from './StartReview.tsx';

const candidate = (patch: Partial<ReviewCandidate> & Pick<ReviewCandidate, 'number'>) =>
  ({
    slug: 'acme/widgets-api',
    url: `https://github.com/acme/widgets-api/pull/${patch.number}`,
    title: 'A change',
    author: 'sam',
    headRefName: 'feat/change',
    baseRefName: 'main',
    state: 'open',
    reviewRequested: false,
    repoPath: '/work/widgets-api',
    ...patch,
  }) satisfies ReviewCandidate;

const lease = candidate({
  number: 412,
  title: 'fix: renew the lease before it expires',
  headRefName: 'fix/lease-renewal',
  reviewRequested: true,
});
const tokens = candidate({
  number: 88,
  slug: 'acme/design-tokens',
  title: 'feat: dark theme tokens',
  headRefName: 'feat/dark-tokens',
  author: 'kim',
  reviewRequested: true,
  repoPath: null,
});
const open = [
  lease,
  candidate({
    number: 409,
    title: 'feat: backup schedule in the config',
    headRefName: 'feat/backup-schedule',
  }),
  candidate({
    number: 405,
    title: 'fix: keep the lease of a paused worker',
    headRefName: 'fix/paused-worker',
    author: 'kim',
  }),
  candidate({
    number: 401,
    title: 'chore: bump the HTTP client',
    headRefName: 'deps/http-client',
    author: 'renovate',
    state: 'draft',
  }),
];

const daemon = (patch: StoryHandlers = {}) => ({
  bridge: {
    handlers: {
      'config.get': defaultConfig,
      'reviews.repositories': () =>
        ['widgets-api', 'widgets-web', 'billing'].map((name) => ({
          slug: `acme/${name}`,
          name,
          path: `/work/${name}`,
        })),
      'reviews.openPullRequests': ({ repo }) => (repo === '/work/widgets-api' ? open : []),
      'reviews.requested': () => ({ pullRequests: [lease, tokens], incomplete: null }),
      'reviews.resolveLink': ({ url }) => open.find((item) => url.startsWith(item.url)) ?? null,
      ...patch,
    } satisfies StoryHandlers,
  },
});

/** Types `keys` into the field after the repositories show. */
const typed =
  (keys: string) =>
  async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const page = within(canvasElement);
    await page.findByRole('option', { name: /billing/ });
    await userEvent.type(page.getByRole('combobox'), keys);
  };

const meta = {
  title: 'Reviews/StartReview',
  component: StartReview,
  args: { onClose: () => {}, onStart: () => {} },
  parameters: daemon(),
} satisfies Meta<typeof StartReview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Repositories: Story = {};

export const PullRequests: Story = { play: typed('widgets-api{Enter}') };

/** The agent runs the review, which includes the approval. */
export const AgentRunsReview: Story = {
  play: async (context) => {
    await typed('widgets-api{Enter}')(context);
    const page = within(context.canvasElement);
    await userEvent.click(await page.findByRole('checkbox', { name: /run the whole review/ }));
  },
};

export const AgentRunsReviewInDaylight: Story = {
  ...AgentRunsReview,
  parameters: { ...daemon(), theme: 'daylight' },
};

export const FilteredPullRequests: Story = { play: typed('widgets-api{Enter}lease') };

/** One of the two repositories has no clone on this machine. */
export const RequestedFromYou: Story = { play: typed('{Enter}') };

export const PastedLink: Story = {
  play: typed('https://github.com/acme/widgets-api/pull/409/files'),
};

export const Loading: Story = {
  parameters: daemon({ 'reviews.openPullRequests': () => new Promise(() => {}) }),
  play: typed('widgets-api{Enter}'),
};

export const NoOpenPullRequests: Story = { play: typed('billing{Enter}') };

export const GitHubReadFailed: Story = {
  parameters: daemon({
    'reviews.openPullRequests': () => {
      throw new Error('could not read GitHub: gh is not logged in to GitHub. Run: gh auth login');
    },
  }),
  play: typed('widgets-api{Enter}'),
};
