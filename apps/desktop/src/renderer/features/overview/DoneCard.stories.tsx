import type { Meta, StoryObj } from '@storybook/react-vite';
import { emptyProjectDesign } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { projectDecision, projectView } from '../../test/fixtures.ts';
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

const { done } = meta.args.session;

/** A session of a project. The first decision still waits for the owner. */
export const InProject: Story = {
  args: {
    onOpenProject: () => {},
    session: session({
      state: 'idle',
      projectId: 'p1',
      done: done && {
        ...done,
        projectReview: {
          projectId: 'p1',
          answers: [
            {
              item: 'Section "Restore limits"',
              answer: 'updated',
              note: 'A restore now has a limit of 3 retries.',
              decisionId: '002',
            },
            {
              item: 'Step "Document the limits", which waits for this work',
              answer: 'unchanged',
              note: 'The setting keeps its name.',
            },
            {
              item: 'Behavior that no section describes',
              answer: 'unchanged',
              note: 'The sections describe all of it.',
            },
          ],
        },
      },
    }),
  },
  parameters: {
    bridge: {
      handlers: {
        'projects.get': () =>
          projectView({
            design: { ...emptyProjectDesign(), decisions: [projectDecision({ id: '002' })] },
          }),
      },
    },
  },
};
