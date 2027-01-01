import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChangeFile, DiffFile, Workspace } from '@sessionhub/protocol';
import {
  change,
  changeFile,
  changesByFolder,
  changesView,
  diffFile,
  fileContent,
  workspace,
} from '../../test/changes.ts';
import { ChangesView } from './ChangesView.tsx';

type Lines = [path: string, additions: number, deletions: number, file?: Partial<ChangeFile>];

const diffOf = (files: Lines[]): DiffFile[] =>
  files.map(([path, additions, deletions]) => diffFile({ path, additions, deletions }));

const folder = (
  name: string,
  pullRequest: number | null,
  title: string,
  files: Lines[],
  state: NonNullable<Workspace['pullRequest']>['state'] = 'open',
) =>
  workspace({
    root: `/work/${name}`,
    name,
    branch: 'feat/retry-restores',
    pullRequest: pullRequest
      ? {
          number: pullRequest,
          url: `https://github.com/acme/${name}/pull/${pullRequest}`,
          state,
          title,
        }
      : null,
    diff: diffOf(files),
    changes: [
      {
        ...change(files.map(([path, , , file]) => changeFile({ path, ...file }))),
        id: name,
        title,
      },
    ],
  });

const api = folder('widgets-api', 120, 'Retry failed restores', [
  ['src/restore/retry.ts', 142, 38],
  ['src/restore/backoff.ts', 19, 0],
  ['src/restore/service.ts', 31, 22],
  ['src/restore/retry.test.ts', 188, 12, { role: 'test' }],
  ['src/restore/backoff.test.ts', 73, 0, { role: 'test' }],
  ['docs/restores.md', 41, 6],
  ['pnpm-lock.yaml', 18, 9, { role: 'generated' }],
]);
const web = folder('widgets-web', 48, 'Show retries in the list', [
  ['src/RestoreList.tsx', 1204, 317],
  ['src/RestoreList.test.tsx', 96, 4],
]);
const docs = folder('widgets-docs', 31, 'Explain retries', [['guides/restores.md', 88, 12]]);
const operator = folder('widgets-operator', 207, 'Pass the retry limit', [
  ['internal/restore.go', 54, 9],
  ['internal/restore_test.go', 130, 0],
  ['config/crd.yaml', 22, 3],
]);
const checks = folder('widgets-e2e', null, 'Test a failed restore', [['e2e/restore.ts', 164, 0]]);

const bridgeFor = (workspaces: Workspace[]) => ({
  handlers: {
    'changes.get': () => changesView({ workspaces }),
    'files.read': () => ({ content: fileContent }),
  },
});

const meta = {
  title: 'Changes/ChangesView',
  component: ChangesView,
  args: { sessionId: 's1', focus: null },
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  parameters: { bridge: bridgeFor([api]) },
} satisfies Meta<typeof ChangesView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OnePullRequest: Story = {};

export const Empty: Story = { parameters: { bridge: bridgeFor([]) } };

export const Failed: Story = {
  parameters: {
    bridge: {
      handlers: {
        'changes.get': () => {
          throw new Error('Git could not read the changes.');
        },
      },
    },
  },
};

export const TwoPullRequests: Story = { parameters: { bridge: bridgeFor([api, web]) } };

export const TwoPullRequestsLight: Story = {
  parameters: { bridge: bridgeFor([api, web]), theme: 'daylight' },
};

/** One folder has no pull request yet. Only the section of the open file starts open. */
export const FiveFolders: Story = {
  parameters: { bridge: bridgeFor([api, web, docs, operator, checks]) },
};

const merged = [
  folder('widgets-sdk', 88, 'Send the retry limit', [['src/client.ts', 61, 8]], 'merged'),
  folder('widgets-cli', 90, 'Print each retry', [['cmd/restore.go', 35, 2]], 'merged'),
  folder('widgets-infra', 91, 'Add a retry queue', [['queue.tf', 27, 0]], 'closed'),
];

/** The merged and closed pull requests share one folded heading at the end. */
export const ManyPullRequests: Story = {
  parameters: { bridge: bridgeFor([...merged, api, web, docs, operator, checks]) },
};

const inside = (name: string, title: string) => ({
  ...folder(name, null, title, [['src/retry.ts', 12, 3]]),
  branch: `feat/${name}`,
  containedIn: checks.root,
});

/** Two branches that the branch of another folder contains share a folded heading. */
export const ContainedBranches: Story = {
  parameters: {
    bridge: bridgeFor([
      ...merged,
      api,
      checks,
      inside('retry-limit', 'Limit the retries'),
      inside('retry-delay', 'Wait before a retry'),
    ]),
  },
};

/** Without a pull request, the totals stand above the groups. */
export const WithoutPullRequest: Story = { parameters: { bridge: bridgeFor([checks]) } };

const never = new Promise<void>(() => {});

/** The folders show at once. The first one arrived, the last one failed, and the others still load. */
export const LoadingFolders: Story = {
  parameters: {
    bridge: {
      handlers: {
        ...bridgeFor([]).handlers,
        'changes.get': changesByFolder(
          () => changesView({ workspaces: [...merged, api, web, docs, operator, checks] }),
          (root) => {
            if (root === checks.root) throw new Error('git could not read this folder');
            if (root !== docs.root) return never;
          },
        ),
      },
    },
  },
};

/** Before the first folder arrives, its section and the file show placeholders. */
export const LoadingFirstFolder: Story = {
  parameters: {
    bridge: {
      handlers: {
        'changes.get': changesByFolder(
          () => changesView({ workspaces: [api, web, docs] }),
          () => never,
        ),
      },
    },
  },
};

/** Without a pull request, the line of a folder that still loads is a button that loads it first. */
export const LoadingFoldersWithoutPullRequest: Story = {
  parameters: {
    bridge: {
      handlers: {
        ...bridgeFor([]).handlers,
        'changes.get': changesByFolder(
          () =>
            changesView({
              workspaces: [checks, ...[api, web].map((item) => ({ ...item, pullRequest: null }))],
            }),
          (root) => (root === checks.root ? undefined : never),
        ),
      },
    },
  },
};

/** Before the list of folders arrives. */
export const LoadingList: Story = {
  parameters: { bridge: { handlers: { 'changes.get': () => new Promise(() => {}) } } },
};
