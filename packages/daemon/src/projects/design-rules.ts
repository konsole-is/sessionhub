import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  commentTargets,
  decisionDependencies,
  decisionLinkKey,
  projectWideSectionIds,
  stepDesign,
  RpcError,
  type DecisionComment,
  type DecisionRevision,
  type DesignCommand,
  type DesignLinks,
  type DesignSection,
  type FocusedChange,
  type ProjectDecision,
  type ProjectDesign,
  type ProjectView,
  type ReviewProposal,
  type ReviewSnapshot,
  type SectionEdit,
} from '@sessionhub/protocol';
import { applyChange, type AppliedPlanChange, type ProjectState } from './project-events.ts';
import { focusedChanges } from './design-impact.ts';
import {
  editedStepIds,
  emptyLinks,
  invalid,
  reconcileDesignPlan,
  resolveProposal,
  reviewLinks,
  stepChanges,
  validatePlan,
} from './design-plan.ts';

interface Author {
  assignedReviewer?: boolean;
  memberId: string;
  sessionId: string | null;
  changeId: string;
  at: number;
}

interface Transition {
  design: ProjectDesign;
  changes: AppliedPlanChange[];
  alerts: Record<string, FocusedChange>;
  /** After a proposal: the other sessions whose open steps it can affect. */
  concerned?: string[];
}

/** Refuses an edit that starts from old content. `what` names the content by its title. */
function stale(what: string): never {
  throw new RpcError(
    `${what} in the meantime. This edit needs a new revision from the current text.`,
    'stale',
  );
}

function editSection(
  current: DesignSection | undefined,
  edit: SectionEdit,
  actor: Author,
  reason: string,
  decisionId: string | null,
  scopeChanged = false,
): DesignSection {
  const { sectionId, baseRevision, title, body, notes, global } = edit;
  if ((current?.revision ?? 0) !== baseRevision)
    stale(`The section "${current?.title ?? title}" changed`);
  const history = current?.history.slice() ?? [];
  if (current) {
    if (
      !scopeChanged &&
      title === current.title &&
      body === current.body &&
      notes === current.notes &&
      global === current.global
    )
      invalid(`Section ${sectionId} has no changes.`);
    const { id: _id, history: _history, ...previous } = current;
    history.push(previous);
  }
  return {
    id: sectionId,
    title,
    body,
    notes,
    global,
    history,
    reason,
    decisionId,
    revision: baseRevision + 1,
    memberId: actor.memberId,
    sessionId: actor.sessionId,
    at: actor.at,
  };
}

function checkPrior(design: ProjectDesign, proposal: ReviewProposal, correction: boolean): void {
  if (proposal.amends && proposal.replaces) invalid('Choose either amend or replace.');
  const id = proposal.amends ?? proposal.replaces;
  if (!id) return;
  const prior = design.decisions.find((d) => d.id === id);
  if (!prior || prior.kind !== 'decision' || prior.status !== 'accepted')
    invalid(`No accepted decision ${id}.`);
  if (design.decisions.some((d) => d.status === 'accepted' && d.proposal.replaces === id))
    stale(`Decision ${id} was replaced`);
  if (
    proposal.replaces &&
    prior.after.sections.some(
      (section) => !proposal.sections.some((edit) => edit.sectionId === section.id),
    )
  )
    invalid(`Replace all sections of decision ${id} or amend it instead.`);
  if (
    proposal.amends &&
    prior.after.sections.length &&
    !proposal.sections.some((edit) =>
      prior.after.sections.some((section) => section.id === edit.sectionId),
    )
  )
    invalid(`Name the affected section of decision ${id}.`);
  if (correction) {
    const sectionId = proposal.sections[0]!.sectionId;
    if (!prior.after.sections.some((section) => section.id === sectionId))
      invalid(`Decision ${id} does not cover section ${sectionId}.`);
    const section = design.sections.find((s) => s.id === sectionId);
    if (!section || !section.decisionId) invalid('A correction requires an accepted rule.');
    if (section.global !== proposal.sections[0]!.global)
      invalid('Changing the scope of a rule requires a new decision.');
    const latest = design.decisions.find((d) => d.id === section.decisionId);
    if ((latest?.kind === 'correction' ? latest.proposal.amends : latest?.id) !== id)
      stale(`The rule of the section "${section.title}" changed`);
  }
}

