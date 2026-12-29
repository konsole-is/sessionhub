import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import {
  change,
  changeFile,
  changesView,
  diffFile,
  thread,
  workspace,
} from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { reviewView } from '../../test/reviews.ts';
import { ReviewView } from '../reviews/ReviewView.tsx';
import { ChangesView } from './ChangesView.tsx';
import { CodeView } from './CodeView.tsx';
import { fileRows } from './rows.ts';

const content = Array.from({ length: 1200 }, (_, index) => `const value${index + 1} = 42;`).join(
  '\n',
);
const file = changeFile({ path: 'large.ts' });
const changed = workspace({
  changes: [change([file])],
  diff: [
    diffFile({
      path: file.path,
      hunks: [
        {
          context: '',
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 1200,
          lines: content
            .split('\n')
            .map((text, index) => ({ kind: 'add', oldNo: null, newNo: index + 1, text })),
        },
      ],
    }),
  ],
});
const show = (visible = true) => <ChangesView sessionId="s1" focus={null} visible={visible} />;
const setup = () => {
  installBridge({
    'changes.get': () => changesView({ workspaces: [changed] }),
    'files.read': () => ({ content }),
  });
  return renderWithQueries(show());
};
const line = (number: number) =>
  document.querySelector<HTMLButtonElement>(`[aria-label="Select line ${number}"]`);
const rendered = () => document.querySelectorAll('[data-line-button]').length;
const highlights = () => document.querySelectorAll('tr[data-line] td:last-child span').length;

// jsdom does not lay out the table. Give each line its normal 20px height.
function scrollToMiddle(scroller: HTMLElement) {
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 400));
  vi.spyOn(HTMLTableRowElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLTableRowElement,
  ) {
    const row = Number(this.textContent?.match(/value(\d+)/)?.[1]);
    return new DOMRect(0, (row - 1) * 20 - scroller.scrollTop, 800, 20);
  });
  fireEvent.scroll(scroller, { target: { scrollTop: 14000 } });
}

