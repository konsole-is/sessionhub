import { useState } from 'react';
import type { HostReviewThread, ReviewConcern } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { Icon } from '../../components/Icon.tsx';
import changes from '../changes/Changes.module.css';
import conversation from '../git/Conversation.module.css';
import { Markdown } from '../overview/Markdown.tsx';
import { Answer } from './Answer.tsx';
import { releaseConcern } from './concernFilter.ts';
import { NewMark } from './NewMark.tsx';
import { CommentBlock } from './ReviewComments.tsx';
import { groupName, linesOfThread, noteOf, waitOf } from './review.ts';
import { useReviewState } from './reviewState.ts';
import styles from './Concerns.module.css';

/** The comments of a thread on GitHub, the draft replies in it, and the fields to answer it. */
export function ThreadTalk({ thread, onPost }: { thread: HostReviewThread; onPost?: () => void }) {
  const { view } = useReviewState();
  const replies = view.comments.filter(
    (comment) => comment.replyTo === thread.id && comment.state === 'draft',
  );
  return (
    <>
      {thread.comments.map((comment) => (
        <section key={comment.id} className={conversation.discussion}>
          <b>{comment.author.login === view.host?.viewer ? 'You' : comment.author.login}</b>{' '}
          <small>{when(comment.createdAt)}</small> <NewMark id={comment.id} />
          {comment.pending && <Badge>Not submitted</Badge>}
          <Markdown breaks text={comment.body} />
        </section>
      ))}
      {replies.map((reply) => (
        <CommentBlock key={reply.id} comment={reply} />
      ))}
      <Answer
        about={{ kind: 'hostThread', id: thread.id }}
        concern={view.concerns?.find(({ id }) => id === thread.id)}
        target={{ kind: 'thread', threadId: thread.id }}
        onPost={onPost}
      />
    </>
  );
}

/** Settles or opens a concern. Resolve and Reopen act on GitHub. */
export function useDecisions(concern: ReviewConcern | undefined, thread: HostReviewThread) {
  const { view } = useReviewState();
  const action = useAction();
  const { sessionId } = view;
  const run = (send: () => Promise<unknown>) => {
    if (action.busy) return;
    void action.run(send).then((done) => {
      if (done) releaseConcern(sessionId, thread.id);
    });
  };
  const resolve = (resolved: boolean) =>
    run(() => request('reviews.resolveThread', { sessionId, threadId: thread.id, resolved }));
  const settle = (settled: boolean) =>
    run(() => request('reviews.settle', { sessionId, id: thread.id, settled }));
  const settled = concern?.group === 'settled';
  const buttons = concern && (
    <>
      {(settled || thread.resolved) && (
        <Button
          size="sm"
          variant="ghost"
          aria-disabled={action.busy}
          onClick={() => (thread.resolved ? resolve(false) : settle(false))}
        >
          Reopen
        </Button>
      )}
      {!settled && (
        <Button
          size="sm"
          variant="primary"
          aria-disabled={action.busy}
          onClick={() => (thread.resolved ? settle(true) : resolve(true))}
        >
          {thread.resolved ? 'Settle' : 'Resolve'}
        </Button>
      )}
    </>
  );
  return { buttons, error: action.error };
}

export const hostThreadElementId = (id: string) => `host-thread-${id}`;

/**
 * A thread on GitHub under its line in Changes, as a private thread shows there. Its header
 * folds it. At first, only a settled concern and a resolved thread of someone else are folded.
 */
export function HostThreadBlock({ thread }: { thread: HostReviewThread }) {
  const { view, agent, openThreads } = useReviewState();
  const concern = view.concerns?.find((each) => each.id === thread.id);
  const drafted = view.comments.some(
    (comment) => comment.replyTo === thread.id && comment.state === 'draft',
  );
  const done = concern ? concern.group === 'settled' : thread.resolved;
  // A thread that ends while it is open stays open. Only the owner folds one that goes on.
  const [open, setOpen] = useState(!done || drafted);
  const [folded, setFolded] = useState(false);
  if (!open && !folded && (!done || drafted)) setOpen(true);
  const [asked, setAsked] = useState<typeof openThreads>(undefined);
  if (openThreads !== asked) {
    setAsked(openThreads);
    if (openThreads?.has(thread.id)) setOpen(true);
  }
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  const { buttons, error } = useDecisions(concern, thread);
  const first = thread.comments[0];
  const lines = linesOfThread(thread);
  const author = first?.author.login ?? 'someone';
  const own = author === view.host?.viewer;
  const name = own ? 'Your comment' : `Thread of ${author}`;
  return (
    <section
      id={hostThreadElementId(thread.id)}
      className={`${changes.thread} ${styles.block}`}
      data-collapsed={!open}
      data-comment-kind={concern?.group === 'needs_you' ? 'suggestion' : 'host'}
      aria-label={`${name}${lines && `, ${lines}`}`}
      data-part
      data-part-self
      tabIndex={-1}
    >
      <div className={changes.threadHeader}>
        <button
          type="button"
          className={changes.threadToggle}
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            setFolded(open);
          }}
        >
          <span className={changes.threadKind}>
            <Icon name={own ? 'pullRequest' : 'file'} size={15} />
            {name}
          </span>
          {lines && <span>· {lines}</span>}
          <span>
            {concern && `· ${groupName(view, concern.group)} `}·{' '}
            {noteOf(view, thread, waitOf(view, concern, agent))}
          </span>
          {thread.outdated && <Badge>outdated</Badge>}
          {!open && <span className={changes.threadExcerpt}>{first?.body}</span>}
          <Icon name={open ? 'up' : 'chevron'} size={14} />
        </button>
        {open && buttons && <span className={styles.decisions}>{buttons}</span>}
      </div>
      <ErrorText error={error} />
      {shown && (
        <div className={`${changes.threadDetail} ${conversation.conversation}`} hidden={!open}>
          <ThreadTalk thread={thread} />
        </div>
      )}
    </section>
  );
}
