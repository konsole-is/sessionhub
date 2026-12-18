import type { Meta, StoryObj } from '@storybook/react-vite';
import { claudeIncomplete, codexAbsent, codexConnected } from '../../stories/integrations.ts';
import { SetupDialog } from './SetupDialog.tsx';

const meta = {
  title: 'Launcher/Setup dialog',
  component: SetupDialog,
  args: {
    start: { cwd: '/work/widgets-api', name: 'widgets-api' },
    onCancel: () => {},
    onStart: () => {},
  },
} satisfies Meta<typeof SetupDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Connect: Story = { args: { status: codexAbsent } };

export const Repair: Story = { args: { status: { ...claudeIncomplete, agent: 'claude' } } };

/** The owner changed the entry of sessionhub, so a repair must not replace it. */
export const Conflict: Story = {
  args: {
    status: {
      ...codexConnected,
      mcp: false,
      problem:
        '/home/owner/.codex/config.toml: The sessionhub MCP server in this file is not the one that sessionhub installed. To replace it, remove [mcp_servers.sessionhub] and each [mcp_servers.sessionhub.*] table from the file, then repair.',
    },
  },
};

export const CheckFailed: Story = { args: { error: 'The daemon did not answer.' } };
