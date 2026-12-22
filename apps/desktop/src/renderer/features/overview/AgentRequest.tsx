import { useState, type Ref } from 'react';
import type { HostItem, Overview, Session, WaitingEntry } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import type { OpenGit } from '../git/target.ts';
import { useArtifactOpener } from './Artifacts.tsx';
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
}

const destinations = {
  thread: 'review thread',
  comment: 'comment',
  review: 'review',
  conflict: 'conflict',
};

/** Only the owning session can answer a question. Git also lists its children's items. */
export function requestsFor(session: Session, items: HostItem[] = []): Prompt[] {
  const attention = session.state === 'needs_you' && session.attention;
  const review = session.attentionKind === 'review';
  const entries = session.review
    ? []
    : items
        .filter((item) => item.ownerSessionId === session.id)
        .flatMap((item) => item.waiting.map((entry) => ({ item, entry })));
  const questions = entries.filter(({ entry }) => entry.question);
  const shown = review && attention && !questions.length ? entries : questions;
  const prompts: Prompt[] = shown
    .sort(({ entry: a }, { entry: b }) => (b.askedAt ?? b.at) - (a.askedAt ?? a.at))
    .map(({ item, entry }) => ({
      id: JSON.stringify([
        item.key,
        entry.kind,
        entry.threadId ?? entry.id,
        entry.askedAt,
        entry.question,
      ]),
      text:
        entry.question ??
        (entry.kind === 'conflict'
          ? 'Resolve a merge conflict'
          : entry.author
            ? 'Review feedback from ' + entry.author.login
            : 'Review feedback'),
      review: { item, entry },
    }));
  if (attention && (!review || !prompts.length)) {
    prompts.unshift({
      id: JSON.stringify([session.attentionKind, attention, session.attentionOptions]),
      text: attention,
    });
  }
  return prompts;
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
      if (!(await request('sessions.choose', { sessionId: session.id, option })))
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

export function AgentRequest({
  overview,
  requests,
  gitItems,
  onOpenGit,
  onOpenFile,
  ref,
}: {
  overview: Overview;
  requests: Prompt[];
  gitItems: HostItem[] | undefined;
  onOpenGit: OpenGit | undefined;
  onOpenFile: ((path: string) => void) | undefined;
  ref?: Ref<HTMLElement>;
}) {
  const { session, artifactRequest: asked, artifacts } = overview;
  const [expanded, setExpanded] = useState(false);
  const open = useArtifactOpener(true, session, onOpenFile);
  if (!requests.length && !asked) return null;
  const more = requests.length - 1;
  return (
    <section
      ref={ref}
      className={styles.attention}
      aria-label="Needs you"
      data-agent-request
      tabIndex={-1}
    >
      {(expanded ? requests : requests.slice(0, 1)).map(({ id, text, review }) => {
        const item = review?.item;
        const git = !session.review && session.attentionKind === 'review';
        return (
          <div key={id}>
            <div className={styles.requestLabel}>
              <Icon
                name={item?.kind === 'pr' ? 'pullRequest' : item ? 'issue' : 'comment'}
                size={15}
              />
              Needs you{item && ' · ' + (item.kind === 'pr' ? 'PR' : 'Issue') + ' #' + item.number}
            </div>
            {(review || session.attentionKind === 'question') && /https?:\/\//i.test(text) ? (
              <Markdown text={text} />
            ) : (
              <p>{text}</p>
            )}
            {review && onOpenGit ? (
              <div className={styles.actions}>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    const { kind, id, threadId } = review.entry;
                    onOpenGit({ key: review.item.key, entry: { kind, id, threadId } });
                  }}
                >
                  Open {destinations[review.entry.kind]} <Icon name="chevron" size={13} />
                </Button>
              </div>
            ) : git && onOpenGit ? (
              <div className={styles.actions}>
                <Button size="sm" onClick={() => onOpenGit({})}>
                  Open Git
                </Button>
              </div>
            ) : (
              !review && (
                <Answers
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
      {asked && (
        <div>
          <div className={styles.requestLabel}>
            <Icon name="file" size={15} />
            Review requested
          </div>
          {asked.note && !requests.some(({ text }) => text === asked.note) && <p>{asked.note}</p>}
          <div className={styles.actions}>
            {asked.artifactIds.map((id) => {
              const artifact = artifacts.find((a) => a.id === id);
              if (!artifact) return <p key={id}>This item is no longer available.</p>;
              return (
                <Button
                  key={id}
                  size="sm"
                  title={artifact.path ?? artifact.url ?? artifact.title}
                  onClick={() => {
                    markArtifactOpened(asked, id);
                    if (
                      (artifact.kind === 'pr' || artifact.kind === 'issue') &&
                      artifact.url &&
                      onOpenGit &&
                      !session.review &&
                      gitItems?.some((item) => item.url === artifact.url)
                    )
                      onOpenGit({ url: artifact.url });
                    else void open(artifact);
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