function preview(
  view: ProjectView,
  design: ProjectDesign,
  proposal: ReviewProposal,
  actor: Author,
  decisionId?: string,
) {
  const changes = stepChanges(proposal);
  let plan: ProjectState = view;
  for (const change of changes) {
    if (change.kind === 'summary') {
      plan = applyChange(plan, change);
      continue;
    }
    const has = (id: string) => plan.steps.some((step) => step.id === id);
    if (change.kind !== 'add' && !has(change.stepId)) invalid(`Unknown step ${change.stepId}.`);
    if (change.kind === 'add' && has(change.id)) invalid(`Duplicate step ${change.id}.`);
    if (
      (change.kind === 'move' || change.kind === 'add') &&
      change.after !== null &&
      !has(change.after)
    )
      invalid(`Unknown predecessor ${change.after}.`);
    if (
      (change.kind === 'add' || change.kind === 'assign') &&
      change.sessionId !== null &&
      !view.sessionIds.includes(change.sessionId)
    )
      invalid(`Session ${change.sessionId} is outside this project.`);
    plan = applyChange(plan, change);
  }

  const sections = new Map(design.sections.map((section) => [section.id, section]));
  const replaced = design.decisions.find((d) => d.id === proposal.replaces);
  const scopeChanged = replaced && !!replaced.proposal.global !== !!proposal.global;
  const edited = proposal.sections.map((edit) =>
    editSection(
      sections.get(edit.sectionId),
      edit,
      actor,
      proposal.reason,
      decisionId ?? null,
      scopeChanged && replaced.after.sections.some((section) => section.id === edit.sectionId),
    ),
  );
  for (const section of edited) sections.set(section.id, section);
  const updated = reconcileDesignPlan(design, view.steps, changes);
  const next = {
    ...updated,
    sections: [...sections.values()],
    phases: proposal.phases ?? updated.phases,
    links: reviewLinks(updated, plan.steps, proposal, decisionId),
  };
  validatePlan(next, plan.steps, decisionId);
  const shared = projectWideSectionIds(design.decisions);
  const remaining = proposal.replaces
    ? projectWideSectionIds(design.decisions, proposal.replaces)
    : shared;
  const snapshot = (section: DesignSection, projectWide: boolean) => ({
    ...section,
    history: [],
    projectWide: section.global || projectWide,
  });
  const before = {
    sections: design.sections
      .filter((section) => edited.some((edit) => edit.id === section.id))
      .map((section) => snapshot(section, shared.has(section.id))),
    steps: view.steps,
    phases: design.phases,
    links: design.links,
    summary: view.project.summary,
  };
  const after = {
    sections: edited.map((section) =>
      snapshot(section, !!proposal.global || remaining.has(section.id)),
    ),
    steps: plan.steps,
    phases: next.phases,
    links: next.links,
    summary: plan.project.summary,
  };
  const alerts = focusedChanges(
    view.sessionIds,
    design.decisions,
    { proposal, before, after },
    actor.changeId,
    decisionId,
  );
  return { before, after, design: next, changes, alerts };
}

function publish(
  view: ProjectView,
  design: ProjectDesign,
  command: Extract<DesignCommand, { kind: 'publish' }>,
  actor: Author,
): Transition {
  const publicationDigest = createHash('sha256').update(JSON.stringify(command)).digest('hex');
  if (design.publicationId) {
    if (
      design.publicationId === command.requestId &&
      design.publicationDigest === publicationDigest
    )
      return { design, changes: [], alerts: {} };
    invalid('The project already has a published design.');
  }
  if (view.steps.length && command.steps.length) invalid('Use the IDs of existing steps.');
  const plan: ReviewProposal['plan'] = command.steps.map(({ id, title, sessionId }, i) => ({
    kind: 'add',
    id,
    title,
    sessionId: sessionId ?? null,
    after: command.steps[i - 1]?.id ?? null,
  }));
  if (!view.steps.length && !view.project.summary && command.summary)
    plan.unshift({ kind: 'summary', text: command.summary });
  const proposal = resolveProposal(
    view,
    design,
    {
      title: 'Initial design',
      reason: 'Initial design',
      alternatives: '',
      consequences: '',
      sections: command.sections.map(({ id, ...text }) => ({
        ...text,
        sectionId: id,
        baseRevision: 0,
      })),
      plan,
      links: command.links,
      phases: command.phases.length ? command.phases : undefined,
    },
    actor.changeId,
  );
  const published = { ...design, publicationId: command.requestId, publicationDigest };
  const { design: next, changes, alerts } = preview(view, published, proposal, actor);
  return { design: next, changes, alerts };
}

