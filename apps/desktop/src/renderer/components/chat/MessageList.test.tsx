import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@sessionhub/protocol';
import { useQuery } from '@tanstack/react-query';
import { renderWithQueries } from '../../test/render.tsx';
import { MessageList } from './MessageList.tsx';

const message = (id: number, author: Message['author'], patch: Partial<Message> = {}): Message => ({
  id,
  threadId: 1,
  author,
  authorName: author === 'agent' ? 'Claude' : author === 'host' ? 'octocat' : 'You',
  body: `message ${id}`,
  at: 0,
  postedToHost: false,
  fromTranscript: false,
  ...patch,
});

describe('MessageList', () => {
  it('names each sender and marks who wrote each message', () => {
    render(<MessageList messages={[message(1, 'host'), message(2, 'you'), message(3, 'agent')]} />);
    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => item.dataset.author)).toEqual(['host', 'you', 'agent']);
    expect(within(items[0]!).getByText('octocat')).toBeInTheDocument();
    expect(within(items[1]!).getByText('You')).toBeInTheDocument();
    expect(within(items[2]!).getByText('Claude')).toBeInTheDocument();
  });

  it('offers to post only the messages of the session that are not on GitHub yet', async () => {
    const onPost = vi.fn(async () => {});
    const messages = [
      message(1, 'host'),
      message(2, 'agent'),
      message(3, 'you', { postedToHost: true }),
    ];
    render(<MessageList messages={messages} hostName="GitHub" onPostToHost={onPost} />);
    const buttons = screen.getAllByRole('button', { name: 'Post to GitHub' });
    expect(buttons).toHaveLength(1);
    await userEvent.setup().click(buttons[0]!);
    expect(onPost).toHaveBeenCalledWith(messages[1]);
  });

  it('offers no posting outside a GitHub thread', () => {
    render(<MessageList messages={[message(1, 'agent')]} />);
    expect(screen.queryByRole('button', { name: 'Post to GitHub' })).not.toBeInTheDocument();
  });

  it('posts a message once, also on a second click before React renders', async () => {
    let settle = () => {};
    const onPost = vi.fn(() => new Promise<void>((resolve) => (settle = resolve)));
    render(
      <MessageList messages={[message(1, 'agent')]} hostName="GitHub" onPostToHost={onPost} />,
    );
    const button = screen.getByRole('button', { name: 'Post to GitHub' });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(onPost).toHaveBeenCalledTimes(1);
    await act(async () => settle());
    // The message stays posted until the data update hides the button.
    fireEvent.click(button);
    expect(onPost).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the focus on the button while it posts', async () => {
    const onPost = vi.fn(() => new Promise<void>(() => {}));
    render(
      <MessageList messages={[message(1, 'agent')]} hostName="GitHub" onPostToHost={onPost} />,
    );
    const button = screen.getByRole('button', { name: 'Post to GitHub' });
    await userEvent.setup().click(button);
    expect(button).toHaveFocus();
    // A disabled button would lose the focus in a browser. jsdom keeps it, so check the attribute.
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
  });

  it('shows why a post failed and lets the owner try again', async () => {
    const onPost = vi.fn(async () => {
      throw new Error('GitHub refused the reply');
    });
    render(
      <MessageList messages={[message(1, 'agent')]} hostName="GitHub" onPostToHost={onPost} />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Post to GitHub' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub refused the reply');
    expect(screen.getByRole('button', { name: 'Post to GitHub' })).toBeEnabled();
  });

  it('offers the post again only when the data of the message changes and it is still not posted', async () => {
    const onPost = vi.fn(async () => {});
    // A parent that builds new message objects on each render, as a mapped list does.
    function Thread() {
      const { data = [] } = useQuery<Message[]>({
        queryKey: ['messages'],
        queryFn: () => [],
        enabled: false,
      });
      return (
        <MessageList
          messages={data.map((item) => ({ ...item }))}
          hostName="GitHub"
          onPostToHost={onPost}
        />
      );
    }
    const first = message(1, 'agent');
    const { client, rerender } = renderWithQueries(<Thread />);
    await act(async () => client.setQueryData(['messages'], [first]));
    const post = () => screen.getByRole('button', { name: 'Post to GitHub' });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Post to GitHub' }));
    expect(post()).toHaveAttribute('aria-disabled', 'true');
    rerender(<Thread />);
    expect(post()).toHaveAttribute('aria-disabled', 'true');
    await act(async () =>
      client.setQueryData(['messages'], [{ ...first, body: 'message 1, edited' }]),
    );
    await waitFor(() => expect(post()).toHaveAttribute('aria-disabled', 'false'));
  });
});
