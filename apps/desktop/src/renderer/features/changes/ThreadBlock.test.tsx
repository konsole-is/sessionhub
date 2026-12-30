import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Message } from '@sessionhub/protocol';
import { thread } from '../../test/changes.ts';
import { ThreadBlock } from './ThreadBlock.tsx';

const message = (id: number, author: Message['author']): Message => ({
  id,
  threadId: 1,
  author,
  authorName: author,
  body: `Message ${id}`,
  at: id,
  postedToHost: false,
  fromTranscript: false,
});

const review = (messages: Message[]) =>
  thread({
    host: {
      host: 'github',
      hostName: 'GitHub',
      prUrl: 'https://github.com/acme/app/pull/2',
      threadId: 'T1',
      outdated: false,
    },
    messages,
  });

describe('ThreadBlock', () => {
  it('groups the discussion and actions by review source and line for screen readers', () => {
    render(<ThreadBlock thread={review([message(1, 'host')])} />);
    const discussion = within(screen.getByRole('region', { name: /GitHub review.*Line 20/ }));
    expect(discussion.getByText('Message 1')).toBeInTheDocument();
    expect(discussion.getByRole('button', { name: 'Resolve on GitHub' })).toBeInTheDocument();
    expect(discussion.getByRole('textbox')).toBeInTheDocument();
  });

  it('asks for a first reply to a review thread from a daemon that sends no firstReply', () => {
    const { rerender } = render(<ThreadBlock thread={review([message(1, 'host')])} />);
    expect(
      screen.getByRole('textbox', { name: 'Ask the session about this review comment' }),
    ).toBeInTheDocument();
    rerender(<ThreadBlock thread={review([message(1, 'host'), message(2, 'you')])} />);
    expect(screen.getByRole('textbox', { name: 'Reply to the session' })).toBeInTheDocument();
  });

  describe('the hint that a reply is coming', () => {
    const waiting = () => screen.queryByRole('status', { name: "Waiting for the session's reply" });

    it("shows while the owner's message is the newest of an open thread", () => {
      render(<ThreadBlock thread={thread({ messages: [message(1, 'you')] })} />);
      expect(waiting()).toBeInTheDocument();
    });

    it('goes away when the session replies', () => {
      render(
        <ThreadBlock thread={thread({ messages: [message(1, 'you'), message(2, 'agent')] })} />,
      );
      expect(waiting()).not.toBeInTheDocument();
    });

    it('keeps waiting when a follow-up has the same timestamp as the previous reply', () => {
      const messages = [message(1, 'you'), message(2, 'agent'), { ...message(3, 'you'), at: 2 }];
      render(<ThreadBlock thread={thread({ messages })} />);
      expect(waiting()).toBeVisible();
    });

    it('keeps waiting for a private answer across a public reply', () => {
      const discussion = (pending: boolean) =>
        review([
          { ...message(1, 'you'), privateReplyPending: pending },
          { ...message(2, 'agent'), postedToHost: true },
        ]);
      const { rerender } = render(<ThreadBlock thread={discussion(true)} />);
      expect(waiting()).toBeVisible();
      rerender(<ThreadBlock thread={discussion(false)} />);
      expect(waiting()).not.toBeInTheDocument();
    });

    it('keeps waiting for a public fix after a private answer', () => {
      const messages = [
        message(1, 'you'),
        { ...message(2, 'you'), privateReplyPending: false },
        { ...message(3, 'agent'), privateReplyPending: false },
      ];
      const { rerender } = render(<ThreadBlock thread={review(messages)} />);
      expect(waiting()).toBeVisible();
      rerender(<ThreadBlock thread={review([...messages, message(4, 'agent')])} />);
      expect(waiting()).toBeNull();
    });

    it('shows a pending private reply when the owner expands a resolved review', () => {
      const resolved = review([
        { ...message(1, 'you'), privateReplyPending: true },
        { ...message(2, 'agent'), postedToHost: true },
      ]);
      render(<ThreadBlock thread={{ ...resolved, resolved: true }} />);
      fireEvent.click(screen.getByRole('button', { expanded: false }));
      expect(waiting()).toBeVisible();
    });

    it('does not show on a resolved thread', () => {
      render(<ThreadBlock thread={thread({ messages: [message(1, 'you')], resolved: true })} />);
      expect(waiting()).not.toBeInTheDocument();
    });

    it("does not show while a reviewer's comment waits for the owner", () => {
      render(<ThreadBlock thread={review([message(1, 'host')])} />);
      expect(waiting()).not.toBeInTheDocument();
    });
  });

  describe('a resolved thread', () => {
    const messages = [message(1, 'you'), message(2, 'agent')];
    const shown = () => screen.queryByText('Message 2') !== null;
    const replyBox = () => screen.queryByRole('textbox', { name: 'Reply to the session' });

    it('shows collapsed, without its messages and the reply box', () => {
      render(<ThreadBlock thread={thread({ messages, resolved: true })} />);
      expect(shown()).toBe(false);
      expect(replyBox()).not.toBeInTheDocument();
      expect(screen.getByText('resolved')).toBeInTheDocument();
    });

    it('expands on a click, and collapses on the next click', () => {
      render(<ThreadBlock thread={thread({ messages, resolved: true })} />);
      fireEvent.click(screen.getByRole('button', { expanded: false }));
      expect(shown()).toBe(true);
      expect(replyBox()).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reopen' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { expanded: true }));
      expect(shown()).toBe(false);
    });

    it('collapses when it is resolved, and expands when it is reopened', () => {
      const { rerender } = render(<ThreadBlock thread={thread({ messages })} />);
      expect(shown()).toBe(true);
      rerender(<ThreadBlock thread={thread({ messages, resolved: true })} />);
      expect(shown()).toBe(false);
      rerender(<ThreadBlock thread={thread({ messages, resolved: false })} />);
      expect(shown()).toBe(true);
    });

    it('expands when the view moves the focus to it', () => {
      const { rerender } = render(<ThreadBlock thread={thread({ messages, resolved: true })} />);
      rerender(<ThreadBlock thread={thread({ messages, resolved: true })} focused />);
      expect(shown()).toBe(true);
    });
  });

  it('shows an open thread with its messages and no collapse button', () => {
    render(<ThreadBlock thread={thread({ messages: [message(1, 'you'), message(2, 'agent')] })} />);
    expect(screen.getByText('Message 2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { expanded: false })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { expanded: true })).not.toBeInTheDocument();
  });
});
