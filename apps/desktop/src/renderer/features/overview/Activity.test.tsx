import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Activity as Entry, ActivityPage } from '@sessionhub/protocol';
import { invalidateTopic, keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { Activity, newerAlike } from './Activity.tsx';

const entry = (patch: Partial<Entry> & Pick<Entry, 'id' | 'text'>): Entry => ({
  sessionId: 's1',
  at: 1000,
  tone: 'info',
  kind: 'event',
  ...patch,
});
const entries = [
  entry({ id: 3, text: 'Added Retry plan' }),
  entry({ id: 2, text: 'Write the API', kind: 'message', sessionId: 'child' }),
  entry({ id: 1, text: 'Fix the restore', kind: 'message' }),
];
const texts = () =>
  within(screen.getByRole('list'))
    .getAllByRole('listitem')
    .map((item) => item.lastElementChild!.textContent);

describe('Activity', () => {
  beforeEach(() => localStorage.clear());

  it('shows all entries, and only the messages that the owner sent to this session on My messages', async () => {
    render(<Activity sessionId="s1" activity={entries} />);
    expect(texts()).toEqual(['Added Retry plan', 'You asked: Write the API', 'Fix the restore']);
    await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
    expect(texts()).toEqual(['Fix the restore']);
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(texts()).toHaveLength(3);
  });

  it('moves between the filters with the arrow keys, and stays at the last one', async () => {
    render(<Activity sessionId="s1" activity={entries} />);
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole('button', { name: 'All' })).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('button', { name: 'My messages' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(texts()).toEqual(['Fix the restore']);
  });

  it('keeps the filter for the next time', async () => {
    const first = render(<Activity sessionId="s1" activity={entries} />);
    await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
    first.unmount();
    render(<Activity sessionId="s1" activity={entries} />);
    expect(texts()).toEqual(['Fix the restore']);
  });

  it('says what comes here when there is nothing to show', async () => {
    render(<Activity sessionId="s1" activity={[entries[0]!]} />);
    await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
    expect(screen.getByText(/messages that you send/)).toBeInTheDocument();
  });

  it('counts the newer messages of the owner that look the same, and no others', () => {
    const ok = { text: 'ok', kind: 'message' } as const;
    const activity = [
      entry({ id: 6, ...ok }),
      entry({ id: 5, ...ok, sessionId: 'child' }),
      entry({ id: 4, text: 'ok' }),
      entry({ id: 3, text: 'Write the API', kind: 'message' }),
      entry({ id: 2, ...ok }),
      entry({ id: 1, ...ok }),
    ];
    const same = (a: string, b: string) => a === b;
    expect(activity.map((each) => newerAlike(activity, each, same))[4]).toBe(1);
    expect(newerAlike(activity, activity[5]!, same)).toBe(2);
    expect(newerAlike(activity, activity[0]!, same)).toBe(0);
  });

  it('moves between the messages to jump to with the arrow keys, and jumps with Enter', async () => {
    const jumps: number[] = [];
    const jump = {
      entryId: null,
      missing: false,
      onJump: (to: Entry) => void jumps.push(to.id),
    };
    const activity = [...entries, entry({ id: 0, text: 'Start', kind: 'message' })];
    render(<Activity sessionId="s1" activity={activity} jump={jump} />);
    const user = userEvent.setup();
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}{ArrowDown}{Enter}');
    expect(jumps).toEqual([1, 0]);
  });

  it('finds the messages of the owner in the entries of an older daemon', async () => {
    const entry = (id: number, text: string) =>
      ({ id, sessionId: 's1', at: 1000, text, tone: 'info' }) as const;
    const activity = [
      entry(3, 'You asked: Fix the restore'),
      entry(2, 'You asked: CI results: 1 result on app #4.'),
      entry(1, 'Reopened'),
    ];
    render(<Activity sessionId="s1" activity={activity} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Fix the restore')).toBeInTheDocument();
  });

  it('appends one page on Enter and keeps the boundary while the newest page refreshes', async () => {
    const user = userEvent.setup();
    const older = Promise.withResolvers<ActivityPage>();
    let head = entries.slice(0, 2);
    const { request } = installBridge({
      'activity.list': ({ before }) => (before ? older.promise : { entries: head, hasOlder: true }),
    });
    const { client, rerender } = renderWithQueries(
      <Activity sessionId="s1" activity={[]} paged visible={false} />,
    );
    expect(request).not.toHaveBeenCalled();
    rerender(<Activity sessionId="s1" activity={[]} paged />);
    const button = await screen.findByRole('button', { name: 'Show older' });
    expect(request).toHaveBeenCalledTimes(1);
    const list = screen.getByRole('list');
    list.scrollTop = 42;
    act(() => button.focus());
    await user.keyboard('{Enter}{Enter}');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith('activity.list', {
      sessionId: 's1',
      filter: 'all',
      before: { at: 1000, id: 2 },
    });
    head = [entry({ id: 4, text: 'New' }), entries[0]!];
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await screen.findByText('New');
    await act(async () => older.resolve({ entries: [entries[2]!], hasOlder: false }));
    expect(texts()).toEqual([
      'New',
      'Added Retry plan',
      'You asked: Write the API',
      'Fix the restore',
    ]);
    expect(screen.getByRole('list').scrollTop).toBe(42);
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(list).toHaveFocus();
    head = [entry({ id: 5, text: 'Another' }), head[0]!];
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await screen.findByText('Another');
    expect(texts()).toHaveLength(5);
    expect(screen.getByText('Fix the restore')).toBeVisible();
    expect(request).toHaveBeenCalledTimes(4);
  });

  it.each([true, false])(
    'keeps keyboard navigation on the last page when Show older still has focus (%s)',
    async (stay) => {
      const user = userEvent.setup();
      const older = Promise.withResolvers<ActivityPage>();
      const message = (id: number) => entry({ id, text: 'Message ' + id, kind: 'message' });
      installBridge({
        'activity.list': ({ before }) =>
          before ? older.promise : { entries: [message(3)], hasOlder: true },
      });
      renderWithQueries(
        <Activity
          sessionId="s1"
          activity={[]}
          paged
          jump={{ entryId: null, missing: false, onJump: () => {} }}
        />,
      );
      const more = await screen.findByRole('button', { name: 'Show older' });
      act(() => more.focus());
      await user.keyboard('{Enter}');
      if (!stay) await user.keyboard('{ArrowUp}');
      await act(async () => older.resolve({ entries: [message(2), message(1)], hasOlder: false }));
      expect(screen.getByRole('button', { name: stay ? /Message 2/ : /Message 3/ })).toHaveFocus();
      await user.keyboard('{ArrowDown}');
      expect(screen.getByRole('button', { name: stay ? /Message 1/ : /Message 2/ })).toHaveFocus();
    },
  );

  it('keeps one page of new arrivals and lets the owner reload entries that leave the list', async () => {
    const event = (id: number) => entry({ id, text: `Event ${id}` });
    const rows = [event(4), event(3), event(2), event(1)];
    const older = Promise.withResolvers<ActivityPage>();
    const { request } = installBridge({
      'activity.list': ({ before }) => {
        if (before?.id === 3 && rows.length === 8) return older.promise;
        const start = before ? rows.findIndex(({ id }) => id === before.id) + 1 : 0;
        return { entries: rows.slice(start, start + 2), hasOlder: start + 2 < rows.length };
      },
    });
    const { client, rerender } = renderWithQueries(<Activity sessionId="s1" activity={[]} paged />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await screen.findByText('Event 1');
    rerender(<Activity sessionId="s1" activity={[]} paged visible={false} />);
    rows.unshift(event(5));
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    expect(request).toHaveBeenCalledTimes(2);
    rerender(<Activity sessionId="s1" activity={[]} paged />);
    await screen.findByText('Event 5');
    for (const id of [6, 7, 8]) {
      rows.unshift(event(id));
      await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
      await screen.findByText(`Event ${id}`);
    }
    expect(texts()).toEqual(['Event 8', 'Event 7', 'Event 6', 'Event 5', 'Event 4', 'Event 3']);
    expect(request).toHaveBeenCalledTimes(6);
    await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
    rows.unshift(event(9));
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await screen.findByText('Event 9');
    await act(async () => older.resolve({ entries: [event(2), event(1)], hasOlder: false }));
    expect(texts().slice(-3)).toEqual(['Event 3', 'Event 2', 'Event 1']);
  });

  it('keeps the existing entries on failure and retries the same page', async () => {
    let fails = true;
    installBridge({
      'activity.list': ({ before }) => {
        if (!before) return { entries: entries.slice(0, 2), hasOlder: true };
        if (fails) throw new Error('Offline');
        return { entries: [entries[2]!], hasOlder: false };
      },
    });
    renderWithQueries(<Activity sessionId="s1" activity={[]} paged />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(texts()).toEqual(['Added Retry plan', 'You asked: Write the API']);
    fails = false;
    await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
    expect(await screen.findByText('Fix the restore')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lets the owner retry a failed first page in the selected filter', async () => {
    let fails = true;
    installBridge({
      'activity.list': ({ filter }) => {
        if (fails) throw new Error('Offline');
        return { entries: filter === 'mine' ? [entries[2]!] : entries, hasOlder: false };
      },
    });
    localStorage.setItem('sessionhub.activityFilter', 'mine');
    renderWithQueries(<Activity sessionId="s1" activity={[]} paged />);
    expect(await screen.findByRole('alert')).toBeVisible();
    fails = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Fix the restore');
    expect(texts()).toEqual(['Fix the restore']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('starts a new page after a burst instead of joining lists with a gap', async () => {
    const older = Promise.withResolvers<ActivityPage>();
    let head = entries.slice(0, 2);
    installBridge({
      'activity.list': ({ before }) => (before ? older.promise : { entries: head, hasOlder: true }),
    });
    const { client } = renderWithQueries(<Activity sessionId="s1" activity={[]} paged />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    head = [entry({ id: 8, text: 'Eight' }), entry({ id: 7, text: 'Seven' })];
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await screen.findByText('Eight');
    await act(async () => older.resolve({ entries: [entries[2]!], hasOlder: false }));
    expect(texts()).toEqual(['Eight', 'Seven']);
    expect(screen.getByRole('button', { name: 'Show older' })).toBeVisible();
  });

  it('discards a stale suffix when a delayed message arrives below the first page', async () => {
    const earlier = [entries[2]!];
    installBridge({
      'activity.list': ({ before }) =>
        before
          ? { entries: earlier.slice(), hasOlder: false }
          : { entries: entries.slice(0, 2), hasOlder: true, olderMaxId: earlier[0]!.id },
    });
    const { client } = renderWithQueries(<Activity sessionId="s1" activity={[]} paged />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await screen.findByText('Fix the restore');
    earlier.unshift({ ...entries[2]!, id: 4 });
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    expect(await screen.findAllByText('Fix the restore')).toHaveLength(2);
  });

  it('resets the page and ignores older replies when the filter or session changes', async () => {
    const older = Promise.withResolvers<ActivityPage>();
    const mine = Promise.withResolvers<ActivityPage>();
    installBridge({
      'activity.list': ({ sessionId, filter, before }) => {
        if (sessionId === 's2')
          return {
            entries: [entry({ id: 7, text: 'Another session', kind: 'message', sessionId })],
            hasOlder: false,
          };
        if (before) return filter === 'mine' ? mine.promise : older.promise;
        return { entries: [filter === 'mine' ? entries[2]! : entries[0]!], hasOlder: true };
      },
    });
    const { rerender } = renderWithQueries(<Activity sessionId="s1" activity={[]} paged />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
    await screen.findByText('Fix the restore');
    await act(async () => older.resolve({ entries: [entries[1]!], hasOlder: false }));
    expect(texts()).toEqual(['Fix the restore']);
    await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
    rerender(<Activity sessionId="s2" activity={[]} paged />);
    await screen.findByText('Another session');
    await act(async () => mine.resolve({ entries: [entries[2]!], hasOlder: false }));
    expect(texts()).toEqual(['Another session']);
  });

  it('ignores a late first page after switching away and back to the same filter', async () => {
    const pending = Promise.withResolvers<ActivityPage>();
    let first = true;
    installBridge({
      'activity.list': ({ filter }) => {
        if (filter === 'mine') return { entries: [entries[2]!], hasOlder: false };
        if (!first) return { entries, hasOlder: false };
        first = false;
        return pending.promise;
      },
    });
    renderWithQueries(<Activity sessionId="s1" activity={[]} paged />);
    await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
    await screen.findByText('Fix the restore');
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    await act(async () => pending.resolve({ entries: [entries[1]!], hasOlder: false }));
    expect(await screen.findByText('Added Retry plan')).toBeVisible();
    expect(texts()).toHaveLength(3);
  });

  it('keeps message jumps enabled after an update during the first page request', async () => {
    const old = Promise.withResolvers<ActivityPage>();
    let first = true;
    const newer = entry({ id: 4, text: 'New prompt', kind: 'message' });
    installBridge({
      'activity.list': () => {
        if (!first) return { entries: [newer, ...entries], hasOlder: false };
        first = false;
        return old.promise;
      },
    });
    const view = (latestOwnerMessageId: number) => (
      <Activity
        sessionId="s1"
        activity={[]}
        paged
        jump={{ latestOwnerMessageId, entryId: null, missing: false, onJump: () => {} }}
      />
    );
    const { client, rerender } = renderWithQueries(view(1));
    act(() => invalidateTopic(client, 'overview', 's1'));
    rerender(view(4));
    await act(async () => old.resolve({ entries, hasOlder: false }));
    expect(await screen.findByRole('button', { name: /New prompt/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Fix the restore/ })).toBeEnabled();
  });

  it('drops expired messages from expanded pages without trimming child messages or events', async () => {
    const message = (id: number) => entry({ id, text: 'Message ' + id, kind: 'message' });
    let head = [message(4), entries[0]!];
    installBridge({
      'activity.list': ({ before }) =>
        before
          ? { entries: [entries[1]!, message(1)], hasOlder: false }
          : { entries: head, hasOlder: true, retention: { message: 2, event: 1 } },
    });
    const { client } = renderWithQueries(<Activity sessionId="s1" activity={[]} paged />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await screen.findByText('Message 1');
    head = [message(5), message(4)];
    await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
    await screen.findByText('Message 5');
    expect(texts()).toEqual([
      'Message 5',
      'Message 4',
      'Added Retry plan',
      'You asked: Write the API',
    ]);
  });
});