function reviewedDependencies(
  design: ProjectDesign,
  before: ReviewSnapshot,
  after: ReviewSnapshot,
  purpose: 'display' | 'validate',
) {
  const changed = new Set<string>();
  const choices = new Map<string, string[]>();
  const targets = decisionDependencies(design);
  const replaced = new Map(
    design.decisions
      .filter((d) => d.status === 'accepted' && d.proposal.replaces)
      .map((d) => [d.proposal.replaces, d.id]),
  );
  function pin(id: string, links: DesignLinks) {
    const key = decisionLinkKey(id, links.sectionIds);
    if (choices.has(key)) return;
    const applicable = stepDesign(design, {
      sectionIds: links.sectionIds,
      decisionIds: [id],
    }).decisions;
    const ids = targets([id])
      .filter((d) => applicable.includes(d))
      .map((d) => d.id);
    if (ids.length) choices.set(key, ids);
  }
  function effective(snapshot: ReviewSnapshot) {
    const inherited = new Map(
      snapshot.phases.flatMap((phase) => phase.stepIds.map((id) => [id, phase.links] as const)),
    );
    const direct = new Map(snapshot.links.map((link) => [link.stepId, link.links]));
    const scopes = new Map<string, DesignLinks>();
    for (const { id: stepId } of snapshot.steps) {
      const sources = [direct.get(stepId), inherited.get(stepId)];
      const links: DesignLinks = {
        sectionIds: [...new Set(sources.flatMap((source) => source?.sectionIds ?? []))],
        decisionIds: [...new Set(sources.flatMap((source) => source?.decisionIds ?? []))],
        files: sources.flatMap((source) => source?.files ?? []),
      };
      scopes.set(stepId, links);
    }
    return { direct, scopes };
  }
  function collect(
    links: DesignLinks,
    previous?: DesignLinks,
    scope = links,
    priorScope = previous,
  ) {
    for (const id of links.sectionIds) if (!previous?.sectionIds.includes(id)) changed.add(id);
    for (const id of previous?.sectionIds ?? [])
      if (!links.sectionIds.includes(id)) changed.add(id);
    const scopeChanged = previous && !isDeepStrictEqual(links.sectionIds, previous.sectionIds);
    if (previous)
      for (const id of previous.decisionIds)
        if (scopeChanged || !links.decisionIds.includes(id)) pin(id, priorScope ?? previous);
    for (const id of links.decisionIds) {
      if (previous?.decisionIds.includes(id)) {
        if (scopeChanged) pin(id, scope);
        continue;
      }
      pin(id, scope);
      const successor = replaced.get(id);
      if (successor)
        throw new RpcError(
          `Decision ${id} was replaced by ${successor}. Review the new dependency.`,
          'stale',
        );
    }
  }
  const previous = effective(before);
  const next = effective(after);
  for (const id of new Set([...previous.scopes.keys(), ...next.scopes.keys()])) {
    const prior = previous.scopes.get(id);
    const scope = next.scopes.get(id);
    collect(next.direct.get(id) ?? emptyLinks(), previous.direct.get(id), scope, prior);
    collect(scope ?? emptyLinks(), prior);
  }
  function removed(links: DesignLinks) {
    for (const id of links.sectionIds) changed.add(id);
    for (const id of links.decisionIds) pin(id, links);
  }
  for (const phase of after.phases) {
    const previous = before.phases.find((p) => p.id === phase.id);
    const members = new Set(previous?.stepIds);
    const gainedStep = phase.stepIds.some((id) => !members.has(id));
    collect(phase.links, previous?.links);
    if (gainedStep) collect(phase.links);
  }
  for (const phase of before.phases) {
    const next = after.phases.find((p) => p.id === phase.id);
    if (!next || phase.stepIds.some((id) => !next.stepIds.includes(id))) removed(phase.links);
  }
  if (purpose === 'display') {
    for (const links of [...before.phases.map((p) => p.links), ...previous.scopes.values()]) {
      for (const id of links.sectionIds) changed.add(id);
      for (const id of links.decisionIds) pin(id, links);
    }
  }
  const dependencyRevisions = Object.fromEntries(
    design.sections
      .filter((section) => changed.has(section.id))
      .map(({ id, revision }) => [id, revision]),
  );
  const decisionTargets = Object.fromEntries(choices);
  return { dependencyRevisions, decisionTargets };
}

