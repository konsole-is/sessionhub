import { isDeepStrictEqual } from 'node:util';
import { broadDecisionIds, projectWideSectionIds } from '@sessionhub/protocol';
import type {
  DecisionRevision,
  DesignLinks,
  FocusedChange,
  ProjectDecision,
  ReviewSnapshot,
} from '@sessionhub/protocol';
import { editedStepIds } from './design-plan.ts';

function context(snapshot: ReviewSnapshot) {
  const links = new Map(snapshot.links.map((link) => [link.stepId, link]));
  const phases = new Map(
    snapshot.phases.flatMap((phase) => phase.stepIds.map((id) => [id, phase] as const)),
  );
  return new Map(
    snapshot.steps.map((step, index) => {
      const direct = links.get(step.id);
      const phase = phases.get(step.id);
      const inherited = phase?.links;
      const merge = (key: 'sectionIds' | 'decisionIds') => [
        ...new Set([...(direct?.links[key] ?? []), ...(inherited?.[key] ?? [])]),
      ];
      const files = [...(direct?.links.files ?? []), ...(inherited?.files ?? [])];
      const dependencies: DesignLinks = {
        sectionIds: merge('sectionIds'),
        decisionIds: merge('decisionIds'),
        files: [...new Map(files.map((file) => [`${file.fileId}:${file.version}`, file])).values()],
      };
      const sources: FocusedChange['links'] = direct ? [direct] : [];
      if (
        phase &&
        inherited &&
        (inherited.sectionIds.length || inherited.decisionIds.length || inherited.files.length)
      )
        sources.push({
          stepId: step.id,
          phaseId: phase.id,
          reason: phase.reason ?? '',
          links: inherited,
        });
      const details = {
        position: index + 1,
        phaseId: phase?.id,
        phaseTitle: phase?.title,
        phaseReason: phase?.reason,
        links: dependencies,
      };
      return [step.id, { step, phase, sources, details }] as const;
    }),
  );
}

/** Preview and delivery use the same dependencies, including the ones the edit removes. */
export function focusedChanges(
  sessions: string[],
  decisions: ProjectDecision[],
  review: Pick<DecisionRevision, 'proposal' | 'before' | 'after'>,
  changeId: string,
  decisionId?: string,
): Record<string, FocusedChange> {
  const { before, after, proposal } = review;
  const { amends, replaces, reason } = proposal;
  const shared = projectWideSectionIds(decisions, replaces);
  const previouslyShared = replaces ? projectWideSectionIds(decisions) : shared;
  const priorRule = decisions.find((d) => d.id === replaces);
  const endsGlobalScope = !proposal.global && priorRule?.proposal.global;
  const old = context(before);
  const next = context(after);
  const edits = after.sections.map((section) => {
    const old = before.sections.find((previous) => previous.id === section.id);
    return {
      before: old ? { ...old, projectWide: old.global || previouslyShared.has(old.id) } : null,
      after: {
        ...section,
        projectWide: !!proposal.global || section.global || shared.has(section.id),
      },
    };
  });
  const projectEdits = edits.filter((edit) => edit.before?.global || edit.after.projectWide);
  const touched = editedStepIds(proposal);
  const related = new Set<string>();
  let prior = amends ?? replaces;
  while (prior && !related.has(prior)) {
    related.add(prior);
    const ancestor = decisions.find((decision) => decision.id === prior)?.proposal;
    prior = ancestor?.amends ?? ancestor?.replaces;
  }
  const alerts = new Map<string, FocusedChange>();
  for (const session of sessions) {
    const alert: FocusedChange = {
      changeId,
      reason,
      global: !!proposal.global,
      stepIds: [],
      sections: [],
      steps: [],
      links: [],
      ...(before.summary !== after.summary && {
        summary: { before: before.summary, after: after.summary },
      }),
      ...(decisionId && { decisionId }),
      ...(amends && { amends }),
      ...(replaces && { replaces }),
      ...(endsGlobalScope && { endsGlobalScope: true }),
    };
    const matches = new Set(projectEdits);
    for (const id of new Set([...next.keys(), ...old.keys()])) {
      const was = old.get(id);
      const now = next.get(id);
      if (was?.step.sessionId !== session && now?.step.sessionId !== session) continue;
      const previous = was?.phase;
      const phase = now?.phase;
      const phaseChanged =
        decisionId &&
        (previous?.id !== phase?.id ||
          previous?.title !== phase?.title ||
          previous?.reason !== phase?.reason ||
          !isDeepStrictEqual(previous?.links, phase?.links));
      const direct =
        touched.has(id) || phaseChanged || (!decisionId && !!now?.details.links.files.length);
      const dependencies = [was, now].flatMap((entry) => (entry ? [entry.details.links] : []));
      const broad =
        related.size > 0 &&
        dependencies.some((links) =>
          broadDecisionIds(decisions, links).some((id) => related.has(id)),
        );
      const relevant = edits.filter(
        (edit) =>
          broad ||
          projectEdits.includes(edit) ||
          dependencies.some((links) => links.sectionIds.includes(edit.after.id)),
      );
      if (!direct && !broad && !relevant.length && !proposal.global) continue;
      for (const edit of relevant) matches.add(edit);
      alert.stepIds.push(id);
      alert.links.push(...(now ?? was)!.sources);
      if (direct)
        alert.steps.push({
          before: was?.step ?? null,
          after: now?.step ?? null,
          beforeContext:
            was && now && !isDeepStrictEqual(was.sources, now.sources)
              ? { ...was.details, sources: was.sources }
              : (was?.details ?? null),
          afterContext: now?.details ?? null,
        });
      if (phaseChanged && phase && !alert.phases?.includes(phase))
        (alert.phases ??= []).push(phase);
    }
    alert.sections = edits.filter((edit) => matches.has(edit));
    if (endsGlobalScope) {
      const current = new Set(alert.sections.map((edit) => edit.after.id));
      const withdrawn = priorRule.after.sections.map((s) => s.id).filter((id) => !current.has(id));
      if (withdrawn.length) alert.withdrawnSectionIds = withdrawn;
    }
    if (
      alert.stepIds.length ||
      matches.size ||
      proposal.global ||
      endsGlobalScope ||
      (decisionId && alert.summary)
    )
      alerts.set(session, alert);
  }
  return Object.fromEntries(alerts);
}
