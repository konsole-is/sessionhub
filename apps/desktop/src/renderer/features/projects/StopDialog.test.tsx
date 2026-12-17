import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PendingPlanChange } from '@sessionhub/protocol';
import { pendingChange, touch } from '../../test/fixtures.ts';
import { StopDialog } from './StopDialog.tsx';

const show = (pending: PendingPlanChange = pendingChange()) => {
  const props = { onConfirm: vi.fn(), onDrop: vi.fn(), onClose: vi.fn() };
  render(
    <StopDialog
      pending={pending}
      changes={['Remove the step "Export command"']}
      busy={false}
      error={null}
      {...props}
    />,
  );
  return { ...props, user: userEvent.setup() };
};

describe('StopDialog', () => {
  it('shows one line for each touched step, as the agent reads it', () => {
    show(
      pendingChange({
        touches: [
          touch(),
          touch({
            stepId: 'st2',
            stepTitle: 'Import',
            sessionTitle: 'Import (Ana)',
            state: 'next',
            phasesDone: 0,
            phasesTotal: 1,
          }),
        ],
      }),
    );
    expect(
      screen.getByText(
        'Step "Export command" is held by Export (Sam). It is doing: 2 of 3 phases done.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Step "Import" is held by Import (Ana). It is next: 0 of 1 phases done.'),
    ).toBeInTheDocument();
  });

  it('names what the change does', () => {
    show();
    expect(screen.getByText('Remove the step "Export command"')).toBeInTheDocument();
  });

  it('shows the reason that the agent gave', () => {
    show(pendingChange({ reason: 'The export moves to the next release', requestedBy: 's1' }));
    expect(screen.getByText('The export moves to the next release')).toBeInTheDocument();
  });

  it('confirms only with a reason, and sends the reason without outer spaces', async () => {
    const { onConfirm, user } = show();
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    await user.click(confirm);
    await user.type(screen.getByRole('textbox', { name: 'Reason' }), '   ');
    await user.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    await user.type(screen.getByRole('textbox', { name: 'Reason' }), 'Scope cut ');
    expect(confirm).toHaveAttribute('aria-disabled', 'false');
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith('Scope cut');
  });

  it('drops the change without a reason', async () => {
    const { onDrop, user } = show();
    await user.click(screen.getByRole('button', { name: 'Drop' }));
    expect(onDrop).toHaveBeenCalled();
  });
});