function checkTargets(view: ProjectView, design: ProjectDesign, decision: ProjectDecision): void {
  const { before, proposal } = decision;
  const { dependencyRevisions: currentRevisions, decisionTargets } = reviewedDependencies(
    design,
    before,
    decision.after,
    'validate',
  );
  for (const [id, targets] of Object.entries(decisionTargets))
    if (!isDeepStrictEqual(targets, decision.decisionTargets?.[id]))
      stale('A linked decision changed');
  for (const [id, revision] of Object.entries(currentRevisions))
    if (decision.dependencyRevisions?.[id] !== revision)
      stale(`The section "${design.sections.find((section) => section.id === id)?.title}" changed`);
  if (proposal.phases && !isDeepStrictEqual(before.phases, design.phases))
    stale('The phases of the plan changed');
  const touched = editedStepIds(proposal);
  if (proposal.phases) {
    const phases = [...before.phases, ...proposal.phases];
    for (const phase of phases) {
      const previous = before.phases.find((p) => p.id === phase.id);
      const next = proposal.phases.find((p) => p.id === phase.id);
      if (!isDeepStrictEqual(previous, next)) {
        for (const id of phase.stepIds) touched.add(id);
      }
    }
  }
  for (const change of proposal.plan) {
    if (change.kind === 'summary') {
      if (before.summary !== view.project.summary) stale('The summary of the project changed');
      continue;
    }
    if (
      (change.kind === 'assign' || change.kind === 'add') &&
      change.sessionId &&
      !view.sessionIds.includes(change.sessionId)
    )
      stale('A session that gets a step left the project');
    if (change.kind === 'move' || change.kind === 'add' || change.kind === 'remove') {
      if (
        !isDeepStrictEqual(
          before.steps.map((step) => step.id),
          view.steps.map((step) => step.id),
        )
      )
        stale('The order of the plan changed');
      if (change.kind !== 'remove') {
        if (change.after !== null) touched.add(change.after);
        else if (!isDeepStrictEqual(before.phases[0], design.phases[0]))
          stale('The first phase of the plan changed');
      }
    }
  }
  for (const step of before.steps) {
    if (!touched.has(step.id)) continue;
    const current = view.steps.find((s) => s.id === step.id);
    if (current?.title !== step.title || current.sessionId !== step.sessionId)
      stale(`The step "${step.title}" changed`);
    const dependency = (item: { links: ProjectDesign['links'] }) =>
      item.links.find((l) => l.stepId === step.id);
    const phase = (item: { phases: ProjectDesign['phases'] }) =>
      item.phases.find((p) => p.stepIds.includes(step.id));
    if (
      !isDeepStrictEqual(dependency(before), dependency(design)) ||
      !isDeepStrictEqual(phase(before), phase(design))
    )
      stale(`The links of the step "${step.title}" changed`);
  }
}

function decisionMode(view: ProjectView, decision: ProjectDecision) {
  const { sessionId, proposal } = decision;
  if (!sessionId || !view.autopilot?.enabled) return 'manual';
  for (const edit of proposal.plan) {
    if (!('stepId' in edit)) continue;
    const holder = view.steps.find((step) => step.id === edit.stepId)?.sessionId;
    if (
      view.starting?.includes(edit.stepId) ||
      (holder && holder !== sessionId && view.sessionIds.includes(holder))
    )
      return 'manual';
  }
  return view.autopilot.decisionMode ?? 'manual';
}

