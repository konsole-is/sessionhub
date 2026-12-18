import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Activity as Entry } from '@sessionhub/protocol';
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
});
