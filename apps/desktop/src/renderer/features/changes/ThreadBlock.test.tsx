import { render, screen } from '@testing-library/react';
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
  postedToGithub: false,
  fromTranscript: false,
});

const review = (messages: Message[]) =>
  thread({
    github: { prUrl: 'https://github.com/acme/app/pull/2', threadId: 'T1', outdated: false },
    messages,
  });

describe('ThreadBlock', () => {
  it('asks for a first reply to a review thread from a daemon that sends no firstReply', () => {
    const { rerender } = render(<ThreadBlock thread={review([message(1, 'github')])} />);
    expect(
      screen.getByRole('textbox', { name: 'Ask the session about this review comment' }),
    ).toBeInTheDocument();
    rerender(<ThreadBlock thread={review([message(1, 'github'), message(2, 'you')])} />);
    expect(screen.getByRole('textbox', { name: 'Reply to the session' })).toBeInTheDocument();
  });
});
