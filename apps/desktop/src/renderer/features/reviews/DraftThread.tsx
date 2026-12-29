import { useState, type ComponentProps, type ReactNode, type Ref } from 'react';
import type { ThreadAbout } from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import changes from '../changes/Changes.module.css';
import { Discussion } from './Discussion.tsx';
import { chatName } from './keptTexts.ts';
import { discussionOf } from './review.ts';
import { useReviewState } from './reviewState.ts';
import styles from './WriteReview.module.css';

/**
 * A text of the review in progress as the block of a thread in Changes, with its decisions and
 * the private chat about it. The chat is open for a suggestion, and once it has a message.
 */
export function DraftThread({
  root,
  id,
  name,
  icon,
  state,
  place,
  outdated = false,
  about,
  updated,
  error,
  text,
  buttons,
  children,
}: {
  root: Ref<HTMLElement>;
  id?: string;
  name: string;
  icon: ComponentProps<typeof Icon>['name'];
  /** A suggestion to decide, a text that goes out, or one that the owner took out. */
  state: 'suggested' | 'in' | 'out';
  place?: string | undefined;
  outdated?: boolean;
  /** What the private chat is about. Absent when the owner cannot discuss the text. */
  about?: ThreadAbout;
  /** True while the text is an update that the agent made after the chat. */
  updated: boolean;
  error: string | null;
  text: string;
  buttons: ReactNode;
  children: ReactNode;
}) {
  const { view, agent, texts } = useReviewState();
  const [restored] = useState(
    () => about?.kind === 'comment' && !!texts?.names.has(chatName(about.id)),
  );
  const [asked, setAsked] = useState(restored);
  const suggested = state === 'suggested';
  const talks = suggested || (!!about && !!discussionOf(view, about)?.messages.length);
  const canDiscuss = !!about && !!view.discussions;
  const out = state === 'out';
  return (
    <section
      ref={root}
      id={id}
      className={`${changes.thread} ${outdated || out ? styles.quiet : ''}`}
      data-collapsed={out}
      data-comment-kind={suggested ? 'suggestion' : out ? undefined : 'review'}
      role="group"
      aria-label={name}
      data-part
      data-part-self
      tabIndex={-1}
    >
      <div className={changes.threadHeader}>
        <span className={changes.threadKind}>
          <Icon name={icon} size={15} />
          {suggested ? `${agent} suggests` : out ? 'Left out of your review' : 'In your review'}
        </span>
        {place && <span>· {place}</span>}
        {outdated ? (
          <Badge tone="attention">Outdated: the code changed</Badge>
        ) : (
          !out && <span>· {suggested ? 'to decide' : 'goes out when you submit'}</span>
        )}
        {out && <span className={styles.leftOut}>{text}</span>}
        <span className={styles.end}>
          {canDiscuss && !talks && !out && (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={asked}
              onClick={() => setAsked(!asked)}
            >
              Discuss
            </Button>
          )}
          {buttons}
        </span>
      </div>
      <ErrorText error={error} />
      <div className={`${changes.threadDetail} ${styles.detail}`} hidden={out}>
        {!out && children}
        {canDiscuss && (
          <Discussion
            about={about}
            open={talks || asked}
            autoFocus={asked && !restored}
            updated={updated}
            {...(!talks && { onClose: () => setAsked(false) })}
          />
        )}
      </div>
    </section>
  );
}
