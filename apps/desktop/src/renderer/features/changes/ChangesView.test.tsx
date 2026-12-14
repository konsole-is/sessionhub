import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { changesView, fileContent, thread } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ChangesView } from './ChangesView.tsx';

const frames = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe('ChangesView', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    scrollIntoView.mockReset();
  });

  it('scrolls to a requested thread once, and not again on a data update', async () => {
    const view = changesView({ threads: [thread({ id: 7 })] });
    installBridge({
      'changes.get': () => view,
      'files.read': () => ({ content: fileContent }),
    });
    const onFocusHandled = vi.fn();
    const { client } = renderWithQueries(
      <ChangesView
        sessionId="s1"
        focus={{ threadId: 7, nonce: 1 }}
        onFocusHandled={onFocusHandled}
      />,
    );
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(onFocusHandled).toHaveBeenCalled();

    const updated = { ...view, threads: [thread({ id: 7 }), thread({ id: 8, toLine: 5 })] };
    act(() => client.setQueryData(keys.changes('s1'), updated));
    await frames();
    expect(document.getElementById('thread-8')).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('scrolls to a thread that arrived while the view was hidden', async () => {
    let current = changesView();
    installBridge({
      'changes.get': () => current,
      'files.read': () => ({ content: fileContent }),
    });
    const onFocusHandled = vi.fn();
    const { client, rerender, findByRole } = renderWithQueries(
      <ChangesView sessionId="s1" focus={null} />,
    );
    await findByRole('button', { name: 'Select line 5' });
    rerender(<ChangesView sessionId="s1" focus={null} visible={false} />);
    current = changesView({ threads: [thread({ id: 7 })] });
    await act(() => client.invalidateQueries({ queryKey: ['changes'] }));
    rerender(
      <ChangesView
        sessionId="s1"
        focus={{ threadId: 7, nonce: 1 }}
        onFocusHandled={onFocusHandled}
        visible
      />,
    );
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(onFocusHandled).toHaveBeenCalled();
  });

  it('uses up a focus request when the refetch for it fails, so it does not scroll later', async () => {
    let fail = false;
    installBridge({
      'changes.get': () => {
        if (fail) throw new Error('The daemon stopped');
        return changesView();
      },
      'files.read': () => ({ content: fileContent }),
    });
    const onFocusHandled = vi.fn();
    const { client, rerender, findByRole, findByText } = renderWithQueries(
      <ChangesView sessionId="s1" focus={null} />,
    );
    await findByRole('button', { name: 'Select line 5' });
    rerender(<ChangesView sessionId="s1" focus={null} visible={false} />);
    await act(() => client.invalidateQueries({ queryKey: ['changes'] }));
    fail = true;
    rerender(
      <ChangesView
        sessionId="s1"
        focus={{ threadId: 7, nonce: 1 }}
        onFocusHandled={onFocusHandled}
        visible
      />,
    );
    await findByText('The daemon stopped');
    await waitFor(() => expect(onFocusHandled).toHaveBeenCalled());
  });

  it('scrolls to a thread once its file has loaded, not before', async () => {
    let load = (_: { content: string }) => {};
    installBridge({
      'changes.get': () => changesView({ threads: [thread({ id: 7 })] }),
      'files.read': () => new Promise((resolve) => (load = resolve)),
    });
    renderWithQueries(<ChangesView sessionId="s1" focus={{ threadId: 7, nonce: 1 }} />);
    await waitFor(() => expect(document.getElementById('thread-7')).toBeInTheDocument());
    await frames();
    expect(scrollIntoView).not.toHaveBeenCalled();
    await act(async () => load({ content: fileContent }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
  });
});
