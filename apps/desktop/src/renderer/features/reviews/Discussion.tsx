import { useEffect, useRef, useState } from 'react';
import type { Message, ReviewView, Thread, ThreadAbout } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { MessageList } from '../../components/chat/MessageList.tsx';
import { ReplyStatus } from '../../components/chat/ReplyStatus.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { waitingForSession } from '../changes/threads.ts';
import { Markdown } from '../overview/Markdown.tsx';
import { chatName } from './keptTexts.ts';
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

/** The messages of a discussion with what the agent found, and whether an answer is on its way. */
export function DiscussionMessages({
  thread,
  finding = null,
}: {
  thread: Thread | undefined;
  finding?: Message | null;
}) {
  const { agent } = useReviewState();
  if (!thread && !finding) return null;
  const said = thread?.messages ?? [];
  const messages = finding ? [...said, finding].sort((a, b) => a.at - b.at) : said;
  return (
    <>
      <MessageList messages={messages} renderBody={formatted} />
      {thread && waitingForSession(thread) && (
        <ReplyStatus>{`Waiting for the answer of ${agent}`}</ReplyStatus>
      )}
    </>
  );
}

const UPDATE_REQUEST = 'Update the comment with what we agreed.';

/**
 * The private conversation with the agent about a comment that is not sent yet. Mount it also
 * while it is closed: it then keeps a message that the owner did not send.
 */
export function Discussion({
  about,
  open,
  autoFocus,
  updated,
  onClose,
}: {
  about: ThreadAbout;
  open: boolean;
  autoFocus: boolean;
  /** True while the comment has the text of an update that the agent made. */
  updated: boolean;
  /** Folds the discussion. Absent when it always shows. */
  onClose?: (() => void) | undefined;
}) {
  const { view, agent, texts } = useReviewState();
  const ask = useAction();
  const root = useRef<HTMLElement>(null);
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);
  const thread = discussionOf(view, about);
  const waiting = thread !== undefined && waitingForSession(thread);
  const lastQuestion = thread?.messages.findLast((message) => message.author === 'you');
  const settled = updated && (thread?.appliedAt ?? 0) >= (lastQuestion?.at ?? 0);
  const name = about.kind === 'comment' ? chatName(about.id) : null;
  const [message, setMessage] = useState(() => (name && texts?.read(name)?.body) || '');
  const keep = texts?.keep;
  useEffect(() => {
    if (name) keep?.(name, message ? { start: '', body: message } : null);
  }, [name, keep, message]);
  const isKept = !!name && !!texts?.names.has(name);
  const [wasKept, setWasKept] = useState(isKept);
  if (isKept !== wasKept) {
    setWasKept(isKept);
    // The message went out from this field before it closed and came back.
    if (!isKept && message) setMessage('');
  }
  const send = async (body: string) => {
    await discuss(view, about, body);
    // The field can be gone by now, and it would offer the sent text again.
    if (name && texts?.read(name)?.body.trim() === body) keep?.(name, null);
  };
  if (!used) return null;
  return (
    <section
      ref={root}
      className={styles.discussion}
      aria-label={`Discussion with ${agent}`}
      hidden={!open}
    >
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
        autoFocus={autoFocus}
        active={open}
        placeholder={`Discuss this comment with ${agent}`}
        hint={`Only you and ${agent} can see this.`}
        value={message}
        onChange={setMessage}
        onSend={send}
        {...(onClose && {
          onCancel: () => {
            focusBlock(root.current);
            onClose();
          },
        })}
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
