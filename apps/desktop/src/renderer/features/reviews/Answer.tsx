import { useState } from 'react';
import type { ReviewConcern, ReviewReplyTarget, ThreadAbout } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { Composer } from '../../components/chat/Composer.tsx';
import { ReplySides } from '../../components/chat/ReplySides.tsx';
import { ReplyStatus } from '../../components/chat/ReplyStatus.tsx';
import conversation from '../git/Conversation.module.css';
import git from '../git/Git.module.css';
import { useRestartHint } from '../restart/hint.ts';
import { discuss, DiscussionMessages } from './Discussion.tsx';
import { findingMessage, SuggestedReply } from './Finding.tsx';
import { discussionOf } from './review.ts';
import { useReviewState } from './reviewState.ts';
import styles from './Concerns.module.css';

export const PUBLIC_HINT = 'Everyone on the pull request can see this. It goes out at once.';
const POINT_HINT =
  'GitHub has no thread for a comment on the whole pull request, so this goes out as a new comment that quotes you.';

/**
 * Answers something on GitHub: with a private question to the agent, or with a reply that goes
 * out at once. It starts on the private side.
 */
export function Answer({
  about,
  target,
  concern,
  onPost,
}: {
  about: ThreadAbout;
  target: ReviewReplyTarget;
  /** The concern of the owner that this answers, with what the agent found about it. */
  concern?: ReviewConcern | undefined;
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
  const [text, setText] = useState('');
  const suggested = concern?.suggestedReply;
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
        <DiscussionMessages
          thread={thread}
          finding={concern ? findingMessage(concern, agent) : null}
        />
        {concern?.checking && <ReplyStatus>{`${agent} is checking what changed`}</ReplyStatus>}
        {suggested && (
          <SuggestedReply
            reply={suggested}
            target={target}
            onPost={onPost}
            onEdit={() => {
              setText(text.trim() ? `${text}\n\n${suggested}` : suggested);
              setLeftAt(lastAnswer);
            }}
          />
        )}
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
          value={text}
          onChange={setText}
          placeholder="Reply on GitHub"
          sendLabel="Post"
          hint={target.kind === 'point' ? POINT_HINT : PUBLIC_HINT}
          onSend={(body) => {
            onPost?.();
            return request('reviews.reply', { sessionId: view.sessionId, target, body });
          }}
        />
      </div>
    </ReplySides>
  );
}
