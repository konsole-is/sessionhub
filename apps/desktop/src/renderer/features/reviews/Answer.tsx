import { useState } from 'react';
import type { ReviewReplyTarget, ThreadAbout } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ReplySides } from '../../components/chat/ReplySides.tsx';
import { useRestartHint } from '../restart/hint.ts';
import { discuss, DiscussionMessages } from './Discussion.tsx';
import { discussionOf } from './review.ts';
import { useReviewState } from './reviewState.ts';
import styles from './Discussion.module.css';

export const PUBLIC_HINT = 'Everyone on the pull request can see this. It goes out at once.';

/**
 * Answers something on GitHub: with a private question to the agent, or with a reply that goes
 * out at once. It opens on the private side.
 */
export function Answer({
  about,
  target,
  onOpen,
}: {
  about: ThreadAbout;
  target: ReviewReplyTarget;
  onOpen?: () => void;
}) {
  const { view, agent } = useReviewState();
  const restartHint = useRestartHint();
  const [open, setOpen] = useState(false);
  // Closed after the first use, the fields stay in the page with their texts.
  const [used, setUsed] = useState(false);
  const thread = discussionOf(view, about);
  const lastAnswer = thread?.messages.findLast(({ author }) => author === 'agent')?.id ?? 0;
  // The last answer of the agent when the owner went to the public side.
  const [leftAt, setLeftAt] = useState<number | null>(null);
  const side = leftAt === null ? 'private' : 'public';
  const count = thread?.messages.length ?? 0;
  return (
    <>
      <div className={styles.answerButton}>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          onClick={() => {
            if (!open) onOpen?.();
            setOpen(!open);
            setUsed(true);
          }}
        >
          Reply or discuss{count > 0 && ` (${count})`}
        </Button>
      </div>
      {used && (
        <div className={styles.discussion} hidden={!open}>
          {view.host ? (
            <ReplySides
              agent={agent}
              hostName="GitHub"
              side={side}
              onSide={(next) => {
                if (next !== side) setLeftAt(next === 'public' ? lastAnswer : null);
              }}
              notice={leftAt !== null && lastAnswer > leftAt ? 'New reply' : ''}
            >
              <div className={styles.side} hidden={side !== 'private'}>
                <DiscussionMessages thread={thread} />
                <Composer
                  autoFocus
                  active={open && side === 'private'}
                  placeholder={`Ask ${agent} about this`}
                  hint={`Only you and ${agent} can see this.`}
                  onSend={(body) => discuss(view, about, body)}
                />
              </div>
              <div className={styles.side} hidden={side !== 'public'}>
                <Composer
                  active={open && side === 'public'}
                  placeholder="Reply on GitHub"
                  sendLabel="Post"
                  hint={PUBLIC_HINT}
                  onSend={(body) =>
                    request('reviews.reply', { sessionId: view.sessionId, target, body })
                  }
                />
              </div>
            </ReplySides>
          ) : (
            <p className={styles.dim}>
              This version of the daemon cannot answer from here. {restartHint}
            </p>
          )}
        </div>
      )}
    </>
  );
}
