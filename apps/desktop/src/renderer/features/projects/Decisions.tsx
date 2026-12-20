import { useRef, useState, type ReactNode } from 'react';
import type { DecisionRevision, ProjectDecision } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import overview from '../overview/Overview.module.css';
import view from './ProjectView.module.css';
import { ancestors, linksForStep, type ProjectContext } from './ProjectLinks.tsx';
import { Discussion, type Draft } from './ReviewDiscussion.tsx';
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
          </button>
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

interface Props {
  context: ProjectContext;
  selected: { id: string; revision: number } | null;
  onBack: () => void;
  onOpenSession: (id: string) => void;
}

export function Decisions({ selected, context, onBack, onOpenSession }: Props) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const { design } = context;
  const decision = design.decisions.find((d) => d.id === selected?.id);
  if (!decision || !selected)
    return (
      <>
        <div className={overview.main} data-main-scroller data-part-column tabIndex={-1}>
          <section data-part className={overview.card}>
            <h2 className={overview.heading}>Decisions and corrections</h2>
            {!design.decisions.length && <p className={overview.empty}>No changes proposed yet.</p>}
            <DecisionList context={context} decisions={design.decisions.toReversed()} />
          </section>
        </div>
        <aside className={view.side}>
          <p className={overview.muted}>
            Choose a proposal to review its changes, affected sessions and discussion.
          </p>
        </aside>
      </>
    );
  const draftKey = (revision: number) => decision.id + ':' + revision;
  return (
    <Review
      key={decision.id + ':' + selected.revision}
      draftFor={(n) => drafts[draftKey(n)] ?? { text: '', editId: '' }}
      saveDraft={(n, draft) => setDrafts((all) => ({ ...all, [draftKey(n)]: draft }))}
      context={context}
      decision={decision}
      initial={selected.revision}
      onBack={onBack}
      onOpenSession={onOpenSession}
    />
  );
}

function Review({
  decision,
  context,
  initial,
  onBack,
  onOpenSession,
  draftFor,
  saveDraft,
}: Omit<Props, 'selected'> & {
  decision: ProjectDecision;
  initial: number;
  draftFor: (n: number) => Draft;
  saveDraft: (n: number, draft: Draft) => void;
}) {
  const [shown, setShown] = useState(initial);

  const diff = useRef<HTMLHeadingElement>(null);
  const discussion = useRef<HTMLHeadingElement>(null);
  function jump(node: HTMLElement | null) {
    node?.focus({ preventScroll: true });
    node?.scrollIntoView?.({ block: 'start' });
  }
  const revision =
    decision.revision === shown ? decision : decision.history.find((r) => r.revision === shown);
  if (!revision)
    return (
      <p role="alert">
        That revision is unavailable.{' '}
        <button onClick={() => setShown(decision.revision)}>
          Review revision {decision.revision}
        </button>
      </p>
    );
  const { proposal, affected } = revision;
  const count = decision.comments.length;
  const prior = ancestors(proposal, context.design.decisions);
  function broadDependency(sessionId: string) {
    if (!prior.size) return;
    for (const snapshot of [revision!.before, revision!.after]) {
      for (const step of snapshot.steps) {
        if (step.sessionId !== sessionId) continue;
        const links = linksForStep(step.id, snapshot);
        if (links.sectionIds.length) continue;
        const id = links.decisionIds.find((id) => prior.has(id));
        if (id) return <div className={styles.label}>Linked to all of decision {id}.</div>;
      }
    }
  }
  return (
    <>
      <div key={shown} className={overview.main} data-main-scroller data-part-column tabIndex={-1}>
        <section className={overview.card + ' ' + styles.block} data-part>
          <div className={styles.between}>
            <Button size="sm" variant="ghost" onClick={onBack}>
              All decisions
            </Button>
            <button type="button" className={styles.link} onClick={() => jump(discussion.current)}>
              {count} {count === 1 ? 'comment' : 'comments'}
            </button>
          </div>
          <h2 ref={diff} tabIndex={-1}>
            {decision.kind === 'correction' ? 'Correction' : 'Decision'} {decision.id} ·{' '}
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
                onChange={(e) => setShown(Number(e.target.value))}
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
              {decision.status} by {context.author({ ...decision.outcome, sessionId: null })} ·{' '}
              {new Date(decision.outcome.at).toLocaleString()}
            </p>
          )}
          {shown !== decision.revision && (
            <div className={overview.attention} role="status">
              {decision.status === 'pending'
                ? 'This is an earlier proposal.'
                : 'Revision ' + decision.revision + ' was ' + decision.status + '.'}{' '}
              <Button size="sm" onClick={() => setShown(decision.revision)}>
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
          <ReviewChanges revision={revision} context={context} />
        </section>
        <section
          className={overview.card + ' ' + styles.block}
          aria-label="Decision discussion"
          data-part
        >
          <div className={styles.between}>
            <h2 ref={discussion} tabIndex={-1}>
              Discussion
            </h2>
            <button type="button" className={styles.link} onClick={() => jump(diff.current)}>
              Back to diff
            </button>
          </div>
          <Discussion
            decision={decision}
            context={context}
            revision={revision}
            draft={draftFor(shown)}
            setDraft={(value) => saveDraft(shown, value)}
          />
        </section>
      </div>
      <aside className={view.side} data-part-column>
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
      </aside>
    </>
  );
}
