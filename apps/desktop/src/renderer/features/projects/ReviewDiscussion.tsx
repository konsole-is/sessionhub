import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  commentTargets,
  RpcError,
  type DecisionRevision,
  type ParamsOf,
  type ProjectDecision,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import view from './ProjectView.module.css';
import type { ProjectContext } from './ProjectLinks.tsx';
import styles from './ProjectReview.module.css';
import { DesignMarkdown } from './DesignMarkdown.tsx';

type Draft = { text: string; editId: string };

/** Names only ids, because a title can be the text of another agent. */
function revisionRequest({ id, kind, proposal }: ProjectDecision, revision: number): string {
  const send =
    kind === 'correction'
      ? `send a fresh correction of decision ${proposal.amends} from the current text with propose_correction, because a correction takes no new revision`
      : 'send the same proposal from the current text with revise_decision';
  return `I could not accept ${kind} ${id}, revision ${revision}, because the project changed after you proposed it. Call read_decision for ${id} and read_design for the sections that it edits. Then ${send}. If the change no longer fits, tell me why.`;
}

export function Discussion({
  context,
  decision,
  revision,
}: {
  context: ProjectContext;
  decision: ProjectDecision;
  revision: DecisionRevision;
}) {
  const shown = revision.revision;
  const targets = commentTargets(revision);
  const byRevision = new Map(
    [...decision.history, decision].map((item) => [item.revision, commentTargets(item)]),
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const client = useQueryClient();
  const action = useAction();
  const [outdated, setOutdated] = useState(false);
  const [asked, setAsked] = useState(false);
  const { projectId } = context;
  const decisionId = decision.id;
  const draftKey = ['project-discussion-draft', projectId, decisionId, shown];
  const [draft, update] = useState<Draft>(
    () => client.getQueryData<Draft>(draftKey) ?? { text: '', editId: '' },
  );
  function setDraft(value: Draft) {
    update(value);
    client.setQueryData(draftKey, value);
  }
  const reference = draft.editId ? { editId: draft.editId } : {};
  const text = draft.text.trim() ? draft.text : '';
  const current = decision.revision === shown;
  function send(command: ParamsOf<'projects.review'>['command']) {
    setOutdated(false);
    setAsked(false);
    void action.run(async () => {
      try {
        await request('projects.review', { projectId, command });
        if (command.kind !== 'retry') setDraft({ text: '', editId: '' });
      } catch (failure) {
        setOutdated(
          command.kind === 'accept' && failure instanceof RpcError && failure.code === 'stale',
        );
        throw failure;
      } finally {
        await client.invalidateQueries({ queryKey: keys.project(projectId) });
      }
    });
  }
  const proposer = decision.sessionId;
  const wanted = decision.kind === 'correction' ? 'correction' : 'revision';
  const askForRevision = (sessionId: string) =>
    void action.run(async () => {
      const sent = await request('sessions.sendPrompt', {
        sessionId,
        text: revisionRequest(decision, shown),
        submit: true,
      });
      setOutdated(false);
      if (sent) setAsked(true);
      else context.openSession(sessionId);
    });
  const outcome = (kind: 'accept' | 'reject') =>
    send({ kind, decisionId, revision: shown, ...(text && { text, ...reference }) });
  return (
    <>
      <div role="log" aria-label="Shared comments">
        {decision.comments.map((comment) => (
          <div key={comment.id} className={styles.item} data-comment-id={comment.id} tabIndex={-1}>
            <div className={styles.row}>
              <strong>
                {comment.replyTo
                  ? 'Your agent'
                  : comment.outcome && comment.sessionId
                    ? 'Delegated reviewer · ' + context.sessionName(comment.sessionId)
                    : context.author(comment)}
              </strong>
              {comment.outcome} · {new Date(comment.at).toLocaleString()} · Revision{' '}
              {comment.revision}
              {comment.revision !== decision.revision && ' (earlier revision)'}
              {comment.editId &&
                ' · ' + (byRevision.get(comment.revision)?.get(comment.editId) ?? comment.editId)}
            </div>
            <DesignMarkdown text={comment.text} />
            {comment.agentStatus === 'pending' && <p role="status">Your agent is answering…</p>}
            {comment.agentStatus === 'failed' && (
              <Button
                size="sm"
                disabled={action.busy}
                onClick={() => send({ kind: 'retry', decisionId, commentId: comment.id })}
              >
                Retry question
              </Button>
            )}
          </div>
        ))}
      </div>
      <form
        className={view.editor}
        onSubmit={(event) => {
          event.preventDefault();
          if (text && current)
            send({ kind: 'comment', decisionId, revision: shown, text: draft.text, ...reference });
        }}
      >
        {targets.size > 0 && (
          <label className={styles.row}>
            Comment on
            <select
              className={styles.select}
              disabled={action.busy || !current}
              value={draft.editId}
              onChange={(e) => setDraft({ ...draft, editId: e.target.value })}
            >
              <option value="">Entire proposal</option>
              {[...targets].map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        )}
        <textarea
          rows={3}
          ref={input}
          aria-label="Discussion comment"
          placeholder="Comment or ask @agent…"
          value={draft.text}
          disabled={action.busy || !current}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        />
        <div className={styles.row}>
          <Button
            size="sm"
            disabled={action.busy || !current}
            onClick={() => {
              if (!draft.text.trimStart().startsWith('@agent '))
                setDraft({ ...draft, text: '@agent ' + draft.text });
              input.current?.focus();
            }}
          >
            @agent
          </Button>
          <Button
            size="sm"
            disabled={action.busy || !current || !text}
            onClick={() =>
              send({
                kind: 'comment',
                decisionId,
                revision: shown,
                text,
                ...reference,
                askAgent: true,
              })
            }
          >
            Ask my agent
          </Button>
          <Button type="submit" size="sm" disabled={action.busy || !text || !current}>
            Comment
          </Button>
          {current && decision.status === 'pending' && (
            <>
              <Button
                size="sm"
                variant="danger"
                disabled={action.busy}
                onClick={() => outcome('reject')}
              >
                {text ? 'Reject with comment' : 'Reject'}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={action.busy}
                onClick={() => outcome('accept')}
              >
                {text ? 'Accept with comment' : 'Accept'}
              </Button>
            </>
          )}
        </div>
        <ErrorText error={action.error} />
        {outdated &&
          proposer &&
          current &&
          decision.status === 'pending' &&
          (context.inProject(proposer) ? (
            <Button size="sm" disabled={action.busy} onClick={() => askForRevision(proposer)}>
              Ask for a new {wanted}
            </Button>
          ) : (
            <p>
              The session that proposed this is not in this project now, so it cannot send a new{' '}
              {wanted}. Add it to the project again, or reject this one.
            </p>
          ))}
        {asked && (
          <p role="status">
            Asked {context.sessionName(proposer!)} for a new {wanted}.
          </p>
        )}
      </form>
    </>
  );
}
