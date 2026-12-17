import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import {
  change,
  changeFile,
  diffFile,
  fileContent,
  thread,
  workspace,
} from '../../test/changes.ts';
import { FileSourceContext, type FileSide, type FileSource } from '../../api/queries.ts';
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

const groupView = (files: Array<{ path: string; reviewed: boolean }>) => (
  <FileView
    workspace={workspace()}
    change={change(files.map((entry) => changeFile(entry)))}
    file={changeFile(files[0])}
    threads={[]}
    mode="diff"
    onModeChange={vi.fn()}
    focusedThread={null}
    onOpenTest={vi.fn()}
  />
);

describe('FileView group review', () => {
  const groupBox = () => screen.getByRole('checkbox', { name: /Whole group reviewed/ });

  it('shows a partly reviewed group as mixed, with how many files are reviewed', () => {
    installBridge({ 'files.read': () => ({ content: fileContent }) });
    renderWithQueries(
      groupView([
        { path: 'retry.go', reviewed: true },
        { path: 'backoff.go', reviewed: false },
        { path: 'clock.go', reviewed: false },
      ]),
    );
    expect(groupBox()).toHaveAttribute('aria-checked', 'mixed');
    expect(groupBox().closest('label')).toHaveTextContent('1 of 3');
  });

  it('marks every file of the group reviewed that is not yet, and checks the box at once', async () => {
    const calls: Array<{ path: string; reviewed: boolean }> = [];
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    installBridge({
      'files.read': () => ({ content: fileContent }),
      'files.setReviewed': async (params: { path: string; reviewed: boolean }) => {
        await gate;
        calls.push({ path: params.path, reviewed: params.reviewed });
        return null;
      },
    });
    renderWithQueries(
      groupView([
        { path: 'retry.go', reviewed: true },
        { path: 'backoff.go', reviewed: false },
        { path: 'clock.go', reviewed: false },
      ]),
    );
    await userEvent.setup().click(groupBox());
    expect(groupBox()).toBeChecked();
    open();
    await waitFor(() =>
      expect(calls).toEqual([
        { path: 'backoff.go', reviewed: true },
        { path: 'clock.go', reviewed: true },
      ]),
    );
    // The files still say not reviewed once the marks landed, as after a new base cleared them.
    await waitFor(() => expect(groupBox()).toHaveAttribute('aria-checked', 'mixed'));
  });

  it('clears every file of a fully reviewed group', async () => {
    const calls: string[] = [];
    installBridge({
      'files.read': () => ({ content: fileContent }),
      'files.setReviewed': (params: { path: string; reviewed: boolean }) => {
        calls.push(`${params.path}:${params.reviewed}`);
        return null;
      },
    });
    renderWithQueries(
      groupView([
        { path: 'retry.go', reviewed: true },
        { path: 'backoff.go', reviewed: true },
      ]),
    );
    await userEvent.setup().click(groupBox());
    expect(calls).toEqual(['retry.go:false', 'backoff.go:false']);
  });

  it('shows the old state again and why when marking the group fails', async () => {
    installBridge({
      'files.read': () => ({ content: fileContent }),
      'files.setReviewed': () => {
        throw new Error('the daemon is gone');
      },
    });
    renderWithQueries(
      groupView([
        { path: 'retry.go', reviewed: false },
        { path: 'backoff.go', reviewed: false },
      ]),
    );
    await userEvent.setup().click(groupBox());
    expect(groupBox()).not.toBeChecked();
    expect(await screen.findByText('the daemon is gone')).toBeInTheDocument();
  });

  it('has no group box for the files that main already has', () => {
    installBridge({ 'files.read': () => ({ content: fileContent }) });
    renderWithQueries(
      <FileView
        workspace={workspace()}
        change={{ ...change(), kind: 'landed' }}
        file={changeFile()}
        threads={[]}
        mode="diff"
        onModeChange={vi.fn()}
        focusedThread={null}
        onOpenTest={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('checkbox', { name: /Whole group reviewed/ }),
    ).not.toBeInTheDocument();
  });
});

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

describe('FileView with another file source', () => {
  const reviewSource = (contents: Record<string, string | null>) => {
    const reads: Array<{ path: string; side: FileSide }> = [];
    const source: FileSource = {
      name: 'test',
      readsBase: true,
      read: (_sessionId, _root, path, side) => {
        reads.push({ path, side });
        return Promise.resolve(contents[`${side}:${path}`] ?? null);
      },
    };
    return { source, reads };
  };

  it('reads the file from the source and not with files.read', async () => {
    const { request } = installBridge({});
    const { source, reads } = reviewSource({ 'head:retry.go': fileContent });
    renderWithQueries(<FileSourceContext value={source}>{view(false, 'file')}</FileSourceContext>);
    expect(await screen.findByRole('button', { name: 'Select line 30' })).toBeInTheDocument();
    expect(reads).toEqual([{ path: 'retry.go', side: 'head' }]);
    expect(request).not.toHaveBeenCalledWith('files.read', expect.anything());
  });

  it('shows the old content of a deleted file in the whole-file view', async () => {
    installBridge({});
    const { source, reads } = reviewSource({ 'base:retry.go': 'gone 1\ngone 2' });
    renderWithQueries(
      <FileSourceContext value={source}>
        <FileView
          workspace={workspace({
            diff: [diffFile({ status: 'deleted', tooLarge: true, hunks: [] })],
          })}
          change={change()}
          file={changeFile()}
          threads={[]}
          mode="file"
          onModeChange={vi.fn()}
          focusedThread={null}
          onOpenTest={vi.fn()}
        />
      </FileSourceContext>,
    );
    expect(await screen.findByText('gone 2')).toBeInTheDocument();
    expect(reads).toEqual([{ path: 'retry.go', side: 'base' }]);
  });

  it('reads nothing for a deleted file from a source without the old side', () => {
    const { request } = installBridge({ 'files.read': () => ({ content: fileContent }) });
    renderWithQueries(
      <FileView
        workspace={workspace({ diff: [diffFile({ status: 'deleted' })] })}
        change={change()}
        file={changeFile()}
        threads={[]}
        mode="diff"
        onModeChange={vi.fn()}
        focusedThread={null}
        onOpenTest={vi.fn()}
      />,
    );
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Whole file' })).toBeDisabled();
  });
});

describe('FileView slots', () => {
  const slotted = (props: Partial<Parameters<typeof FileView>[0]>) => (
    <FileView
      workspace={workspace()}
      change={change()}
      file={changeFile()}
      threads={[thread({ fromLine: 20, toLine: 20, messages: [] })]}
      mode="diff"
      onModeChange={vi.fn()}
      focusedThread={null}
      onOpenTest={vi.fn()}
      {...props}
    />
  );

  it('draws the extras of a line under its threads, and none under other lines', async () => {
    installBridge({ 'files.read': () => ({ content: fileContent }) });
    renderWithQueries(
      slotted({
        renderLineExtras: (path, line) =>
          line === 20 ? <p>{`extra on ${path}:${line}`}</p> : null,
      }),
    );
    const extra = await screen.findByText('extra on retry.go:20');
    const threadRow = document.getElementById('thread-1')!.closest('tr')!;
    const extraRow = extra.closest('tr')!;
    expect(threadRow.compareDocumentPosition(extraRow)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getAllByText(/^extra on/)).toHaveLength(1);
  });

  it('shows the line form of the slot in place of the comment field', async () => {
    installBridge({ 'files.read': () => ({ content: fileContent }) });
    renderWithQueries(
      slotted({
        renderLineForm: (path, range, close) => (
          <button type="button" onClick={close}>
            {`form on ${path} ${range.from}-${range.to}`}
          </button>
        ),
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    expect(screen.queryByRole('textbox', { name: /on line 5/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'form on retry.go 5-5' }));
    expect(screen.queryByRole('button', { name: /form on/ })).not.toBeInTheDocument();
  });
});
