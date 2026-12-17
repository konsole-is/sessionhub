import type { Meta, StoryObj } from '@storybook/react-vite';
import { session } from '../../stories/fixtures.ts';
import { DoneCard } from './DoneCard.tsx';

const meta = {
  title: 'Overview/DoneCard',
  component: DoneCard,
  args: {
    links: {},
    session: session({
      state: 'idle',
      done: {
        delivered: [
          {
            item: 'Retry failed restores',
            delivered: 'A restore retries 3 times with backoff before it fails.',
            links: [
              { kind: 'pr', url: 'https://github.com/acme/widgets-api/pull/120', number: 120 },
              { kind: 'file', path: 'src/restore.ts' },
            ],
          },
          { item: 'Tests for the retry limits', delivered: 'Unit tests for 0, 1 and 3 retries.' },
        ],
        leftOut: [
          { item: 'Retry settings in the UI', reason: 'Moved to issue #180.' },
          { item: 'Docs page', reason: "Dropped on the owner's call." },
        ],
        summary: 'Restores retry on a timeout now. The release notes mention it.',
        at: 1,
        clearedAt: null,
      },
    }),
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 640, padding: 16 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DoneCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Report: Story = {};
