import { useState } from 'react';
import type { ReviewReplyTarget, ThreadAbout } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { Composer } from '../../components/chat/Composer.tsx';
import { ReplySides } from '../../components/chat/ReplySides.tsx';
import conversation from '../git/Conversation.module.css';
import git from '../git/Git.module.css';
import { useRestartHint } from '../restart/hint.ts';
import { discuss, DiscussionMessages } from './Discussion.tsx';
import { discussionOf } from './review.ts';
import { useReviewState } from './reviewState.ts';
import styles from './Concerns.module.css';

export const PUBLIC_HINT = 'Everyone on the pull request can see this. It goes out at once.';

/**
 * Answers something on GitHub: with a private question to the agent, or with a reply that goes
 * out at once. It starts on the private side.
 */
export function Answer({
  about,
  target,
  onPost,
}: {
  about: ThreadAbout;
  target: ReviewReplyTarget;
  /** Called when the owner posts, before the reply goes out. */
  onPost?: (() => void) | undefined;
}) {
  const { view, agent } = useReviewState();
  const restartHint = useRestartHint();
  const thread = discussionOf(view, about);
  const lastAnswer = thread?.messages.findLast(({ author }) => author === 'agent')?.id ?? 0;
  // The last answer of the agent when the owner went to the public side.
  const [leftAt, setLeftAt] = useState<number | null>(null);
  const side = leftAt === null ? 'private' : 'public';
  if (!view.host)
    return (
      <p className={styles.dim}>
        This version of the daemon cannot answer from here. {restartHint}
      </p>
    );
  return (
    <ReplySides
      agent={agent}
      hostName="GitHub"
      side={side}
      onSide={(next) => {
        if (next !== side) setLeftAt(next === 'public' ? lastAnswer : null);
      }}
      notice={leftAt !== null && lastAnswer > leftAt ? 'New reply' : ''}
      className={conversation.sides}
      panelClassName={conversation.composer}
    >
      <div className={git.chatBody} hidden={side !== 'private'}>
        <DiscussionMessages thread={thread} />
        <Composer
          active={side === 'private'}
          placeholder={`Ask ${agent} about this`}
          hint={`Only you and ${agent} can see this.`}
          onSend={(body) => discuss(view, about, body)}
        />
      </div>
      <div className={git.chatBody} hidden={side !== 'public'}>
        <Composer
          active={side === 'public'}
          placeholder="Reply on GitHub"
          sendLabel="Post"
          hint={PUBLIC_HINT}
          onSend={(body) => {
            onPost?.();
            return request('reviews.reply', { sessionId: view.sessionId, target, body });
          }}
        />
      </div>
    </ReplySides>
  );
}
