import type { PlanEdit, ProjectStep } from './model.ts';

export interface ProjectFile {
  id: string;
  version: number;
  name: string;
  size: number;
  digest: string;
  memberId: string;
  sessionId: string | null;
  at: number;
}

export interface DesignLinks {
  sectionIds: string[];
  decisionIds: string[];
  files: { fileId: string; version: number }[];
}
export interface DesignPhase {
  id: string;
  title: string;
  stepIds: string[];
  reason?: string;
  links: DesignLinks;
}
export interface DesignText {
  title: string;
  body: string;
  notes: string;
  global: boolean;
}
export interface DesignRevision extends DesignText {
  revision: number;
  reason: string;
  decisionId: string | null;
  at: number;
  memberId: string;
  sessionId: string | null;
}
export interface DesignSection extends DesignRevision {
  id: string;
  history: DesignRevision[];
}
export interface SectionEdit extends DesignText {
  sectionId: string;
  baseRevision: number;
}
export interface StepLinks {
  stepId: string;
  links: DesignLinks;
  reason: string;
}
export interface ReviewProposal {
  title: string;
  reason: string;
  alternatives: string;
  consequences: string;
  amends?: string;
  replaces?: string;
  sections: SectionEdit[];
  plan: (PlanEdit & { id?: string })[];
  phases?: DesignPhase[];
  links: StepLinks[];
  global?: boolean;
}
export interface ReviewSnapshot {
  sections: (DesignSection & { projectWide?: boolean })[];
  steps: ProjectStep[];
  phases: DesignPhase[];
  links: StepLinks[];
  summary: string;
}
export interface DecisionRevision {
  dependencyRevisions?: Record<string, number>;
  decisionTargets?: Record<string, string[]>;
  revision: number;
  proposal: ReviewProposal;
  before: ReviewSnapshot;
  after: ReviewSnapshot;
  affected: string[];
  at: number;
}
export interface DecisionComment {
  id: string;
  revision: number;
  at: number;
  text: string;
  memberId: string;
  sessionId: string | null;
  outcome?: 'accepted' | 'rejected';
  askAgent?: boolean;
  agentStatus?: 'pending' | 'failed' | 'answered';
  replyTo?: string;
  editId?: string;
}
export interface ProjectDecision extends DecisionRevision {
  id: string;
  kind: 'decision' | 'correction';
  status: 'pending' | 'accepted' | 'rejected';
  /** False when an unfinished agent review has returned to the owner. */
  reviewing?: boolean;
  outcome?: {
    memberId: string;
    at: number;
    changeId: string;
    mode?: 'delegated' | 'autonomous';
    sessionId?: string;
  };
  memberId: string;
  sessionId: string | null;
  history: DecisionRevision[];
  comments: DecisionComment[];
}
export interface ProjectDesign {
  publicationId?: string;
  publicationDigest?: string;
  sections: DesignSection[];
  decisions: ProjectDecision[];
  phases: DesignPhase[];
  links: StepLinks[];
  files: ProjectFile[];
}
export function emptyProjectDesign(): ProjectDesign {
  return { sections: [], decisions: [], phases: [], links: [], files: [] };
}
export type DesignCommand =
  | {
      kind: 'publish';
      requestId: string;
      summary: string;
      steps: { id: string; title: string; sessionId?: string | null }[];
      phases: DesignPhase[];
      sections: (DesignText & { id: string })[];
      links: StepLinks[];
    }
  | { kind: 'clarify'; sectionId: string; baseRevision: number; notes: string; reason: string }
  | { kind: 'propose'; proposal: ReviewProposal }
  | { kind: 'correct'; decisionId: string; reason: string; section: SectionEdit }
  | { kind: 'revise'; decisionId: string; revision: number; proposal: ReviewProposal }
  | {
      kind: 'comment';
      decisionId: string;
      revision: number;
      text: string;
      askAgent?: boolean;
      replyTo?: string;
      editId?: string;
    }
  | {
      kind: 'accept' | 'reject';
      decisionId: string;
      revision: number;
      text?: string;
      editId?: string;
    };
