import type { Meta, StoryObj } from '@storybook/react-vite';
import { change, changeFile, changesView, workspace } from '../../test/changes.ts';
import { FilePage } from './FilePage.tsx';

const root = '/work/widgets-api';

const meta = {
  title: 'Overview/FilePage',
  component: FilePage,
  args: { sessionId: 's1', onShowChanges: () => {}, onClose: () => {} },
  decorators: [
    (Story) => (
      <div style={{ display: 'flex', height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FilePage>;

export default meta;
type Story = StoryObj<Omit<typeof meta, 'args'> & { args: Partial<typeof meta.args> }>;

export const ChangedMarkdown: Story = {
  args: { file: { path: `${root}/docs/plan.md`, line: null } },
  parameters: {
    bridge: {
      handlers: {
        'files.locate': () => [{ root, path: 'docs/plan.md' }],
        'files.read': () => ({ content: '# Retry plan\n\nWait longer after each failure.' }),
        'changes.get': () =>
          changesView({
            workspaces: [workspace({ changes: [change([changeFile({ path: 'docs/plan.md' })])] })],
          }),
      },
    },
  },
};

export const HtmlOutsideTheSession: Story = {
  args: { file: { path: '/home/me/reports/coverage.html', line: null } },
  parameters: {
    bridge: {
      handlers: {
        'files.locate': () => [{ root: '/home/me/reports', path: 'coverage.html', outside: true }],
        'files.readOutside': () => ({ content: '<h1>Coverage</h1>\n<p>92% of the lines</p>' }),
      },
    },
  },
};

export const SourceAtLine: Story = {
  args: { file: { path: `${root}/src/retry.ts`, line: 60 } },
  parameters: {
    bridge: {
      handlers: {
        'files.locate': () => [{ root, path: 'src/retry.ts' }],
        'files.read': () => ({
          content: Array.from({ length: 90 }, (_, i) => `const delay${i + 1} = ${i};`).join('\n'),
        }),
        'changes.get': () => changesView(),
      },
    },
  },
};
