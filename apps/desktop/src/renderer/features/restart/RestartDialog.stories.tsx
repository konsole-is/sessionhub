import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Button } from '../../components/Button.tsx';
import { session } from '../../stories/fixtures.ts';
import { RestartDialog } from './RestartDialog.tsx';

function Preview() {
  const [open, setOpen] = useState(true);
  return open ? (
    <RestartDialog onClose={() => setOpen(false)} />
  ) : (
    <Button autoFocus onClick={() => setOpen(true)}>
      Reopen dialog
    </Button>
  );
}

const meta = { title: 'Components/RestartDialog', render: () => <Preview /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const live = [session({ title: 'Retry failed restores' })];
const status = { safe: true, live, midTurn: [], needsReopen: [] };

export const Safe: Story = {
  parameters: { bridge: { handlers: { 'restart.status': () => status } } },
};

export const Busy: Story = {
  parameters: {
    bridge: { handlers: { 'restart.status': () => ({ ...status, safe: false, midTurn: live }) } },
  },
};

export const Reopen: Story = {
  parameters: {
    bridge: {
      handlers: {
        'restart.status': () => ({ ...status, live: [], needsReopen: live }),
        'sessions.reopenAll': () => 1,
      },
    },
  },
};
