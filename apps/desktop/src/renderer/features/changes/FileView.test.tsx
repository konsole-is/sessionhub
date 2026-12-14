import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { change, changeFile, fileContent, workspace } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { FileView } from './FileView.tsx';

const view = (reviewed = false) => (
  <FileView
    workspace={workspace()}
    change={change()}
    file={changeFile({ reviewed })}
    threads={[]}
    mode="diff"
    onModeChange={vi.fn()}
    focusedThread={null}
    onOpenTest={vi.fn()}
  />
);

const show = () =>
  renderWithQueries(
    <FileView
      workspace={workspace()}
      change={change()}
      file={changeFile()}
      threads={[]}
      mode="diff"
      onModeChange={vi.fn()}
      focusedThread={null}
      onOpenTest={vi.fn()}
    />,
  );

describe('FileView', () => {
  it('checks Reviewed at once, before the daemon reports the change', async () => {
    installBridge({
      'files.read': () => ({ content: fileContent }),
      'files.setReviewed': () => new Promise(() => {}),
    });
    show();
    const box = screen.getByRole('checkbox', { name: 'Reviewed' });
    await userEvent.setup().click(box);
    expect(box).toBeChecked();
  });

  it('unchecks Reviewed and shows why when the change fails', async () => {
    installBridge({
      'files.read': () => ({ content: fileContent }),
      'files.setReviewed': () => {
        throw new Error('The session folder is gone');
      },
    });
    show();
    const box = screen.getByRole('checkbox', { name: 'Reviewed' });
    await userEvent.setup().click(box);
    expect(await screen.findByRole('alert')).toHaveTextContent('The session folder is gone');
    expect(box).not.toBeChecked();
  });

  it('follows a later change from elsewhere after its own change landed', async () => {
    installBridge({
      'files.read': () => ({ content: fileContent }),
      'files.setReviewed': () => null,
    });
    const { rerender } = renderWithQueries(view(false));
    const box = screen.getByRole('checkbox', { name: 'Reviewed' });
    await userEvent.setup().click(box);
    rerender(view(true));
    expect(box).toBeChecked();
    rerender(view(false));
    expect(box).not.toBeChecked();
  });

  it('keeps the focus on Reviewed while the change runs', async () => {
    installBridge({
      'files.read': () => ({ content: fileContent }),
      'files.setReviewed': () => new Promise(() => {}),
    });
    renderWithQueries(view(false));
    const box = screen.getByRole('checkbox', { name: 'Reviewed' });
    await userEvent.setup().click(box);
    expect(box).toHaveFocus();
  });
});
