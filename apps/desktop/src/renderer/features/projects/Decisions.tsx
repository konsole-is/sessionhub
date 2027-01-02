import { useRef, useState, type ReactNode } from 'react';
import {
  broadDecisionIds,
  type DecisionRevision,
  type ProjectDecision,
} from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import overview from '../overview/Overview.module.css';
import { ancestors, DecisionTag, linksForStep, type ProjectContext } from './ProjectLinks.tsx';
import { Discussion } from './ReviewDiscussion.tsx';
import { ReviewChanges } from './ReviewChanges.tsx';
import { DesignMarkdown } from './DesignMarkdown.tsx';
import styles from './ProjectReview.module.css';

export function DecisionList({
  decisions,
  context,
}: {
  decisions: ProjectDecision[];
  context: ProjectContext;
}) {
  return (
    <>
      {decisions.map((d) => (
        <div key={d.id} className={styles.item}>
          <button type="button" className={styles.link} onClick={() => context.openDecision(d)}>
            {d.kind === 'correction' ? 'Correction' : 'Decision'} {d.id} · {d.proposal.title}
          </button>{' '}
          <DecisionTag decision={d} context={context} />
          <div className={styles.label}>
            {d.status} · Revision {d.revision} · {context.author(d)}
          </div>
        </div>
      ))}
    </>
  );
}

function Group({ title, items }: { title: string; items: ReactNode[] }) {
  const [more, setMore] = useState(false);
  return (
    <section className={styles.block} aria-label={title} data-part>
      <h2 className={overview.heading}>{title}</h2>
      {!items.length && <span className={overview.muted}>None</span>}
      {items.slice(0, more ? items.length : 3)}
      {items.length > 3 && (
        <Button size="sm" variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? 'Show less' : 'Show more'}
        </Button>
      )}
    </section>
  );
}

function Related({
  context,
  decision,
  revision,
}: {
  context: ProjectContext;
  decision: ProjectDecision;
  revision: DecisionRevision;
}) {
  const relationTo = (other: ProjectDecision) => {
    const { proposal } = revision;
    if (other.id === proposal.amends) return decision.kind === 'correction' ? 'Corrects' : 'Amends';
    if (other.id === proposal.replaces) return 'Replaces';
    if (other.id === decision.id || other.status !== 'accepted') return null;
    if (other.proposal.amends === decision.id)
      return other.kind === 'correction' ? 'Corrected by' : 'Amended by';
    if (other.proposal.replaces === decision.id) return 'Replaced by';
    if (
      revision.after.sections.some((target) => other.after.sections.some((s) => s.id === target.id))
    )
      return 'Related';
    return null;
  };
  const items = context.design.decisions.flatMap((d) => {
    const relation = relationTo(d);
    return relation
      ? [
          <div key={d.id} className={styles.item}>
            {relation}{' '}
            <button type="button" className={styles.link} onClick={() => context.openDecision(d)}>
              {d.id} · {d.proposal.title}
            </button>
          </div>,
        ]
      : [];
  });
  return <Group title="Related decisions" items={items} />;
}

interface ReviewProps {
  context: ProjectContext;
  decision: ProjectDecision;
  revision: DecisionRevision;
}

export function DecisionImpact({
  decision,
  context,
  revision,
  onOpenSession,
}: ReviewProps & { onOpenSession: (id: string) => void }) {
  const { proposal, affected } = revision;
  const prior = ancestors(proposal, context.design.decisions);
  function broadDependency(sessionId: string) {
    if (!prior.size) return;
    for (const snapshot of [revision.before, revision.after]) {
      for (const step of snapshot.steps) {
        if (step.sessionId !== sessionId) continue;
        const links = linksForStep(step.id, snapshot);
        const id = broadDecisionIds(context.design.decisions, links).find((id) => prior.has(id));
        if (id) return <div className={styles.label}>Linked to all of decision {id}.</div>;
      }
    }
  }
  return (
    <>
      <Group
        title="Affected sessions"
        items={affected.map((id) => (
          <div key={id} className={styles.item}>
            <button type="button" className={styles.link} onClick={() => onOpenSession(id)}>
              {context.sessionName(id)}
            </button>
            {broadDependency(id)}
          </div>
        ))}
      />
      <Related decision={decision} revision={revision} context={context} />
    </>
  );
}

