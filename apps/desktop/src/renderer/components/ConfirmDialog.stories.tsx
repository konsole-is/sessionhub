import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState, type ReactNode } from 'react';
import { ArchiveDialog } from '../features/session/SessionHeader.tsx';
import { ClearEndedDialog } from '../features/sidebar/ClearEndedDialog.tsx';
import { session } from '../stories/fixtures.ts';
import { Button } from './Button.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const meta = {
  title: 'Components/ConfirmDialog',
  parameters: {
    bridge: {
      handlers: {
        'sessions.archive': () => null,
        'sessions.archiveEnded': () => 3,
      },
    },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Preview({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div style={{ display: 'grid', height: '100vh', placeItems: 'center' }}>
      {open ? (
        children(() => setOpen(false))
      ) : (
        <Button autoFocus onClick={() => setOpen(true)}>
          Reopen dialog
        </Button>
      )}
    </div>
  );
}

function archive(runningBelow: number) {
  return (
    <Preview>
      {(close) => (
        <ArchiveDialog
          session={session({ title: 'Retry failed restores', state: 'working' })}
          active
          childCount={runningBelow}
          runningBelow={runningBelow}
          onClose={close}
        />
      )}
    </Preview>
  );
}

export const Archive: Story = { render: () => archive(0) };

export const RunningSessions: Story = { render: () => archive(2) };

export const ClearEnded: Story = {
  render: () => (
    <Preview>
      {(close) => <ClearEndedDialog sessionIds={['s1', 's2', 's3']} onClose={close} />}
    </Preview>
  ),
};

export const OpenInEditor: Story = {
  render: () => (
    <Preview>
      {(close) => (
        <ConfirmDialog
          title="Open src/renderer/components/Dialog.tsx in your editor?"
          icon="external"
          confirm="Open"
          variant="primary"
          busy={false}
          error={null}
          onClose={close}
          onConfirm={close}
        />
      )}
    </Preview>
  ),
};
