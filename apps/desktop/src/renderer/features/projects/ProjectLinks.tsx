import { stepDesign } from '@sessionhub/protocol';
import type {
  DesignLinks,
  ReviewProposal,
  DesignPhase,
  ProjectDecision,
  ProjectDesign,
  ProjectFile,
  StepLinks,
} from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import { StepLinkRow } from '../overview/StepLinkRow.tsx';
import type { ReviewTag } from './openedRevisions.ts';
import styles from './ProjectReview.module.css';

export interface ProjectContext {
  projectId: string;
  design: ProjectDesign;
  sessionName: (id: string) => string;
  openSession: (id: string) => void;
  inProject: (sessionId: string) => boolean;
  reviewTag: (decision: ProjectDecision) => ReviewTag | null;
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

/** Marks a decision awaiting review and shows who is reviewing it. */
export function DecisionTag({
  decision,
  context,
}: {
  decision: ProjectDecision;
  context: ProjectContext;
}) {
  const tag = context.reviewTag(decision);
  return (
    tag && (
      <Badge small tone={tag === 'New' ? 'attention' : 'neutral'}>
        {tag}
      </Badge>
    )
  );
}

export const number = (n: number) => String(n).padStart(2, '0');
export const stepCount = (n: number) => n + (n === 1 ? ' step' : ' steps');

export function StepReferences({
  context,
  links,
  onNavigate,
}: {
  context: ProjectContext;
  links: DesignLinks;
  onNavigate: () => void;
}) {
  const { design, openSection, openDecision, openFile, author } = context;
  const { sections, decisions: choices } = stepDesign(design, links);
  const files = design.files.filter((file) =>
    links.files.some((ref) => ref.fileId === file.id && ref.version === file.version),
  );
  return (
    <>
      {sections.length > 0 && (
        <StepLinkRow label="Design">
          {sections.map((s) => (
            <button
              type="button"
              className={styles.link}
              key={s.id}
              onClick={() => {
                onNavigate();
                openSection(s.id);
              }}
            >
              {s.title} · v{s.revision}
            </button>
          ))}
        </StepLinkRow>
      )}
      {choices.length > 0 && (
        <StepLinkRow label="Decisions">
          {choices.map((d) => (
            <button
              type="button"
              className={styles.link}
              key={d.id}
              onClick={() => {
                onNavigate();
                openDecision(d);
              }}
            >
              {d.id} · {d.proposal.title}
            </button>
          ))}
        </StepLinkRow>
      )}
      {files.length > 0 && (
        <StepLinkRow label="Shared files">
          {files.map((file) => (
            <button
              type="button"
              className={styles.link}
              key={file.id + ':' + file.version}
              onClick={() => {
                onNavigate();
                openFile(file);
              }}
            >
              {file.name} · v{file.version} · {author(file)}
            </button>
          ))}
        </StepLinkRow>
      )}
    </>
  );
}