describe('large code views', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps offscreen diff text searchable with a bounded number of interactive lines and token spans', async () => {
    setup();
    await waitFor(() => expect(highlights()).toBeGreaterThan(0), { timeout: 10000 });
    expect(document.querySelector('[data-main-scroller] table')).toHaveTextContent(
      'const value1178 = 42;',
    );
    expect(rendered()).toBeLessThan(300);
    expect(highlights()).toBeLessThan(2400);
  });

  it('moves the controls on scroll without dropping text selected in the previous window', async () => {
    setup();
    await waitFor(() => expect(highlights()).toBeGreaterThan(0), { timeout: 10000 });
    const table = document.querySelector('[data-main-scroller] table')!;
    const scroller = table.closest<HTMLElement>('[data-main-scroller]')!;
    const selection = document.getSelection()!;
    const cell = line(25)!.closest('tr')!.lastElementChild!;
    selection.selectAllChildren(cell);
    scrollToMiddle(scroller);
    expect(line(701)).toBeInTheDocument();
    expect(line(84)).toBeNull();
    expect(selection.toString()).toBe('const value25 = 42;');
    selection.removeAllRanges();
    fireEvent(document, new Event('selectionchange'));
    expect(line(25)).toBeNull();
  });

  it('preserves a native find match when the distant lines gain their controls', async () => {
    setup();
    await waitFor(() => expect(highlights()).toBeGreaterThan(0), { timeout: 10000 });
    const table = document.querySelector('[data-main-scroller] table')!;
    const scroller = table.closest<HTMLElement>('[data-main-scroller]')!;
    const text = Array.from(table.querySelectorAll('td')).find((cell) =>
      cell.textContent?.includes('value719'),
    )!.firstChild!;
    const start = text.textContent!.indexOf('value719');
    const selection = document.getSelection()!;
    selection.setBaseAndExtent(text, start, text, start + 8);
    scrollToMiddle(scroller);
    expect(line(719)).toBeInTheDocument();
    expect(selection.toString()).toBe('value719');
  });

  it('moves through the whole file by keyboard and extends a comment across windows', async () => {
    setup();
    await screen.findByText('Whole file');
    const user = userEvent.setup();
    await user.click(screen.getByText('Whole file'));
    act(() => line(1)!.focus());
    await user.keyboard('{Enter}{End}');
    expect(line(1200)).toHaveFocus();
    await user.keyboard('{PageUp}{ArrowDown}{Shift>}{Enter}{/Shift}');
    expect(line(1181)).toHaveFocus();
    expect(line(1181)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: /on lines 1-1181/ })).toBeInTheDocument();
    await user.keyboard('{Home}');
    expect(line(1)).toHaveFocus();
    expect(line(1)).toHaveAttribute('aria-pressed', 'true');
    expect(rendered()).toBeLessThan(300);
  });

  it('centers a distant requested line without switching away from its diff', async () => {
    const scroll = vi.fn();
    const previous = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;

    const { rerender } = setup();
    rerender(<ChangesView sessionId="s1" focus={{ path: file.path, line: 1137, nonce: 1 }} />);
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    Element.prototype.scrollIntoView = previous;
    expect(scroll.mock.contexts[0]).toHaveAttribute('data-line', '1137');
    expect(screen.getByText('Diff')).toHaveAttribute('aria-pressed', 'true');
    expect(rendered()).toBeLessThan(300);
  });

  it('drops hidden code and restores the review selection, scroll position and both drafts', async () => {
    installBridge({
      'reviews.get': () =>
        reviewView({
          workspace: changed,
          threads: [thread({ path: file.path, fromLine: 1089, toLine: 1089 })],
        }),
      'reviews.readFile': () => ({ content }),
    });
    const review = (visible: boolean) => (
      <ReviewView sessionId="s1" agent="Claude" visible={visible} />
    );
    const { rerender } = renderWithQueries(review(true));
    const reply = await screen.findByRole('textbox', { name: 'Reply to the session' });
    fireEvent.change(reply, { target: { value: 'Reply in progress' } });
    fireEvent.click(line(6)!);
    const form = screen.getByRole('textbox', { name: /line 6$/ }).closest('tr')!;
    fireEvent.click(within(form).getByRole('tab', { name: 'Claude · Private' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask Claude about line 6' }), {
      target: { value: 'Check this' },
    });
    const scroller = document.querySelector<HTMLElement>('[data-main-scroller]')!;
    fireEvent.scroll(scroller, { target: { scrollTop: 340 } });
    rerender(review(false));
    expect(rendered()).toBe(0);
    expect(highlights()).toBe(0);
    expect(document.querySelector('[data-main-scroller] table')).not.toHaveTextContent(
      'const value1178 = 42;',
    );
    scroller.scrollTop = 0;
    rerender(review(true));
    expect(scroller.scrollTop).toBe(340);
    expect(line(6)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: 'Ask Claude about line 6' })).toHaveValue(
      'Check this',
    );
    expect(screen.getByRole('textbox', { name: 'Reply to the session' })).toHaveValue(
      'Reply in progress',
    );
  });

  it('releases unobserved file contents after leaving the view', async () => {
    const { client, unmount } = setup();
    await waitFor(() =>
      expect(client.getQueriesData({ queryKey: keys.allFiles })[0]?.[1]).toBe(content),
    );
    unmount();
    await waitFor(() => expect(client.getQueriesData({ queryKey: keys.allFiles }).length).toBe(0));
  });

  it('keeps distant notes and drafts without loading their line buttons or syntax spans', async () => {
    const lines = Array.from({ length: 6400 }, (_, i) => `const value${i + 1} = 42;`);
    const notes = Array.from({ length: 100 }, (_, i) => ({
      line: 64 * (i + 1),
      text: `Test ${i + 1}`,
    }));
    renderWithQueries(
      <div data-main-scroller>
        <CodeView
          rows={fileRows(lines)}
          source={{ content: lines.join('\n'), path: file.path }}
          notes={notes}
          threads={[thread({ fromLine: 701, toLine: 701 })]}
          lineExtras={(line) => (line === 702 ? <span>Review detail</span> : null)}
          selection={{ from: 703, to: 703 }}
          composer={<input aria-label="New comment" />}
          focusedThread={null}
          onSelect={vi.fn()}
        />
      </div>,
    );
    await waitFor(() => expect(highlights()).toBeGreaterThan(0), { timeout: 10000 });
    expect(screen.getByText('Test 100')).toBeInTheDocument();
    expect(screen.getByText('Review detail')).toBeInTheDocument();
    expect(document.querySelector('[data-main-scroller] table')).toHaveTextContent(
      'const value6400 = 42;',
    );
    expect(rendered()).toBeLessThan(160);
    expect(highlights()).toBeLessThan(1200);
    for (const number of [701, 702, 703, 6400]) expect(line(number)).toBeNull();
    const reply = screen.getByRole('textbox', { name: 'Reply to the session' });
    const comment = screen.getByRole('textbox', { name: 'New comment' });
    fireEvent.change(reply, { target: { value: 'Reply draft' } });
    fireEvent.change(comment, { target: { value: 'New draft' } });
    scrollToMiddle(document.querySelector<HTMLElement>('[data-main-scroller]')!);
    expect(line(701)).toBeInTheDocument();
    expect(line(703)).toHaveAttribute('aria-pressed', 'true');
    expect(reply).toBeInTheDocument();
    expect(comment).toBeInTheDocument();
    expect(reply).toHaveValue('Reply draft');
    expect(comment).toHaveValue('New draft');
  });

  it('preserves a native find match in the context of a distant gap when its button mounts', () => {
    const rows = fileRows(content.split('\n'));
    rows.splice(718, 5, { kind: 'gap', from: 719, to: 723, context: 'function value719()' });
    renderWithQueries(
      <div data-main-scroller>
        <CodeView
          rows={rows}
          threads={[]}
          selection={null}
          onSelect={vi.fn()}
          onExpandGap={vi.fn()}
          composer={null}
          focusedThread={null}
        />
      </div>,
    );
    const label = screen.getByText(/function value719/);
    expect(label.closest('button')).toBeNull();
    const text = label.lastChild!;
    const start = text.textContent!.indexOf('value719');
    const selection = document.getSelection()!;
    selection.setBaseAndExtent(text, start, text, start + 8);
    scrollToMiddle(document.querySelector<HTMLElement>('[data-main-scroller]')!);
    expect(screen.getByText(/function value719/).closest('button')).toBeInTheDocument();
    expect(selection.toString()).toBe('value719');
  });
});
