import { memo, useState } from 'react';
import { DesignMarkdown } from './DesignMarkdown.tsx';
import type {
  DecisionRevision,
  DesignPhase,
  ProjectStep,
  ReviewSnapshot,
  DesignLinks,
} from '@sessionhub/protocol';
import { decisionLinkKey } from '@sessionhub/protocol';
import { number, stepCount, type ProjectContext } from './ProjectLinks.tsx';
import { align, diffLines, needsSource } from './reviewDiff.ts';
import styles from './ProjectReview.module.css';

const Diff = memo(function Diff({ before, after }: { before: string; after: string }) {
  const [source, setSource] = useState(
    () => before !== after && (needsSource(before) || needsSource(after)),
  );
  return (
    <div className={styles.diff}>
      <button className={styles.link} type="button" onClick={() => setSource(!source)}>
        {source ? 'Show rendered changes' : 'Show source diff'}
      </button>
      {source ? (
        <pre className={styles.code}>
          {diffLines(before, after).map((text, i) => (
            <span key={i} data-sign={text[0]}>
              {text}
              {'\n'}
            </span>
          ))}
        </pre>
      ) : (
        <DesignMarkdown text={after} before={before} />
      )}
    </div>
  );
});

function phases(snapshot: ReviewSnapshot): DesignPhase[] {
  const included = new Set(snapshot.phases.flatMap((p) => p.stepIds));
  const other = snapshot.steps.map((s) => s.id).filter((id) => !included.has(id));
  if (!other.length) return snapshot.phases;
  return [
    ...snapshot.phases,
    {
      id: '',
      title: snapshot.phases.length ? 'Ungrouped' : 'Plan',
      stepIds: other,
      links: { sectionIds: [], decisionIds: [], files: [] },
    },
  ];
}

function LinkChanges({
  context,
  links,
  inherited = [],
  revision,
  removed = false,
}: {
  context: ProjectContext;
  links: DesignLinks;
  inherited?: string[] | undefined;
  revision: DecisionRevision;
  removed?: boolean;
}) {
  const { design } = context;
  const snapshot = removed ? revision.before : revision.after;
  return (
    <div className={styles.row}>
      {links.sectionIds.map((id) => {
        const changed = snapshot.sections.find((s) => s.id === id);
        const section = changed ?? design.sections.find((s) => s.id === id);
        const pinned = revision.dependencyRevisions?.[id];
        if (!changed && pinned && section?.revision !== pinned) {
          const reviewed = section?.history.find((item) => item.revision === pinned);
          if (!reviewed)
            return (
              <span key={id}>
                Design · {id} · v{pinned} unavailable
              </span>
            );
          return (
            <details key={id}>
              <summary className={styles.link}>
                Design · {reviewed.title} · v{pinned}
              </summary>
              <DesignMarkdown text={reviewed.body} />
              {reviewed.notes && <DesignMarkdown text={reviewed.notes} />}
              <button type="button" className={styles.link} onClick={() => context.openSection(id)}>
                Open current design
              </button>
            </details>
          );
        }
        return (
          <button
            type="button"
            key={id}
            className={styles.link}
            onClick={() => {
              if (!changed) return context.openSection(id);
              const target = document.getElementById('review-section-' + id);
              target?.focus();
              target?.scrollIntoView?.({ block: 'start' });
            }}
          >
            Design · {section?.title ?? id}
          </button>
        );
      })}
      {links.decisionIds.flatMap((id) =>
        (
          revision.decisionTargets?.[decisionLinkKey(id, [...links.sectionIds, ...inherited])] ??
          revision.decisionTargets?.[id] ?? [id]
        ).map((target) => {
          const d = design.decisions.find((choice) => choice.id === target);
          return (
            d && (
              <button
                type="button"
                key={id + '/' + target}
                className={styles.link}
                onClick={() => context.openDecision(d)}
              >
                Decision {id}
                {target !== id && (d.kind === 'correction' ? ' → Correction ' : ' → ') + target}
              </button>
            )
          );
        }),
      )}
      {links.files.map((ref) => {
        const file = design.files.find(
          (item) => item.id === ref.fileId && item.version === ref.version,
        );
        return (
          file && (
            <button
              type="button"
              key={file.id + ':' + file.version}
              className={styles.link}
              onClick={() => context.openFile(file)}
            >
              {file.name} · v{file.version} · {context.author(file)}
            </button>
          )
        );
      })}
    </div>
  );
}

function phaseRows(source: ReviewSnapshot, phase?: DesignPhase) {
  const result: { step: ProjectStep; links?: DesignLinks; reason?: string }[] = [];
  for (const id of phase?.stepIds ?? []) {
    const step = source.steps.find((item) => item.id === id);
    const link = source.links.find((item) => item.stepId === id);
    if (step) result.push({ step, links: link?.links, reason: link?.reason });
  }
  return result;
}

