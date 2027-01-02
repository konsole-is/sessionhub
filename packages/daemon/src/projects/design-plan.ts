import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  RpcError,
  type DesignLinks,
  type ProjectDesign,
  type ProjectStep,
  type ProjectView,
  type ReviewProposal,
  type StepLinks,
} from '@sessionhub/protocol';
import type { AppliedPlanChange, AppliedPlanEdit } from './project-events.ts';

/** Use the pre-edit step order. Moving a step gives it the phase of its new predecessor. */
export function reconcileDesignPlan(
  design: ProjectDesign,
  steps: ProjectStep[],
  changes: AppliedPlanChange[],
): ProjectDesign {
  if (!design.publicationId) return design;
  const phases = design.phases.map((phase) => ({ ...phase, stepIds: phase.stepIds.slice() }));
  if (!phases.length)
    phases.push({
      id: 'plan',
      title: 'Plan',
      stepIds: steps.map((step) => step.id),
      links: emptyLinks(),
    });
  const removed = new Set<string>();
  for (const change of changes) {
    if (change.kind !== 'add' && change.kind !== 'move' && change.kind !== 'remove') continue;
    const id = change.kind === 'add' ? change.id : change.stepId;
    if (change.kind === 'move' && change.after === id) continue;
    if (change.kind !== 'add') {
      const current = phases.find((phase) => phase.stepIds.includes(id));
      if (!current) continue;
      current.stepIds.splice(current.stepIds.indexOf(id), 1);
    }
    if (change.kind === 'remove') {
      removed.add(id);
      continue;
    }
    const after = change.after;
    if (after === null) phases[0]!.stepIds.unshift(id);
    else {
      const target = phases.find((phase) => phase.stepIds.includes(after));
      if (target) target.stepIds.splice(target.stepIds.indexOf(after) + 1, 0, id);
      else phases.at(-1)!.stepIds.push(id);
    }
  }
  if (removed.size === 0 && isDeepStrictEqual(phases, design.phases)) return design;
  return { ...design, phases, links: design.links.filter((link) => !removed.has(link.stepId)) };
}

export function emptyLinks(): DesignLinks {
  return { sectionIds: [], decisionIds: [], files: [] };
}

export function invalid(message: string): never {
  throw new RpcError(message, 'invalid');
}

function unique(values: string[], kind: string): void {
  if (new Set(values).size !== values.length) invalid(`Repeated ${kind}.`);
}

function validateLinks(links: DesignLinks, design: ProjectDesign, decisionId?: string): void {
  unique(links.sectionIds, 'section dependency');
  unique(links.decisionIds, 'decision dependency');
  unique(
    links.files.map((file) => JSON.stringify([file.fileId, file.version])),
    'file dependency',
  );
  for (const id of links.sectionIds)
    if (!design.sections.some((section) => section.id === id)) invalid(`Unknown section ${id}.`);
  for (const id of links.decisionIds) {
    if (id === decisionId) continue;
    const target = design.decisions.find((d) => d.id === id);
    if (target?.status !== 'accepted') invalid(`Unknown accepted decision ${id}.`);
    if (target.kind === 'correction')
      invalid(`Correction ${id} records a fix. Link to decision ${target.proposal.amends}.`);
  }
  for (const { fileId, version } of links.files)
    if (!design.files.some((file) => file.id === fileId && file.version === version))
      invalid(`Unknown file ${fileId} version ${version}.`);
}

export function validatePlan(
  design: ProjectDesign,
  steps: ProjectStep[],
  decisionId?: string,
): void {
  unique(
    design.phases.map((phase) => phase.id),
    'phase',
  );
  const ids = steps.map((step) => step.id);
  if (
    !isDeepStrictEqual(
      design.phases.flatMap((phase) => phase.stepIds),
      ids,
    )
  )
    invalid('Each step must appear once in the phases, in plan order.');
  for (const phase of design.phases) validateLinks(phase.links, design, decisionId);
  unique(
    design.links.map((link) => link.stepId),
    'step link',
  );
  for (const link of design.links) {
    if (!ids.includes(link.stepId)) invalid(`Unknown step ${link.stepId}.`);
    if (!link.reason.trim()) invalid('Give a reason for each new dependency.');
    validateLinks(link.links, design, decisionId);
  }
}

