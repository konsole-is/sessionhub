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
});