type FocusedSection = DesignSection & { projectWide: boolean };
export interface FocusedChange {
  global?: boolean;
  endsGlobalScope?: boolean;
  withdrawnSectionIds?: string[];
  summary?: { before: string; after: string };
  changeId: string;
  decisionId?: string;
  reason: string;
  stepIds: string[];
  sections: { before: FocusedSection | null; after: FocusedSection }[];
  steps: {
    before: ProjectStep | null;
    after: ProjectStep | null;
    beforeContext?: StepContext | null;
    afterContext?: StepContext | null;
  }[];
  links: (StepLinks & { phaseId?: string })[];
  amends?: string;
  replaces?: string;
  phases?: DesignPhase[];
}
export interface StepContext {
  position: number;
  phaseId?: string;
  phaseTitle?: string;
  phaseReason?: string;
  links: DesignLinks;
  sources?: FocusedChange['links'];
}

export function commentTargets(revision: DecisionRevision) {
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
  const remaining = new Set(revision.before.phases.map((phase) => phase.id));
  for (const [index, phase] of revision.after.phases.entries()) {
    if (JSON.stringify(revision.before.phases[index]) !== JSON.stringify(phase))
      targets.set(phase.id, phase.title);
    remaining.delete(phase.id);
  }
  for (const phase of revision.before.phases)
    if (remaining.has(phase.id)) targets.set(phase.id, phase.title);
  return targets;
}

export function decisionLinkKey(id: string, sectionIds: string[]) {
  return sectionIds.length ? JSON.stringify([id, ...[...new Set(sectionIds)].sort()]) : id;
}

export function broadDecisionIds(
  decisions: ProjectDecision[],
  links: Pick<DesignLinks, 'sectionIds' | 'decisionIds'>,
) {
  if (!links.sectionIds.length) return links.decisionIds;
  return links.decisionIds.filter((id) => {
    const choice = decisions.find((d) => d.id === id);
    return (
      choice && !choice.after.sections.some((section) => links.sectionIds.includes(section.id))
    );
  });
}

export function supersededDecisionIds(design: ProjectDesign) {
  const current = new Set(design.sections.map((s) => s.decisionId));
  const replaced = new Set<string>();
  for (const d of design.decisions) {
    if (d.status !== 'accepted') continue;
    if (d.proposal.replaces) replaced.add(d.proposal.replaces);
    if (d.kind === 'correction' && !current.has(d.id)) replaced.add(d.id);
  }
  return replaced;
}

export function decisionDependencies(design: ProjectDesign) {
  const accepted = design.decisions.filter((d) => d.status === 'accepted');
  const replaced = supersededDecisionIds(design);
  const successors = new Map<string, string[]>();
  for (const d of accepted) {
    const prior = d.proposal.amends ?? d.proposal.replaces;
    if (prior) {
      const children = successors.get(prior) ?? [];
      children.push(d.id);
      successors.set(prior, children);
    }
  }
  return (ids: string[], relevant = new Set<string>()) => {
    const broad = new Set(ids);
    for (const id of broad) for (const next of successors.get(id) ?? []) broad.add(next);
    return accepted.filter((d) => (relevant.has(d.id) || broad.has(d.id)) && !replaced.has(d.id));
  };
}

export function projectWideSectionIds(decisions: ProjectDecision[], replacing?: string) {
  const active = decisions.filter((d) => d.status === 'accepted' && d.kind === 'decision');
  const replaced = new Set(active.map((d) => d.proposal.replaces));
  if (replacing) replaced.add(replacing);
  return new Set(
    active.flatMap((d) =>
      d.proposal.global && !replaced.has(d.id) ? d.after.sections.map((section) => section.id) : [],
    ),
  );
}

export function stepDesign(
  design: ProjectDesign,
  links: Pick<DesignLinks, 'sectionIds' | 'decisionIds'>,
) {
  const shared = projectWideSectionIds(design.decisions);
  const sections = design.sections.filter(
    (s) => s.global || shared.has(s.id) || links.sectionIds.includes(s.id),
  );
  const relevant = new Set(links.decisionIds);
  for (const d of design.decisions) {
    if (
      d.proposal.global ||
      d.after.sections.some((target) => sections.some((section) => section.id === target.id))
    )
      relevant.add(d.id);
  }
  const decisions = decisionDependencies(design)(
    broadDecisionIds(design.decisions, links),
    relevant,
  );
  return { sections, decisions };
}
