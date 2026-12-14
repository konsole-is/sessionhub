import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { change, changeFile, diffFile, fileContent, workspace } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { FileView } from './FileView.tsx';

const view = (reviewed = false, mode: 'diff' | 'file' = 'diff') => (
  <FileView
    workspace={workspace()}
    change={change()}
    file={changeFile({ reviewed })}
    threads={[]}
    mode={mode}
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

  it('keeps a draft on a line that the diff folds when the view goes back to the diff', async () => {
    installBridge({ 'files.read': () => ({ content: fileContent }) });
    const { rerender } = renderWithQueries(view(false, 'file'));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 12' }));
    await user.type(screen.getByRole('textbox', { name: /on line 12/ }), 'Why twelve?');
    rerender(view(false, 'diff'));
    expect(screen.getByRole('textbox', { name: /on line 12/ })).toHaveValue('Why twelve?');
  });

  it('says that a change is too large to show instead of showing an empty diff', async () => {
    installBridge({ 'files.read': () => ({ content: fileContent }) });
    renderWithQueries(
      <FileView
        workspace={workspace({ diff: [diffFile({ tooLarge: true, hunks: [] })] })}
        change={change()}
        file={changeFile()}
        threads={[]}
        mode="diff"
        onModeChange={vi.fn()}
        focusedThread={null}
        onOpenTest={vi.fn()}
      />,
    );
    expect(await screen.findByText('This change is too large to show.')).toBeInTheDocument();
  });

  it('opens no gap for a selection across hunks', async () => {
    installBridge({ 'files.read': () => ({ content: fileContent }) });
    renderWithQueries(view());
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('button', { name: 'Select line 20' }));
    await user.keyboard('{/Shift}');
    expect(screen.getByRole('textbox', { name: /lines 5/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select line 12' })).not.toBeInTheDocument();
  });
});
