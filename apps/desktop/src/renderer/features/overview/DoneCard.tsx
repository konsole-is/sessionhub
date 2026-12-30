import type { ProjectAlertItem, ProjectReviewAnswer, Session } from '@sessionhub/protocol';
import { useProject } from '../../api/queries.ts';
import { isDone } from '../../components/sessionState.ts';
import { LinkLabel, type PhaseLinkContext } from './Phases.tsx';
import styles from './DoneCard.module.css';

/** Opens a project, at `item` when it is given. */
export type OpenProject = (projectId: string, item?: ProjectAlertItem) => void;

/** A link to the decision of an answer, for as long as it waits for the owner. */
function WaitingDecision({
  projectId,
  decisionId,
  onOpenProject,
}: {
  projectId: string;
  decisionId: string;
  onOpenProject: OpenProject;
}) {
  const { data } = useProject(projectId);
  const decision = data?.design?.decisions.find((one) => one.id === decisionId);
  if (decision?.status !== 'pending') return null;
  const { revision } = decision;
  return (
    <button
      type="button"
      className={styles.link}
      onClick={() => onOpenProject(projectId, { kind: 'decision', decisionId, revision })}
    >
      {decision.kind === 'correction' ? 'Correction' : 'Decision'} {decisionId} waits for you
    </button>
  );
}

function ProjectAnswers({
  answers,
  projectId,
  onOpenProject,
}: {
  answers: ProjectReviewAnswer[];
  projectId: string | null;
  onOpenProject: OpenProject | undefined;
}) {
  return (
    <>
      <h3 className={styles.subheading}>Project</h3>
      <ul className={styles.items}>
        {answers.map(({ item, answer, note, decisionId }, index) => (
          <li key={index}>
            <span className={styles.item}>{item}</span>
            <span className={styles.detail}>
              {answer === 'updated' ? 'Updated' : 'Unchanged'} · {note}
            </span>
            {decisionId && projectId && onOpenProject && (
              <WaitingDecision
                projectId={projectId}
                decisionId={decisionId}
                onOpenProject={onOpenProject}
              />
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The report of a session whose agent said that the work is done: each item that was asked
 * for with what was delivered, each item that was left out with why, what changed for the
 * project, and the summary.
 */
export function DoneCard({
  session,
  links,
  onOpenProject,
}: {
  session: Session;
  links: PhaseLinkContext;
  onOpenProject?: OpenProject | undefined;
}) {
  const report = session.done;
  if (!report || !isDone(session)) return null;
  return (
    <section className={styles.done} aria-label="Done">
      <h2 className={styles.heading}>Done</h2>
      <p className={styles.summary}>{report.summary}</p>
      {report.delivered.length > 0 && (
        <>
          <h3 className={styles.subheading}>Delivered</h3>
          <ul className={styles.items}>
            {report.delivered.map((entry, index) => (
              <li key={index}>
                <span className={styles.item}>{entry.item}</span>
                <span className={styles.detail}>{entry.delivered}</span>
                {(entry.links ?? []).map((link, linkIndex) => (
                  <LinkLabel key={linkIndex} link={link} context={links} />
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
      {report.leftOut.length > 0 && (
        <>
          <h3 className={styles.subheading}>Left out</h3>
          <ul className={styles.items}>
            {report.leftOut.map((entry, index) => (
              <li key={index}>
                <span className={styles.item}>{entry.item}</span>
                <span className={styles.detail}>{entry.reason}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {(report.projectReview ?? []).length > 0 && (
        <ProjectAnswers
          answers={report.projectReview ?? []}
          projectId={session.projectId ?? null}
          onOpenProject={onOpenProject}
        />
      )}
    </section>
  );
}
