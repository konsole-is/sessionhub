import type {
  DesignLinks,
  ReviewProposal,
  DesignPhase,
  ProjectDecision,
  ProjectDesign,
  ProjectFile,
  ProjectStep,
  StepLinks,
} from '@sessionhub/protocol';
import styles from './ProjectReview.module.css';

export interface ProjectContext {
  projectId: string;
  design: ProjectDesign;
  sessionName: (id: string) => string;
  author: (by: { memberId: string; sessionId: string | null }) => string;
  openFile: (file: ProjectFile) => void;
  openSection: (id: string) => void;
  openDecision: (decision: ProjectDecision) => void;
  openStep: (id: string) => void;
}

export function linksForStep(
  stepId: string,
  source: { phases: DesignPhase[]; links: StepLinks[] },
) {
  const phase = source.phases.find((item) => item.stepIds.includes(stepId));
  const direct = source.links.find((item) => item.stepId === stepId);
  const links = [phase?.links, direct?.links].filter((item) => item !== undefined);
  const files = links.flatMap((item) => item.files);
  return {
    sectionIds: [...new Set(links.flatMap((item) => item.sectionIds))],
    decisionIds: [...new Set(links.flatMap((item) => item.decisionIds))],
    files: [...new Map(files.map((file) => [file.fileId + ':' + file.version, file])).values()],
  };
}

export function ancestors(proposal: ReviewProposal, decisions: ProjectDecision[]) {
  const prior = new Set<string>();
  let id = proposal.amends ?? proposal.replaces;
  while (id && !prior.has(id)) {
    prior.add(id);
    const parent = decisions.find((d) => d.id === id)?.proposal;
    id = parent?.amends ?? parent?.replaces;
  }
  return prior;
}

export function PlanPhase({ step, design }: { step: ProjectStep; design: ProjectDesign }) {
  const phase = design.phases.find((item) => item.stepIds.includes(step.id));
  if (!phase) return null;
  const index = phase.stepIds.indexOf(step.id);
  return (
    <div className={styles.label}>
      {index === 0 && (
        <strong>
          {phase.title} · {stepCount(phase.stepIds.length)} ·{' '}
        </strong>
      )}
      Step {number(index + 1)}
    </div>
  );
}

export const number = (n: number) => String(n).padStart(2, '0');
export const stepCount = (n: number) => n + (n === 1 ? ' step' : ' steps');

export function StepReferences({
  context,
  links,
}: {
  context: ProjectContext;
  links: DesignLinks;
}) {
  const { design, openSection, openDecision, openFile, author } = context;
  const sections = design.sections.filter((s) => links.sectionIds.includes(s.id) || s.global);
  const choices = design.decisions.filter(
    (d) =>
      d.status === 'accepted' &&
      (links.decisionIds.includes(d.id) ||
        d.proposal.global ||
        (!links.sectionIds.length &&
          links.decisionIds.length > 0 &&
          links.decisionIds.some((id) => ancestors(d.proposal, design.decisions).has(id))) ||
        d.after.sections.some((target) => sections.some((section) => section.id === target.id))),
  );
  const files = design.files.filter((file) =>
    links.files.some((ref) => ref.fileId === file.id && ref.version === file.version),
  );
  return (
    <>
      {sections.length > 0 && (
        <div className={styles.row}>
          Design
          {sections.map((s) => (
            <button
              type="button"
              className={styles.link}
              key={s.id}
              onClick={() => openSection(s.id)}
            >
              {s.title} · v{s.revision}
            </button>
          ))}
        </div>
      )}
      {choices.length > 0 && (
        <div className={styles.row}>
          Decisions
          {choices.map((d) => (
            <button
              type="button"
              className={styles.link}
              key={d.id}
              onClick={() => openDecision(d)}
            >
              {d.id} · {d.proposal.title}
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className={styles.row}>
          Shared files
          {files.map((file) => (
            <button
              type="button"
              className={styles.link}
              key={file.id + ':' + file.version}
              onClick={() => openFile(file)}
            >
              {file.name} · v{file.version} · {author(file)}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