export function Decisions({
  decision,
  context,
  revision,
  onRevision,
}: ReviewProps & { onRevision: (revision: number) => void }) {
  const shown = revision.revision;
  const draftKey = decision.id + ':' + shown;
  const { proposal } = revision;
  const count = decision.comments.length;
  const diff = useRef<HTMLHeadingElement>(null);
  const discussion = useRef<HTMLHeadingElement>(null);
  function jump(node: HTMLElement | null) {
    node?.focus({ preventScroll: true });
    node?.scrollIntoView?.({ block: 'start' });
  }
  return (
    <div
      key={draftKey}
      className={overview.sessionMain + ' ' + styles.decision}
      data-main-scroller
      data-part-column
      tabIndex={-1}
    >
      <section className={styles.block} data-part>
        <div className={styles.between}>
          <span className={styles.label}>
            {decision.kind === 'correction' ? 'Correction' : 'Decision'} {decision.id}
          </span>
          <button type="button" className={styles.link} onClick={() => jump(discussion.current)}>
            {count} {count === 1 ? 'comment' : 'comments'}
          </button>
        </div>
        <h2 ref={diff} data-decision-id={decision.id} tabIndex={-1}>
          {proposal.title}
        </h2>
        <div className={styles.row}>
          {decision.revision === shown ? decision.status : 'Superseded revision'} ·{' '}
          {context.author(decision)} · {new Date(revision.at).toLocaleString()}
          {decision.history.length > 0 ? (
            <select
              className={styles.select}
              aria-label="Proposal revision"
              value={shown}
              onChange={(e) => onRevision(Number(e.target.value))}
            >
              {[...decision.history, decision].map((r) => (
                <option key={r.revision} value={r.revision}>
                  Revision {r.revision}
                </option>
              ))}
            </select>
          ) : (
            ' · Revision ' + shown
          )}
        </div>
        {shown === decision.revision && decision.outcome && (
          <p>
            {decision.status} by{' '}
            {decision.outcome.sessionId
              ? (decision.outcome.mode === 'delegated' ? 'delegated reviewer' : 'proposing agent') +
                ' · ' +
                context.sessionName(decision.outcome.sessionId)
              : context.author({ ...decision.outcome, sessionId: null })}{' '}
            · {new Date(decision.outcome.at).toLocaleString()}
          </p>
        )}
        {shown !== decision.revision && (
          <div className={overview.attention} role="status">
            {decision.status === 'pending'
              ? 'This is an earlier proposal.'
              : 'Revision ' + decision.revision + ' was ' + decision.status + '.'}{' '}
            <Button size="sm" onClick={() => onRevision(decision.revision)}>
              Review revision {decision.revision}
            </Button>
          </div>
        )}
        <DesignMarkdown text={proposal.reason} />
        {proposal.alternatives && (
          <>
            <h3>Alternatives</h3>
            <DesignMarkdown text={proposal.alternatives} />
          </>
        )}
        {proposal.consequences && (
          <>
            <h3>Consequences</h3>
            <DesignMarkdown text={proposal.consequences} />
          </>
        )}
        {proposal.global && <p>Applies project-wide</p>}
        {!proposal.global &&
          context.design.decisions.find((d) => d.id === proposal.replaces)?.proposal.global && (
            <p>
              Replaces project-wide decision {proposal.replaces}. This decision applies to linked
              work.
            </p>
          )}
        <ReviewChanges revision={revision} context={context} />
      </section>
      <section className={styles.block} aria-label="Decision discussion" data-part>
        <div className={styles.between}>
          <h2 ref={discussion} tabIndex={-1}>
            Discussion
          </h2>
          <button type="button" className={styles.link} onClick={() => jump(diff.current)}>
            Back to diff
          </button>
        </div>
        <Discussion decision={decision} context={context} revision={revision} />
      </section>
    </div>
  );
}