/** Resolve local names once. Each review keeps those IDs through acceptance. */
export function resolveProposal(
  view: ProjectView,
  design: ProjectDesign,
  proposal: ReviewProposal,
  changeId: string,
): ReviewProposal {
  for (const { links, reason } of proposal.phases ?? []) {
    if (
      (links.sectionIds.length || links.decisionIds.length || links.files.length) &&
      !reason?.trim()
    )
      invalid('Give a reason for the links on each phase.');
  }
  const aliases = (kind: string, keys: string[], existing: string[]) => {
    unique(keys, kind);
    const ids = new Map<string, string>();
    for (const key of keys) {
      if (!key.trim() || existing.includes(key)) invalid(`Invalid new ${kind} ID ${key}.`);
      const seed = JSON.stringify([view.project.id, changeId, kind, key]);
      ids.set(key, createHash('sha256').update(seed).digest('hex').slice(0, 32));
    }
    return (id: string) => ids.get(id) ?? id;
  };
  unique(
    proposal.sections.map((edit) => edit.sectionId),
    'section edit',
  );
  unique(
    proposal.links.map((edit) => edit.stepId),
    'step link edit',
  );
  const sectionId = aliases(
    'section',
    proposal.sections.filter((edit) => edit.baseRevision === 0).map((edit) => edit.sectionId),
    design.sections.map((section) => section.id),
  );
  const plan = proposal.plan.map((change, i) =>
    change.kind === 'add' ? { ...change, id: change.id ?? `step-${i}` } : change,
  );
  const stepId = aliases(
    'step',
    plan.flatMap((change) => (change.kind === 'add' ? [change.id!] : [])),
    view.steps.map((step) => step.id),
  );
  const phaseId = aliases(
    'phase',
    (proposal.phases ?? [])
      .map((p) => p.id)
      .filter((id) => !design.phases.some((p) => p.id === id)),
    [],
  );
  const resolve = (links: DesignLinks) => ({
    ...links,
    sectionIds: links.sectionIds.map(sectionId),
  });
  return {
    ...proposal,
    sections: proposal.sections.map((edit) => ({ ...edit, sectionId: sectionId(edit.sectionId) })),
    plan: plan.map((change) => {
      if (change.kind === 'summary') return change;
      const after = (id: string | null) => (id === null ? null : stepId(id));
      if (change.kind === 'add')
        return { ...change, id: stepId(change.id!), after: after(change.after) };
      if (change.kind === 'move')
        return { ...change, stepId: stepId(change.stepId), after: after(change.after) };
      return { ...change, stepId: stepId(change.stepId) };
    }),
    ...(proposal.phases && {
      phases: proposal.phases.map((phase) => ({
        ...phase,
        id: phaseId(phase.id),
        links: resolve(phase.links),
        stepIds: phase.stepIds.map(stepId),
      })),
    }),
    links: proposal.links.map((link) => ({
      ...link,
      stepId: stepId(link.stepId),
      links: resolve(link.links),
    })),
  };
}

export function stepChanges(proposal: ReviewProposal): AppliedPlanEdit[] {
  return proposal.plan.map((change) =>
    change.kind === 'add' ? { ...change, id: change.id! } : change,
  );
}

export function editedStepIds(proposal: ReviewProposal): Set<string> {
  const touched = new Set(proposal.links.map((link) => link.stepId));
  for (const change of proposal.plan)
    if (change.kind !== 'summary') touched.add(change.kind === 'add' ? change.id! : change.stepId);
  return touched;
}

export function affectedStepIds(phases: ProjectDesign['phases'], proposal: ReviewProposal) {
  const affected = editedStepIds(proposal);
  for (const phase of proposal.phases ?? []) {
    const previous = phases.find((p) => p.id === phase.id);
    for (const id of phase.stepIds) {
      if (
        !previous?.stepIds.includes(id) ||
        previous.title !== phase.title ||
        previous.reason !== phase.reason ||
        !isDeepStrictEqual(previous.links, phase.links)
      )
        affected.add(id);
    }
  }
  return affected;
}

export function reviewLinks(
  plan: ProjectDesign,
  steps: ProjectStep[],
  proposal: ReviewProposal,
  decisionId?: string,
): StepLinks[] {
  const links = new Map(plan.links.map((link) => [link.stepId, link]));
  for (const link of proposal.links) links.set(link.stepId, link);
  if (!decisionId) return [...links.values()];
  const affected = affectedStepIds(plan.phases, proposal);
  for (const stepId of affected) {
    if (!steps.some((step) => step.id === stepId)) continue;
    const link = links.get(stepId) ?? { stepId, reason: proposal.reason, links: emptyLinks() };
    const decisionIds = [...new Set([...link.links.decisionIds, decisionId])];
    links.set(stepId, { ...link, links: { ...link.links, decisionIds } });
  }
  return [...links.values()];
}
