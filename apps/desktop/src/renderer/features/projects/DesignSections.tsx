import { useState } from 'react';
import { projectWideSectionIds } from '@sessionhub/protocol';
import type { DesignRevision, DesignSection, ProjectStep } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import overview from '../overview/Overview.module.css';
import { DesignMarkdown } from './DesignMarkdown.tsx';
import { linksForStep, type ProjectContext } from './ProjectLinks.tsx';
import styles from './ProjectReview.module.css';

export function DesignReferences({
  context,
  section,
  steps,
}: {
  context: ProjectContext;
  section: DesignSection;
  steps: ProjectStep[];
}) {
  const shared = section.global || projectWideSectionIds(context.design.decisions).has(section.id);
  const dependent = steps.filter(
    (step) => shared || linksForStep(step.id, context.design).sectionIds.includes(section.id),
  );
  const decisions = context.design.decisions.filter((d) =>
    d.after.sections.some((s) => s.id === section.id),
  );
  return (
    <>
      <h2 className={overview.heading}>Used by</h2>
      {!dependent.length && <p className={overview.muted}>No linked steps.</p>}
      {dependent.map((step) => (
        <div key={step.id} className={styles.item}>
          <button className={styles.link} onClick={() => context.openStep(step.id)}>
            {step.title}
          </button>
          {step.sessionId && (
            <div className={styles.label}>{context.sessionName(step.sessionId)}</div>
          )}
        </div>
      ))}
      <h2 className={overview.heading}>Decisions</h2>
      {!decisions.length && <p className={overview.muted}>No linked decisions.</p>}
      {decisions.toReversed().map((d) => (
        <div key={d.id} className={styles.item}>
          <button className={styles.link} onClick={() => context.openDecision(d)}>
            {d.id} · {d.proposal.title}
          </button>
          <div className={styles.label}>{d.status}</div>
        </div>
      ))}
    </>
  );
}

export function DesignSectionView({
  context,
  section,
}: {
  context: ProjectContext;
  section: DesignSection;
}) {
  const [expanded, setExpanded] = useState(true);
  const shared = section.global || projectWideSectionIds(context.design.decisions).has(section.id);
  return (
    <section aria-label={section.title} tabIndex={-1} data-part className={styles.block}>
      <div className={styles.between}>
        <h2>{section.title}</h2>
        <span className={styles.label}>
          {shared && 'Project-wide · '}v{section.revision}
        </span>
      </div>
      {expanded ? (
        <Text revision={section} />
      ) : (
        <p className={styles.summary}>
          {section.body.slice(0, 240)}
          {section.body.length > 240 ? '…' : ''}
        </p>
      )}
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? 'Show less' : 'Show more'}
      </Button>
      <Byline context={context} revision={section} />
      {section.history.length > 0 && (
        <details>
          <summary>Revision history</summary>
          {section.history.toReversed().map((revision) => (
            <details key={revision.revision}>
              <summary>
                v{revision.revision} · {revision.title} · {revision.reason}
              </summary>
              <Byline context={context} revision={revision} />
              <Text revision={revision} />
            </details>
          ))}
        </details>
      )}
    </section>
  );
}

function Byline({ context, revision }: { context: ProjectContext; revision: DesignRevision }) {
  const decision = context.design.decisions.find((d) => d.id === revision.decisionId);
  return (
    <div className={styles.row}>
      {context.author(revision)} · {new Date(revision.at).toLocaleString()} · {revision.reason}
      {decision && (
        <button
          type="button"
          className={styles.link}
          onClick={() => context.openDecision(decision)}
        >
          {decision.id} · {decision.proposal.title}
        </button>
      )}
    </div>
  );
}

function Text({ revision }: { revision: DesignRevision }) {
  return (
    <>
      <DesignMarkdown text={revision.body} />
      {revision.notes && (
        <div className={styles.notes}>
          <h3>Supporting notes and examples</h3>
          <DesignMarkdown text={revision.notes} />
        </div>
      )}
    </>
  );
}
