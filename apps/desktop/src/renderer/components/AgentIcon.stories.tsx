import type { Meta, StoryObj } from '@storybook/react-vite';
import { AgentIcon } from './AgentIcon.tsx';

const meta = {
  title: 'Components/AgentIcon',
  component: AgentIcon,
  args: { agent: 'claude', size: 24 },
} satisfies Meta<typeof AgentIcon>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllProviders: Story = {
  render: ({ size }) => (
    <div style={{ display: 'grid', gap: 12, padding: 24 }}>
      {['claude', 'codex', 'gemini', 'aider'].map((agent) => (
        <span key={agent} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <AgentIcon agent={agent} size={14} />
          <AgentIcon agent={agent} size={size} />
          {agent}
        </span>
      ))}
    </div>
  ),
};
