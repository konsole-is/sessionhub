import { useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import {
  isGitItemUrl,
  REVIEW_QUESTION_NOTICE,
  type HostItem,
  type Overview,
  type PendingQuestion,
  type Session,
  type WaitingEntry,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { ResolveQuestion } from '../git/ResolveQuestion.tsx';
import type { OpenGit } from '../git/target.ts';
import { useArtifactOpener } from './Artifacts.tsx';
import { linkKey } from '../terminal/repositoryItems.ts';
import { Markdown } from './Markdown.tsx';
import { markArtifactOpened } from './opened.ts';
import styles from './Overview.module.css';

interface Review {
  item: HostItem;
  entry: WaitingEntry;
}

interface Prompt {
  id: string;
  text: string;
  review?: Review;
  at: number;
}

const destinations = {
  thread: 'review thread',
  comment: 'comment',
  review: 'review',
  conflict: 'conflict',
};

/** Git prompts only cover items that this session owns. Git also lists its children's items. */
export function requestsFor(session: Session, items: HostItem[] = []): Prompt[] {
  const attention = session.state === 'needs_you' && session.attention;
  const review = session.attentionKind === 'review';
  const prompts: Prompt[] = [];
  for (const item of items) {
    if (session.review || item.ownerSessionId !== session.id) continue;
    for (const entry of item.waiting) {
      const { kind, threadId, id, question, askedAt } = entry;
      if (!question) continue;
      prompts.push({
        id: 'review:' + JSON.stringify([item.key, kind, threadId ?? id, askedAt, question]),
        text: question,
        review: { item, entry },
        at: askedAt ?? entry.at,
      });
    }
  }
  if (attention && (!review || !prompts.length)) {
    prompts.unshift({
      id:
        review && attention === REVIEW_QUESTION_NOTICE
          ? 'review'
          : JSON.stringify([session.attentionKind, attention, session.attentionOptions]),
      text: attention,
      at: session.updatedAt,
    });
  }
  return prompts;
}

export function useAgentRequests(
  overview: Overview | undefined,
  items: HostItem[] | undefined,
  seen?: ReadonlyMap<string, number>,
) {
  const session = overview?.session;
  const prompts = useMemo(() => (session ? requestsFor(session, items) : []), [session, items]);
  const standalone = prompts.find((prompt) => !prompt.review);
  const askedAt =
    standalone &&
    session?.attentionKind !== 'review' &&
    (session?.attentionKind === 'question' || !seen?.has(standalone.id))
      ? (overview?.activitySummary?.attentionAt ??
        overview?.activity.find(
          (entry) =>
            entry.sessionId === session?.id &&
            entry.tone === 'attention' &&
            entry.text === standalone.text,
        )?.at)
      : undefined;
  const [observed, setObserved] = useState(standalone);
  if (observed?.id !== standalone?.id) setObserved(standalone);
  return useMemo(
    () =>
      prompts
        .map((prompt) =>
          observed?.id === prompt.id
            ? { ...observed, at: askedAt ?? seen?.get(prompt.id) ?? observed.at }
            : prompt,
        )
        .sort((a, b) => b.at - a.at),
    [prompts, observed, seen, askedAt],
  );
}

function Answers({ session, canAnswer }: { session: Session; canAnswer: boolean }) {
  const action = useAction();
  if (!session.attention || session.outside) return null;
  // An older daemon sends no attentionKind, and its permission prompts start with "Wants to ".
  const isPermission =
    session.attentionKind === undefined
      ? /^Wants to /.test(session.attention)
      : session.attentionKind === 'permission';
  const answer = (allow: boolean) =>
    void action.run(async () => {
      if (!(await request('sessions.answer', { sessionId: session.id, allow })))
        throw new Error('The prompt is gone, or the agent is not running. Answer in the terminal.');
    });
  const options = session.attentionKind === 'question' ? (session.attentionOptions ?? []) : [];
  const choose = (option: number) =>
    void action.run(async () => {
      if (
        !(await request('sessions.choose', {
          sessionId: session.id,
          option,
          questionId: session.questionId,
        }))
      )
        throw new Error(
          'The question is gone, or the agent is not running. Answer in the terminal.',
        );
    });
  return (
    <>
      {options.length > 0 && (
        <div className={styles.actions}>
          {options.map((option, index) => (
            <Button
              size="sm"
              key={option}
              variant={index === 0 ? 'primary' : 'default'}
              aria-disabled={action.busy}
              onClick={() => choose(index)}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
      {isPermission && canAnswer && (
        <div className={styles.actions}>
          <Button
            size="sm"
            variant="primary"
            aria-disabled={action.busy}
            onClick={() => answer(true)}
          >
            Allow once
          </Button>
          <Button size="sm" aria-disabled={action.busy} onClick={() => answer(false)}>
            Deny
          </Button>
        </div>
      )}
      <ErrorText error={action.error} />
    </>
  );
}

function Question({
  question,
  sessionId,
  onAnswerInTerminal,
}: {
  question: PendingQuestion;
  sessionId: string;
  onAnswerInTerminal: (() => void) | undefined;
}) {
  const action = useAction();
  // The choice can return before the overview reflects the new menu.
  const [submitted, setSubmitted] = useState(false);
  const choose = (option: number) =>
    void action.run(async () => {
      if (!(await request('sessions.choose', { sessionId, questionId: question.id, option })))
        throw new Error('Codex did not confirm the answer. Check the terminal.');
      setSubmitted(true);
    });
  return (
    <div role="group" aria-label={question.title} data-question-group={question.groupId}>
      <div className={styles.requestLabel}>
        <Icon name="comment" size={15} />
        Question
      </div>
      <p>{question.title}</p>
      {question.status !== 'ready' && question.options.length > 0 && (
        <ol className={styles.options}>
          {question.options.map((option, index) => (
            <li key={index}>{option}</li>
          ))}
        </ol>
      )}
      {question.status === 'sending' && (
        <p role="status">Waiting for Codex to confirm the answer.</p>
      )}
      <div className={styles.actions}>
        {question.status === 'ready' &&
          question.options.map((option, index) => (
            <Button
              key={index}
              size="sm"
              disabled={action.busy || submitted}
              onClick={() => choose(index)}
            >
              {option}
            </Button>
          ))}
        {onAnswerInTerminal && (
          <Button size="sm" onClick={onAnswerInTerminal}>
            Answer in terminal
          </Button>
        )}
      </div>
      <ErrorText error={action.error} />
    </div>
  );
}

export function AgentRequest({
  overview,
  requests,
  gitItems,
  onOpenGit,
  onOpenFile,
  onAnswerInTerminal,
  ref,
}: {
  overview: Overview;
  requests: Prompt[];
  gitItems: HostItem[] | undefined;
  onOpenGit: OpenGit | undefined;
  onOpenFile: ((path: string) => void) | undefined;
  onAnswerInTerminal: (() => void) | undefined;
  ref?: Ref<HTMLElement>;
}) {
  const { session, artifactRequest: asked, artifacts } = overview;
  const [expanded, setExpanded] = useState(false);
  const [focused, setFocused] = useState<{ id: string; git: boolean } | null>(null);
  if (!expanded && focused && requests.slice(1).some(({ id }) => id === focused.id))
    setExpanded(true);
  const gitAction = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (
      focused?.git &&
      !requests.some(({ id }) => id === focused.id) &&
      document.activeElement === document.body
    )
      gitAction.current?.focus();
  }, [requests, focused]);
  const open = useArtifactOpener(true, session, onOpenFile);
  if (!requests.length && !asked && !session.pendingQuestions?.length) return null;
  const visible = expanded ? requests : requests.slice(0, 1);
  const more = requests.length - 1;
  return (
    <section
      ref={ref}
      className={styles.attention}
      aria-label="Needs you"
      data-agent-request
      data-tour="session-question"
      tabIndex={-1}
    >
      {visible.map(({ id, text, review, at }, index) => {
        const item = review?.item;
        const git = !session.review && session.attentionKind === 'review';
        return (
          <div
            key={id}
            onFocus={() => setFocused({ id, git: !!review || git })}
            onBlur={() => setFocused(null)}
          >
            <div className={styles.requestLabel}>
              <Icon
                name={item?.kind === 'pr' ? 'pullRequest' : item ? 'issue' : 'comment'}
                size={15}
              />
              Needs you{item && ' · ' + (item.kind === 'pr' ? 'PR' : 'Issue') + ' #' + item.number}
            </div>
            {id === 'review' && gitItems ? (
              <p>The review question isn’t listed here.</p>
            ) : (review ||
                session.attentionKind === 'question' ||
                session.attentionKind === null ||
                (session.attentionKind === undefined && !/^Wants to /.test(text))) &&
              /https?:\/\//i.test(text) ? (
              <Markdown text={text} />
            ) : (
              <p>{text}</p>
            )}
            {review && onOpenGit ? (
              <div className={styles.actions}>
                <Button
                  ref={index === 0 ? gitAction : undefined}
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    const { kind, id, threadId } = review.entry;
                    onOpenGit({ key: review.item.key, entry: { kind, id, threadId } });
                  }}
                >
                  Open {destinations[review.entry.kind]} <Icon name="chevron" size={13} />
                </Button>
                {review.entry.discussion && review.entry.askedAt !== undefined && (
                  <ResolveQuestion itemKey={review.item.key} entry={review.entry} />
                )}
              </div>
            ) : git && onOpenGit ? (
              <div className={styles.actions}>
                <Button ref={gitAction} size="sm" onClick={() => onOpenGit({})}>
                  Open Git
                </Button>
              </div>
            ) : (
              !review && (
                <Answers
                  key={session.attentionKind === 'question' ? at : id}
                  session={session}
                  canAnswer={overview.canAnswerPermission ?? session.agent !== 'codex'}
                />
              )
            )}
          </div>
        );
      })}
      {more > 0 && (
        <Button size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Show ' + more + ' more'}
        </Button>
      )}
      {session.pendingQuestions?.map((question) => (
        <Question
          key={question.id}
          question={question}
          sessionId={session.id}
          onAnswerInTerminal={onAnswerInTerminal}
        />
      ))}
      {asked && (
        <div>
          <div className={styles.requestLabel}>
            <Icon name="file" size={15} />
            Review requested
          </div>
          {asked.note && !visible.some(({ text }) => text === asked.note) && <p>{asked.note}</p>}
          <div className={styles.actions}>
            {asked.artifactIds.map((id) => {
              const artifact = artifacts.find((a) => a.id === id);
              if (!artifact) return <p key={id}>This item is no longer available.</p>;
              return (
                <Button
                  key={id}
                  size="sm"
                  title={artifact.path ?? artifact.url ?? artifact.title}
                  onClick={(event) => {
                    const mark = () => markArtifactOpened(asked, id);
                    const url = artifact.url;
                    const tracked =
                      url &&
                      isGitItemUrl(url) &&
                      !session.review &&
                      (artifact.kind === 'pr' || artifact.kind === 'issue')
                        ? gitItems?.find((item) => linkKey(item.url) === linkKey(url))
                        : undefined;
                    if (tracked && onOpenGit) {
                      mark();
                      onOpenGit({ url: tracked.url });
                    } else void open(artifact, event, mark);
                  }}
                >
                  {artifact.title}
                </Button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
