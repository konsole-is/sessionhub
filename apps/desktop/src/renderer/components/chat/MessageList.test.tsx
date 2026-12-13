import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@sessionhub/protocol';
import { MessageList } from './MessageList.tsx';

const message = (id: number, author: Message['author'], patch: Partial<Message> = {}): Message => ({
  id,
  threadId: 1,
  author,
  authorName: author === 'agent' ? 'Claude' : author === 'github' ? 'octocat' : 'You',
  body: `message ${id}`,
  at: 0,
  postedToGithub: false,
  fromTranscript: false,
  ...patch,
});

describe('MessageList', () => {
  it('names each sender and marks who wrote each message', () => {
    render(
      <MessageList messages={[message(1, 'github'), message(2, 'you'), message(3, 'agent')]} />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => item.dataset.author)).toEqual(['github', 'you', 'agent']);
    expect(within(items[0]!).getByText('octocat')).toBeInTheDocument();
    expect(within(items[1]!).getByText('You')).toBeInTheDocument();
    expect(within(items[2]!).getByText('Claude')).toBeInTheDocument();
  });

  it('offers to post only the messages of the session that are not on GitHub yet', async () => {
    const onPost = vi.fn();
    const messages = [
      message(1, 'github'),
      message(2, 'agent'),
      message(3, 'you', { postedToGithub: true }),
    ];
    render(<MessageList messages={messages} onPostToGithub={onPost} />);
    const buttons = screen.getAllByRole('button', { name: 'Post to GitHub' });
    expect(buttons).toHaveLength(1);
    await userEvent.setup().click(buttons[0]!);
    expect(onPost).toHaveBeenCalledWith(messages[1]);
  });

  it('offers no posting outside a GitHub thread', () => {
    render(<MessageList messages={[message(1, 'agent')]} />);
    expect(screen.queryByRole('button', { name: 'Post to GitHub' })).not.toBeInTheDocument();
  });
});
