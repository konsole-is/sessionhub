import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Button } from '../../components/Button.tsx';
import { session } from '../../stories/fixtures.ts';
import { CloseNoticeDialog } from './CloseNotice.tsx';
import { TrayPreview } from './TrayPreview.tsx';

const sessions = [
  session({ id: '1', title: 'Fix the cart total', state: 'needs_you' }),
  session({ id: '2', title: 'Add gift cards', state: 'working' }),
  session({ id: '3', title: 'Speed up search', state: 'working' }),
  session({ id: '4', title: 'Update the shipping rates', state: 'waiting' }),
  session({ id: '5', title: 'Clean up old coupons', state: 'idle' }),
];
const calm = sessions.filter(({ state }) => state !== 'needs_you');

const meta = {
  title: 'Tray',
  component: TrayPreview,
  args: { desktop: 'ubuntu', sessions },
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TrayPreview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ubuntu: Story = {};
export const UbuntuAllWell: Story = { args: { sessions: calm } };
export const MacOS: Story = { args: { desktop: 'macos', light: true } };
export const MacOSDark: Story = { args: { desktop: 'macos' } };
export const Windows: Story = { args: { desktop: 'windows' } };
export const NoSessions: Story = { args: { sessions: [] } };

function Notice({ tray = true, working }: { tray?: boolean; working: number }) {
  const [said, setSaid] = useState<string | null>(null);
  if (said === null)
    return (
      <CloseNoticeDialog
        tray={tray}
        working={working}
        platform="linux"
        onClose={() => setSaid('The window stays open.')}
        onConfirm={() => setSaid('The window closed. The next close asks nothing.')}
      />
    );
  return (
    <div style={{ display: 'grid', placeContent: 'center', gap: 16, height: '100%' }}>
      <p>{said}</p>
      <Button autoFocus onClick={() => setSaid(null)}>
        Show the notice again
      </Button>
    </div>
  );
}

export const CloseWithAgents: Story = { render: () => <Notice working={3} /> };
export const CloseWithoutAgents: Story = { render: () => <Notice working={0} /> };
export const CloseWithoutTray: Story = { render: () => <Notice tray={false} working={3} /> };
