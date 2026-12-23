import { useRef, useState } from 'react';
import type { ReviewView, Thread, ThreadAbout } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { MessageList } from '../../components/chat/MessageList.tsx';
import { ReplyStatus } from '../../components/chat/ReplyStatus.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { waitingForSession } from '../changes/threads.ts';
import { Markdown } from '../overview/Markdown.tsx';
import { focusBlock, useReviewState } from './reviewState.ts';
import { discussionOf } from './review.ts';
import styles from './Discussion.module.css';

const formatted = (body: string) => <Markdown breaks text={body} />;

/** Sends a private message about `about`, which starts or continues its discussion. */
export const discuss = (view: ReviewView, about: ThreadAbout, body: string) =>
  request('threads.create', {
    sessionId: view.sessionId,
    root: view.workspace.root,
    path: '',
    fromLine: null,
    toLine: null,
    body,
    about,
  });

/** The messages of a discussion, and whether an answer is on its way. */
export function DiscussionMessages({ thread }: { thread: Thread | undefined }) {
  const { agent } = useReviewState();
  if (!thread) return null;
  return (
    <>
      <MessageList messages={thread.messages} renderBody={formatted} />
      {waitingForSession(thread) && (
        <ReplyStatus>{`Waiting for the answer of ${agent}`}</ReplyStatus>
      )}
    </>
  );
}

const UPDATE_REQUEST = 'Update the comment with what we agreed.';

/** Opens and closes the discussion about a comment, with the number of its messages. */
export function DiscussButton({
  about,
  open,
  onOpen,
}: {
  about: ThreadAbout;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const { view } = useReviewState();
  const count = discussionOf(view, about)?.messages.length ?? 0;
  if (!view.discussions) return null;
  return (
    <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => onOpen(!open)}>
      Discuss{count > 0 && ` (${count})`}
    </Button>
  );
}

/**
 * The private conversation with the agent about a comment that is not sent yet. Mount it also
 * while it is closed: it then keeps a message that the owner did not send.
 */
export function Discussion({
  about,
  open,
  updated,
  onClose,
}: {
  about: ThreadAbout;
  open: boolean;
  /** True while the comment has the text of an update that the agent made. */
  updated: boolean;
  onClose: () => void;
}) {
  const { view, agent } = useReviewState();
  const ask = useAction();
  const root = useRef<HTMLElement>(null);
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);
  const thread = discussionOf(view, about);
  const waiting = thread !== undefined && waitingForSession(thread);
  const lastQuestion = thread?.messages.findLast((message) => message.author === 'you');
  const settled = updated && (thread?.appliedAt ?? 0) >= (lastQuestion?.at ?? 0);
  const send = (body: string) => discuss(view, about, body);
  if (!used) return null;
  return (
    <section
      ref={root}
      className={styles.discussion}
      aria-label={`Discussion with ${agent}`}
      hidden={!open}
    >
      <p className={styles.dim}>Private: only you and {agent} see this.</p>
      <DiscussionMessages thread={thread} />
      {thread && !waiting && !settled && (
        <Button
          size="sm"
          className={styles.update}
          aria-disabled={ask.busy}
          onClick={() => {
            focusBlock(root.current);
            void ask.run(() => send(UPDATE_REQUEST));
          }}
        >
          Update the comment
        </Button>
      )}
      <ErrorText error={ask.error} />
      <Composer
        autoFocus
        active={open}
        placeholder={`Ask ${agent} about this comment`}
        onSend={send}
        onCancel={() => {
          focusBlock(root.current);
          onClose();
        }}
      />
    </section>
  );
}

/** Says that the agent changed the text above, with the old text and a way back to it. */
export function UpdatedNote({
  previous,
  onRestore,
}: {
  previous: string;
  onRestore: () => Promise<unknown>;
}) {
  const { agent } = useReviewState();
  const [shown, setShown] = useState(false);
  const restore = useAction();
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root} className={styles.updated}>
      <span>Updated by {agent} after your discussion</span>
      <Button size="sm" variant="ghost" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide the old text' : 'Show the old text'}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-disabled={restore.busy}
        onClick={() => {
          // The note goes away with the restore, before the run ends.
          focusBlock(root.current);
          void restore.run(onRestore);
        }}
      >
        Restore the old text
      </Button>
      {shown && (
        <div className={styles.oldText}>
          <Markdown breaks text={previous} />
        </div>
      )}
      <ErrorText error={restore.error} />
    </div>
  );
}