function addComment(
  decision: ProjectDecision,
  command: Extract<DesignCommand, { kind: 'comment' }>,
  actor: Author,
  outcome?: DecisionComment['outcome'],
): ProjectDecision {
  const { revision, askAgent, replyTo, editId, text } = command;
  if (!text.trim()) invalid('A comment needs text.');
  if (askAgent && (actor.sessionId !== null || replyTo))
    invalid('Only the owner can request an answer.');
  const question = decision.comments.find((comment) => comment.id === replyTo);
  if (replyTo) {
    if (!question?.askAgent || question.revision !== revision || question.agentStatus !== 'pending')
      invalid('No unanswered question for this revision.');
  } else if (decision.revision !== revision) stale(`Decision ${decision.id} changed`);
  const target =
    revision === decision.revision
      ? decision
      : decision.history.find((r) => r.revision === revision);
  if (editId && (!target || !commentTargets(target).has(editId)))
    invalid(`Unknown edit ${editId}.`);
  const comments: DecisionComment[] = decision.comments.map((comment) =>
    comment === question ? { ...comment, agentStatus: 'answered' } : comment,
  );
  comments.push({
    id: actor.changeId,
    memberId: actor.memberId,
    sessionId: actor.sessionId,
    at: actor.at,
    text,
    revision,
    ...(askAgent && { askAgent, agentStatus: 'pending' }),
    ...(replyTo && { replyTo }),
    ...(editId && { editId }),
    ...(outcome && { outcome }),
  });
  return { ...decision, comments };
}

function revisionOf({
  revision,
  proposal,
  before,
  after,
  dependencyRevisions,
  decisionTargets,
  affected,
  at,
}: DecisionRevision): DecisionRevision {
  return { revision, proposal, before, after, dependencyRevisions, decisionTargets, affected, at };
}

/**
 * Apply one schema-validated command for a project member without modifying its inputs.
 * Persist the result together. An exact publication retry returns no changes or alerts.
 * Invalid references, permissions and stale reviews raise RpcError before publication.
 */
