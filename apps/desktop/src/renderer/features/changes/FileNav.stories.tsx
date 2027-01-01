import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Change, Workspace } from '@sessionhub/protocol';
import { changeFile, diffFile, thread, workspace } from '../../test/changes.ts';
import { DEFAULT_PANEL_WIDTH } from '../session/panelWidth.ts';
import { FileNav, type FileRef } from './FileNav.tsx';

type Group = [title: string, files: Array<[path: string, additions: number, reviewed?: true]>];

function folder(name: string, groups: Group[], patch: Partial<Workspace>): Workspace {
  return workspace({
    root: `/work/${name}`,
    name,
    branch: name,
    baseRef: 'origin/feat/gemini',
    diff: groups.flatMap(([, files]) =>
      files.map(([path, additions]) => diffFile({ path, additions, hunks: [] })),
    ),
    changes: groups.map(([title, files], index): Change => ({
      id: `${name}-${index}`,
      title,
      summary: 'main has these files as they are here.',
      kind: patch.pullRequest?.state === 'merged' ? 'landed' : 'explained',
      tooBig: false,
      files: files.map(([path, , reviewed]) => changeFile({ path, reviewed: !!reviewed })),
    })),
    ...patch,
  });
}

const pullRequest = (
  number: number,
  state: NonNullable<Workspace['pullRequest']>['state'],
  title: string,
) => ({ number, state, title, url: `https://github.com/acme/widgets/pull/${number}` });

const design = folder(
  'feat/gemini',
  [
    [
      'Run Gemini through Antigravity',
      [
        ['docs/specs/gemini-antigravity-design.md', 138],
        ['docs/plans/gemini-antigravity-plan.md', 79],
      ],
    ],
  ],
  { baseRef: 'origin/main', pullRequest: null },
);

const launch = folder(
  'feat/gemini--launch-models',
  [
    [
      'Choose a Gemini model',
      [
        ['apps/desktop/src/renderer/features/settings/DefaultModel.tsx', 2, true],
        ['apps/desktop/src/renderer/features/settings/Providers.tsx', 1, true],
        ['packages/daemon/src/agents/agent-models.ts', 26],
        ['packages/daemon/src/config.ts', 31],
        ['packages/protocol/src/config.ts', 8],
      ],
    ],
    [
      'Start and reconnect Gemini',
      [
        ['packages/daemon/src/agents/gemini-server.ts', 82],
        ['apps/desktop/src/renderer/features/terminal/TerminalView.tsx', 39],
        ['packages/daemon/src/agents/gemini-exit.ts', 46],
        ['packages/protocol/src/model.ts', 1],
      ],
    ],
  ],
  { pullRequest: pullRequest(445, 'open', 'feat: start Gemini sessions in Antigravity') },
);

const connect = folder(
  'feat/gemini--connect-agent',
  [
    [
      'Install the Gemini integration',
      [
        ['packages/daemon/src/install/gemini-install.ts', 332],
        ['packages/daemon/src/install/install-files.ts', 43],
        ['packages/cli/src/commands/setup.ts', 23],
      ],
    ],
    [
      'Show the integration in Settings',
      [['apps/desktop/src/renderer/features/settings/IntegrationsSection.tsx', 5]],
    ],
  ],
  { pullRequest: pullRequest(446, 'draft', 'feat: connect Sessionhub to Antigravity') },
);

const merged = folder(
  'feat/gemini--rename-provider',
  [['On main already', [['packages/daemon/src/agents/gemini-adapter.ts', 14]]]],
  { pullRequest: pullRequest(440, 'merged', 'refactor: name the Gemini provider in one place') },
);

function List({ workspaces, width }: { workspaces: Workspace[]; width: number }) {
  const [selected, setSelected] = useState<FileRef | null>({
    root: launch.root,
    path: 'packages/daemon/src/agents/agent-models.ts',
  });
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        width,
        maxWidth: '100%',
        height: '100%',
      }}
    >
      <FileNav
        byPullRequest
        workspaces={workspaces}
        threads={[
          thread({ root: launch.root, path: 'packages/daemon/src/agents/gemini-server.ts' }),
        ]}
        selected={selected}
        onSelect={setSelected}
      />
    </div>
  );
}

const meta: Meta<typeof List> = {
  title: 'Changes/File list',
  component: List,
  args: { workspaces: [design, merged, connect, launch], width: 560 },
};
export default meta;
type Story = StoryObj<typeof List>;

export const SeveralPullRequests: Story = {};
/** At the width that the list starts with. */
export const DefaultWidth: Story = { args: { width: DEFAULT_PANEL_WIDTH } };
export const OnePullRequest: Story = { args: { workspaces: [launch] } };
export const WithoutPullRequest: Story = { args: { workspaces: [design] } };