function Phase({
  revision,
  context,
  from,
  to,
  prior,
  next,
}: {
  revision: DecisionRevision;
  context: ProjectContext;
  from: number | null;
  to: number | null;
  prior: DesignPhase | undefined;
  next: DesignPhase | undefined;
}) {
  const oldRows = phaseRows(revision.before, prior);
  const newRows = phaseRows(revision.after, next);
  const changed =
    JSON.stringify([prior, oldRows]) !== JSON.stringify([next, newRows]) || from !== to;
  const title = (p: DesignPhase, i: number) =>
    number(i + 1) + ' · ' + p.title + ' · ' + stepCount(p.stepIds.length);
  const previousTitle = prior && title(prior, from!);
  const currentTitle = next && title(next, to!);
  const hadLinks =
    prior &&
    prior.links.sectionIds.length + prior.links.decisionIds.length + prior.links.files.length > 0;
  const changedLinks =
    prior?.reason !== next?.reason || JSON.stringify(prior?.links) !== JSON.stringify(next?.links);
  const row = (entry: (typeof oldRows)[number], i: number, sign: string) => (
    <li key={sign + i} data-sign={sign}>
      <span>
        {sign} {number(i + 1)}
      </span>
      <div>
        {entry.step.title} ·{' '}
        {entry.step.sessionId ? context.sessionName(entry.step.sessionId) : 'Unassigned'}
        {entry.links && (
          <LinkChanges
            links={entry.links}
            removed={sign === '-'}
            inherited={(sign === '-' ? prior : next)?.links.sectionIds}
            revision={revision}
            context={context}
          />
        )}
        {entry.reason && <small>{entry.reason}</small>}
      </div>
    </li>
  );
  return (
    <details open={changed}>
      <summary>
        {previousTitle && previousTitle !== currentTitle && <del>{previousTitle}</del>}
        {previousTitle && currentTitle && previousTitle !== currentTitle && ' → '}
        {currentTitle}
      </summary>
      {prior && changedLinks && (prior.reason || hadLinks) && (
        <div data-sign="-">
          − {hadLinks ? 'Phase links' : 'Phase reason'}
          <LinkChanges context={context} links={prior.links} revision={revision} removed />
          {prior.reason && <small>{prior.reason}</small>}
        </div>
      )}
      {next && (
        <div data-sign={changedLinks ? '+' : ' '}>
          <LinkChanges context={context} links={next.links} revision={revision} />
          {next.reason && <small>{next.reason}</small>}
        </div>
      )}
      <ol className={styles.steps}>
        {align(
          oldRows.map((r) => r.step.id),
          newRows.map((r) => r.step.id),
        ).flatMap(([i, j]) => {
          if (i === null) return [row(newRows[j!]!, j!, '+')];
          if (j === null) return [row(oldRows[i]!, i, '-')];
          return JSON.stringify(oldRows[i]) === JSON.stringify(newRows[j])
            ? [row(newRows[j]!, j, ' ')]
            : [row(oldRows[i]!, i, '-'), row(newRows[j]!, j, '+')];
        })}
      </ol>
    </details>
  );
}

export function ReviewChanges({
  revision,
  context,
}: {
  revision: DecisionRevision;
  context: ProjectContext;
}) {
  const { before, after, proposal } = revision;
  const oldPhases = phases(before);
  const newPhases = phases(after);
  return (
    <>
      {after.sections.map((section) => {
        const old = before.sections.find((s) => s.id === section.id);
        return (
          <section tabIndex={-1} id={'review-section-' + section.id} key={section.id}>
            <h3>
              {old && old.title !== section.title && <del>{old.title} </del>}
              {section.title} · {old ? 'v' + old.revision : 'New'} → v{section.revision}
            </h3>
            {Boolean(old?.global) !== section.global && (
              <p>
                {section.global
                  ? 'Section marked project-wide'
                  : 'Project-wide flag removed from this section'}
              </p>
            )}
            {(old?.projectWide ?? old?.global) &&
              (section.projectWide ?? section.global) &&
              !proposal.global && <p>This section remains project-wide.</p>}
            <Diff before={old?.body ?? ''} after={section.body} />
            {old?.notes !== section.notes && (
              <>
                <h4>Supporting notes</h4>
                <Diff before={old?.notes ?? ''} after={section.notes} />
              </>
            )}
            {context.design.sections.some((s) => s.id === section.id) && (
              <button
                type="button"
                className={styles.link}
                onClick={() => context.openSection(section.id)}
              >
                Open current design
              </button>
            )}
          </section>
        );
      })}
      {before.summary !== after.summary && (
        <>
          <h3>Summary</h3>
          <Diff before={before.summary} after={after.summary} />
        </>
      )}
      {(proposal.plan.length > 0 || proposal.phases || proposal.links.length > 0) && (
        <>
          <h3>Plan</h3>
          {align(
            oldPhases.map((p) => p.id),
            newPhases.map((p) => p.id),
          ).map(([from, to], i) => (
            <Phase
              key={i}
              revision={revision}
              context={context}
              from={from}
              to={to}
              prior={from === null ? undefined : oldPhases[from]}
              next={to === null ? undefined : newPhases[to]}
            />
          ))}
        </>
      )}
    </>
  );
}
