import {
  broadDecisionIds,
  decisionDependencies,
  type ProjectReviewAnswer,
  type ProjectView,
} from '@sessionhub/protocol';
import { DesignReader } from './design-reader.ts';
import type { SharedDocument } from './shared-documents.ts';

/** One thing in a project that the work of a session can have changed. */
export interface ProjectReviewItem {
  /** What `item` of project_review names. */
  key: string;
  /** What the owner sees. It can hold a title that another person or agent wrote. */
  label: string;
  /** How the agent reads the item. It holds ids only. */
  read: string;
}

/** What an agent says about one item with project_review. */
export interface ProjectReviewEntry {
  item: string;
  answer: 'unchanged' | 'updated';
  note: string;
  decision_id?: string | undefined;
}

/**
 * What the session must account for before it is done. Empty when the project has no
 * published design or the session holds no step. What holds for the whole project is left
 * out. A decision about such a section stays when a step or its phase links the decision.
 * `documents` are the shared documents that the session changed and did not share.
 */
export function projectReviewItems(
  view: ProjectView,
  sessionId: string,
  documents: SharedDocument[] = [],
): ProjectReviewItem[] {
  const own = view.steps.filter((step) => step.sessionId === sessionId);
  if (!view.design?.publicationId || own.length === 0) return [];
  const reader = new DesignReader(view);
  const items = new Map<string, ProjectReviewItem>();
  const add = (key: string, label: string, read: string) => items.set(key, { key, label, read });
  const steps = own.map((step) => reader.step(step.id));
  const sections = steps.flatMap((step) => step.sections).filter((one) => !one.projectWide);
  const linked = new Set(sections.map((section) => section.id));
  // The decisions that the steps name, and what amended them, whatever sections those change.
  const named = new Set<string>();
  const dependencies = decisionDependencies(view.design);
  for (const { directLinks, phaseLinks } of steps) {
    const sectionIds = [...directLinks.sectionIds, ...(phaseLinks?.sectionIds ?? [])];
    const decisionIds = [...directLinks.decisionIds, ...(phaseLinks?.decisionIds ?? [])];
    const broad = broadDecisionIds(view.design.decisions, { sectionIds, decisionIds });
    for (const id of decisionIds) named.add(id);
    for (const { id } of dependencies(broad)) named.add(id);
  }
  for (const { id, title } of sections)
    add(`section ${id}`, `Section "${title}"`, `read_design({section_id: "${id}"})`);
  for (const decision of steps.flatMap((step) => step.decisions)) {
    const { id, title, global, sectionIds } = decision;
    if (global || (!named.has(id) && !sectionIds.some((one) => linked.has(one)))) continue;
    add(`decision ${id}`, `Decision ${id} "${title}"`, `read_decision({decision_id: "${id}"})`);
  }
  const ownIds = new Set(own.map((step) => step.id));
  for (const step of view.steps)
    if (step.sessionId !== sessionId && step.waits?.some((wait) => ownIds.has(wait.on)))
      add(
        `step ${step.id}`,
        `Step "${step.title}", which waits for this work`,
        `read_step({step_id: "${step.id}"})`,
      );
  for (const { id, name, version } of documents)
    add(
      `file ${id}`,
      `Document "${name}"`,
      `you changed a file with the name of this document. If it is the same document, share it with share_project_file, file_id "${id}" and expected_version ${version}`,
    );
  add(
    'undescribed',
    'Behavior that no section describes',
    'compare your work with the sections in read_project',
  );
  return [...items.values()];
}

/**
 * Compares what the agent said with the items that the session must account for. `missing`
 * holds the lines of the refusal, and is empty when nothing is open. `answers` go into the
 * Done report, without an answer about anything that is not an item.
 */
export function reviewProject(
  view: ProjectView,
  sessionId: string,
  documents: SharedDocument[],
  entries: ProjectReviewEntry[],
): { missing: string[]; answers: ProjectReviewAnswer[] } {
  const items = projectReviewItems(view, sessionId, documents);
  const decisionIds = new Set(view.design?.decisions.map((decision) => decision.id));
  const open: ProjectReviewItem[] = [];
  const missing: string[] = [];
  const answers: ProjectReviewAnswer[] = [];
  for (const item of items) {
    const entry = entries.findLast((one) => one.item === item.key);
    if (!entry) {
      open.push(item);
      continue;
    }
    const { answer, note, decision_id: decisionId } = entry;
    if (decisionId && !decisionIds.has(decisionId))
      missing.push(
        `- project_review names a decision_id for the item "${item.key}" that is not in the project.`,
      );
    answers.push({ item: item.label, answer, note, ...(decisionId ? { decisionId } : {}) });
  }
  if (open.length > 0)
    missing.push(
      '- project_review does not account for each part of the project. If this work changed one of these items, record the change first. A proposal that waits for the owner is enough. Then answer each item with "unchanged" or "updated" and one line in note:',
      ...open.map((item) => `  - item "${item.key}": ${item.read}`),
    );
  return { missing, answers };
}
