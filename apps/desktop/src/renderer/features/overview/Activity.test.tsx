import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Activity as Entry } from '@sessionhub/protocol';
import { Activity } from './Activity.tsx';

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

  it('shows the entries of an older daemon, which have no kind', () => {
    const { kind: _, ...old } = entry({ id: 1, text: 'You asked: Fix it' });
    render(<Activity sessionId="s1" activity={[old]} />);
    expect(texts()).toEqual(['You asked: Fix it']);
  });
});