export function applyDesignCommand(
  view: ProjectView,
  design: ProjectDesign,
  command: DesignCommand & { askAgent?: boolean },
  actor: Author,
): Transition {
  if (actor.memberId !== view.project.ownerId)
    throw new RpcError('Only the owner can publish changes.', 'not_owner');
  if (command.kind === 'publish') return publish(view, design, command, actor);
  if (!design.publicationId) invalid('Publish the initial design first.');
  if (command.kind === 'clarify') {
    const current = design.sections.find((s) => s.id === command.sectionId);
    if (!current) invalid(`Unknown section ${command.sectionId}.`);
    const edit = {
      ...current,
      sectionId: current.id,
      baseRevision: command.baseRevision,
      notes: command.notes,
    };
    const next = editSection(current, edit, actor, command.reason, current.decisionId);
    return {
      design: { ...design, sections: design.sections.map((s) => (s === current ? next : s)) },
      alerts: {},
      changes: [],
    };
  }
  const decisions = design.decisions.slice();
  function save(
    decision: ProjectDecision,
    result: Transition = { design, changes: [], alerts: {} },
  ): Transition {
    const index = decisions.findIndex((d) => d.id === decision.id);
    if (index === -1) decisions.push(decision);
    else decisions[index] = decision;
    return { ...result, design: { ...result.design, decisions } };
  }
  const prior =
    'decisionId' in command ? decisions.find((d) => d.id === command.decisionId) : undefined;
  if ('decisionId' in command && !prior) invalid(`Unknown decision ${command.decisionId}.`);
  if (command.kind === 'comment') return save(addComment(prior!, command, actor));
  if (
    'revision' in command &&
    (prior!.status !== 'pending' || command.revision !== prior!.revision)
  )
    stale(`Decision ${prior!.id} changed`);

  if (command.kind === 'propose' || command.kind === 'correct' || command.kind === 'revise') {
    const previous = command.kind === 'revise' ? prior : undefined;
    if (
      previous &&
      (previous.sessionId !== actor.sessionId || previous.memberId !== actor.memberId)
    )
      invalid('Only the proposer may revise this decision.');
    if (previous?.kind === 'correction') invalid('Submit a fresh correction for a new review.');
    const id = previous?.id ?? String(decisions.length + 1).padStart(3, '0');
    const correction = command.kind === 'correct';
    const proposal = resolveProposal(
      view,
      design,
      correction
        ? {
            title: `Correct ${command.section.title}`,
            reason: command.reason,
            amends: command.decisionId,
            ...(prior?.proposal.global && { global: true }),
            sections: [command.section],
            plan: [],
            links: [],
            alternatives: '',
            consequences: '',
          }
        : command.proposal,
      actor.changeId,
    );
    checkPrior(design, proposal, correction);
    const result = preview(view, design, proposal, actor, id);
    const { before, after, alerts, changes } = result;
    const submitted = { ...after, links: reviewLinks(design, after.steps, proposal) };
    if (isDeepStrictEqual(before, submitted)) invalid('Propose at least one edit.');
    for (const stepId of editedStepIds(proposal)) {
      const target = (snapshot: ReviewSnapshot) => ({
        step: snapshot.steps.find((step) => step.id === stepId),
        phase: snapshot.phases.find((phase) => phase.stepIds.includes(stepId))?.id,
        links: snapshot.links.find((link) => link.stepId === stepId),
      });
      if (!isDeepStrictEqual(target(before), target(submitted))) continue;
      const otherChanges = changes.filter((edit) => edit.kind !== 'move' || edit.stepId !== stepId);
      if (otherChanges.length !== changes.length) {
        const withoutMove = otherChanges.reduce<ProjectState>(
          (state, other) => applyChange(state, other),
          view,
        );
        if (withoutMove.steps.some((step, index) => step.id !== after.steps[index]?.id)) continue;
      }
      invalid(`Step ${stepId} has no changes. Omit it from the proposal.`);
    }
    const decision: ProjectDecision = {
      id,
      kind: correction ? 'correction' : 'decision',
      status: 'pending',
      memberId: actor.memberId,
      sessionId: actor.sessionId,
      at: actor.at,
      revision: (previous?.revision ?? 0) + 1,
      proposal,
      before,
      after,
      ...reviewedDependencies(design, before, after, 'display'),
      affected: Object.keys(alerts),
      history: previous ? [...previous.history, revisionOf(previous)] : [],
      comments: previous?.comments ?? [],
    };
    const mode = decisionMode(view, decision);
    if (mode === 'autonomous' && actor.sessionId) {
      const { memberId, sessionId, changeId, at } = actor;
      return save(
        { ...decision, status: 'accepted', outcome: { memberId, sessionId, mode, changeId, at } },
        result,
      );
    }
    if (mode === 'delegated') decision.reviewing = true;
    const concerned = Object.entries(alerts).flatMap(([sessionId, alert]) =>
      sessionId !== actor.sessionId &&
      view.steps.some(
        (step) =>
          step.sessionId === sessionId &&
          step.state !== 'done' &&
          (alert.endsGlobalScope || alert.summary || alert.stepIds.includes(step.id)),
      )
        ? [sessionId]
        : [],
    );
    return save(decision, { design, changes: [], alerts: {}, concerned });
  }

  if (
    actor.sessionId !== null &&
    (!actor.assignedReviewer ||
      !prior!.reviewing ||
      prior!.sessionId === actor.sessionId ||
      decisionMode(view, prior!) !== 'delegated' ||
      !command.text?.trim())
  )
    throw new RpcError('Only the owner or the assigned reviewer can decide.', 'not_owner');
  const status = command.kind === 'accept' ? 'accepted' : 'rejected';
  const { memberId, changeId, at } = actor;
  const reviewedDecision = command.text?.trim()
    ? addComment(prior!, { ...command, kind: 'comment', text: command.text }, actor, status)
    : prior!;
  const decision: ProjectDecision = {
    ...reviewedDecision,
    status,
    outcome: {
      memberId,
      changeId,
      at,
      ...(actor.sessionId && { sessionId: actor.sessionId, mode: 'delegated' as const }),
    },
  };
  delete decision.reviewing;
  if (status === 'rejected') return save(decision);

  checkTargets(view, design, decision);
  checkPrior(design, decision.proposal, decision.kind === 'correction');
  const result = preview(
    view,
    design,
    decision.proposal,
    {
      memberId: decision.memberId,
      sessionId: decision.sessionId,
      at: decision.at,
      changeId,
    },
    decision.id,
  );
  return save(
    { ...decision, affected: Object.keys(result.alerts) },
    {
      design: result.design,
      changes: result.changes,
      alerts: result.alerts,
    },
  );
}
