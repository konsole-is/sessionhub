import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { DecisionRevision, ParamsOf, ProjectDecision } from '@sessionhub/protocol';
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
    void action.run(async () => {
      try {
        await request('projects.review', { projectId, command });
        if (command.kind !== 'retry') setDraft({ text: '', editId: '' });
      } finally {
        await client.invalidateQueries({ queryKey: keys.project(projectId) });
      }
    });
  }
  const outcome = (kind: 'accept' | 'reject') =>
    send({ kind, decisionId, revision: shown, ...(text && { text, ...reference }) });
  return (
    <>
      <div role="log" aria-label="Shared comments">
        {decision.comments.map((comment) => (
          <div key={comment.id} className={styles.item}>
            <div className={styles.row}>
              <strong>{comment.replyTo ? 'Your agent' : context.author(comment)}</strong>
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
      </form>
    </>
  );
}

function commentTargets(revision: DecisionRevision) {
  const targets = new Map(revision.after.sections.map((section) => [section.id, section.title]));
  if (revision.before.summary !== revision.after.summary) targets.set('summary', 'Project summary');
  const steps = [...revision.after.steps, ...revision.before.steps];
  const changed = revision.proposal.plan.flatMap((change) => {
    if (change.kind === 'summary') return [];
    if (change.kind === 'add') return change.id ? [change.id] : [];
    return [change.stepId];
  });
  for (const id of [...changed, ...revision.proposal.links.map((item) => item.stepId)]) {
    const step = steps.find((item) => item.id === id);
    if (step) targets.set(id, step.title);
  }
  const prior = new Map(revision.before.phases.map((phase) => [phase.id, phase]));
  for (const phase of revision.after.phases) {
    if (JSON.stringify(prior.get(phase.id)) !== JSON.stringify(phase))
      targets.set(phase.id, phase.title);
    prior.delete(phase.id);
  }
  for (const phase of prior.values()) targets.set(phase.id, phase.title);
  return targets;
}
