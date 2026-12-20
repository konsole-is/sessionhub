import { useState, useLayoutEffect, useRef } from 'react';
import type { DesignRevision, DesignSection, ProjectStep } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import overview from '../overview/Overview.module.css';
import view from './ProjectView.module.css';
import { DesignMarkdown } from './DesignMarkdown.tsx';
import { linksForStep, type ProjectContext } from './ProjectLinks.tsx';
import styles from './ProjectReview.module.css';

export function DesignSections({
  context,
  steps,
  selected,
}: {
  context: ProjectContext;
  steps: ProjectStep[];
  selected: string | null;
}) {
  const { design, openSection } = context;
  return (
    <>
      <div
        key={selected}
        className={overview.main}
        data-main-scroller
        data-part-column
        tabIndex={-1}
      >
        {!design.sections.length && (
          <p className={overview.empty}>No design has been published yet.</p>
        )}
        {design.sections.map((section) => (
          <Section
            key={section.id}
            context={context}
            section={section}
            steps={steps}
            selected={selected === section.id}
          />
        ))}
      </div>
      <aside className={view.side} data-part-column>
        <section data-part>
          <h2 className={overview.heading}>Sections</h2>
          {design.sections.map((s) => (
            <div key={s.id} className={styles.item}>
              <button
                type="button"
                className={styles.link}
                aria-current={selected === s.id}
                onClick={() => openSection(s.id)}
              >
                {s.title} · v{s.revision}
              </button>
            </div>
          ))}
        </section>
      </aside>
    </>
  );
}

function Section({
  context,
  section,
  steps,
  selected,
}: {
  context: ProjectContext;
  section: DesignSection;
  steps: ProjectStep[];
  selected: boolean;
}) {
  const [expanded, setExpanded] = useState(selected);
  const target = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!selected) return;
    target.current?.focus({ preventScroll: true });
    target.current?.scrollIntoView?.({ block: 'start' });
  }, [selected]);
  const dependent = steps.filter(
    (step) =>
      section.global || linksForStep(step.id, context.design).sectionIds.includes(section.id),
  );
  return (
    <section
      aria-label={section.title}
      tabIndex={-1}
      data-part
      ref={target}
      className={overview.card + ' ' + styles.block}
    >
      <div className={styles.between}>
        <h2>{section.title}</h2>
        <span className={styles.label}>
          {section.global && 'Project-wide · '}v{section.revision}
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
      {dependent.length > 0 && (
        <div className={styles.row}>
          Used by
          {dependent.map((step) => (
            <button
              type="button"
              key={step.id}
              className={styles.link}
              onClick={() => context.openStep(step.id)}
            >
              {step.title}
            </button>
          ))}
        </div>
      )}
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
