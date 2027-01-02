import {
  RpcError,
  type DesignLinks,
  type DesignSection,
  type ProjectDecision,
  type ProjectView,
  type ProjectDesign,
  emptyProjectDesign,
  projectWideSectionIds,
  stepDesign,
  supersededDecisionIds,
} from '@sessionhub/protocol';
import { emptyLinks } from './design-plan.ts';
import { stepWaits } from './step-waits.ts';

function proposalLinks<T extends { links: DesignLinks }>({ links, ...row }: T) {
  return { ...row, ...links };
}

function current({ history, ...section }: DesignSection) {
  return {
    ...section,
    revisions: history.map(({ revision, reason, at, memberId, decisionId }) => ({
      revision,
      reason,
      at,
      memberId,
      decisionId,
    })),
  };
}
function choice(d: ProjectDecision) {
  const { title, reason, alternatives, consequences, amends, replaces } = d.proposal;
  return {
    id: d.id,
    kind: d.kind,
    status: d.status,
    revision: d.revision,
    global: !!d.proposal.global,
    title,
    reason,
    alternatives,
    consequences,
    amends,
    replaces,
    sectionIds: d.after.sections.map((s) => s.id),
  };
}

export class DesignReader {
  private readonly view: ProjectView;
  private readonly design: ProjectDesign;
  constructor(view: ProjectView) {
    this.view = view;
    this.design = view.design ?? emptyProjectDesign();
  }

  overview() {
    const { sections, decisions, phases, files } = this.design;
    const shared = projectWideSectionIds(decisions);
    const latest = new Map<string, (typeof files)[number]>();
    for (const file of files)
      if ((latest.get(file.id)?.version ?? 0) < file.version) latest.set(file.id, file);
    return {
      phases: phases.map(proposalLinks),
      design: sections.map(({ id, title, revision, global }) => ({
        id,
        title,
        revision,
        global,
        projectWide: global || shared.has(id),
      })),
      decisions: decisions.map((d) => ({
        id: d.id,
        title: d.proposal.title,
        kind: d.kind,
        status: d.status,
        ...(d.reviewing && { reviewing: true }),
        revision: d.revision,
      })),
      sharedFiles: [...latest.values()],
    };
  }

  private dependencies(stepId: string) {
    const phase = this.design.phases.find((p) => p.stepIds.includes(stepId));
    const links = this.design.links.find((l) => l.stepId === stepId);
    const all = [phase?.links, links?.links];
    return {
      phaseId: phase?.id,
      phaseReason: phase?.reason,
      phaseLinks: phase?.links,
      reason: links?.reason,
      directLinks: links?.links ?? emptyLinks(),
      sectionIds: all.flatMap((l) => l?.sectionIds ?? []),
      decisionIds: all.flatMap((l) => l?.decisionIds ?? []),
      files: all.flatMap((l) => l?.files ?? []),
    };
  }

  step(stepId: string) {
    const step = this.view.steps.find((s) => s.id === stepId);
    if (!step) throw new RpcError('Unknown project step', 'not_found');
    const {
      phaseId,
      phaseReason,
      phaseLinks,
      sectionIds,
      decisionIds,
      files,
      reason,
      directLinks,
    } = this.dependencies(stepId);
    const { sections, decisions: active } = stepDesign(this.design, { sectionIds, decisionIds });
    const shared = projectWideSectionIds(this.design.decisions);
    const { waits: _, ...plain } = step;
    return {
      step: plain,
      waitsFor: stepWaits(step, this.view.steps),
      recommendedWith: this.view.recommended?.find((one) => one.stepIds.includes(step.id)),
      phaseId,
      phaseReason,
      phaseLinks,
      reason,
      directLinks,
      sections: sections.map((s) => ({ ...current(s), projectWide: s.global || shared.has(s.id) })),
      decisions: active.map(choice),
      sessions: [
        ...new Set(
          this.view.steps
            .filter(
              (s) =>
                s.sessionId &&
                (s.id === step.id ||
                  sections.some(
                    (section) =>
                      !section.global &&
                      !shared.has(section.id) &&
                      this.dependencies(s.id).sectionIds.includes(section.id),
                  )),
            )
            .map((s) => s.sessionId),
        ),
      ],
      links: [
        ...sections.map((s) => ({ rel: 'implements', sectionId: s.id, revision: s.revision })),
        ...active.map((d) => ({ rel: 'decision', decisionId: d.id, revision: d.revision })),
      ],
      files: this.design.files.filter((f) =>
        files.some((ref) => ref.fileId === f.id && ref.version === f.version),
      ),
    };
  }

  section(id: string, revision?: number) {
    const section = this.design.sections.find((s) => s.id === id);
    if (!section) throw new RpcError('Unknown design section', 'not_found');
    const version =
      revision === undefined || revision === section.revision
        ? current(section)
        : section.history.find((r) => r.revision === revision);
    if (!version) throw new RpcError('Unknown design revision', 'not_found');
    const shared = section.global || projectWideSectionIds(this.design.decisions).has(id);
    const links = {
      projectWide: shared,
      steps: this.view.steps
        .filter((s) => shared || this.dependencies(s.id).sectionIds.includes(id))
        .map((s) => ({ id: s.id, title: s.title })),
    };
    return {
      ...version,
      id,
      currentRevision: section.revision,
      ...(version.revision === section.revision ? links : { currentLinks: links }),
      decisions: this.design.decisions
        .filter(
          (d) =>
            d.status === 'accepted' &&
            d.after.sections.some((s) => s.id === id && s.revision <= version.revision),
        )
        .map(choice),
    };
  }

  decision(id: string, revision?: number) {
    const d = this.design.decisions.find((d) => d.id === id);
    if (!d) throw new RpcError('Unknown decision', 'not_found');
    const selected =
      revision === undefined || revision === d.revision
        ? d
        : d.history.find((r) => r.revision === revision);
    if (!selected) throw new RpcError('Unknown decision revision', 'not_found');
    return {
      id: d.id,
      kind: d.kind,
      memberId: d.memberId,
      sessionId: d.sessionId,
      comments: d.comments,
      status: selected === d ? d.status : 'superseded',
      ...selected,
      proposal: {
        ...selected.proposal,
        links: selected.proposal.links.map(proposalLinks),
        phases: selected.proposal.phases?.map(proposalLinks),
      },
      history: d.history.map((r) => ({ revision: r.revision, at: r.at })),
      currentRevision: d.revision,
      ...(selected === d &&
        d.status === 'accepted' && {
          currentLinks: {
            steps: this.view.steps
              .filter((step) =>
                stepDesign(this.design, this.dependencies(step.id)).decisions.includes(d),
              )
              .map(({ id, title, sessionId }) => ({ id, title, sessionId })),
          },
        }),
      related: this.design.decisions
        .filter(
          (r) =>
            (selected === d && (r.proposal.amends === id || r.proposal.replaces === id)) ||
            r.id === selected.proposal.amends ||
            r.id === selected.proposal.replaces,
        )
        .map(choice),
    };
  }

  search(query: string) {
    type Source = {
      revision?: number;
      commentId?: string;
      revisionStatus?: 'current' | 'superseded';
    };
    const results: ({ kind: string; id: string; excerpt: string } & Source)[] = [];
    function add(kind: string, id: string, value: string, source: Source = {}) {
      const i = value.toLowerCase().indexOf(query.toLowerCase());
      if (i !== -1 && results.length < 30)
        results.push({ kind, id, ...source, excerpt: value.slice(Math.max(0, i - 60), i + 140) });
    }
    for (const p of this.design.phases) add('phase', p.id, p.title);
    for (const step of this.view.steps) add('step', step.id, step.title);
    for (const s of this.design.sections)
      add('design', s.id, [s.title, s.body].join(' '), { revision: s.revision });
    const replaced = supersededDecisionIds(this.design);
    for (const d of this.design.decisions)
      add(
        d.kind + ' (' + (replaced.has(d.id) ? 'superseded' : d.status) + ')',
        d.id,
        [d.proposal.title, d.proposal.reason, d.proposal.consequences].join(' '),
        { revision: d.revision },
      );
    for (const s of this.design.sections)
      add('supporting notes', s.id, s.notes, { revision: s.revision });
    for (const f of this.design.files) add('reference v' + f.version, f.id, f.name);
    for (const d of this.design.decisions) {
      add('alternative', d.id, d.proposal.alternatives, { revision: d.revision });
      for (const comment of d.comments)
        add('comment', d.id, comment.text, {
          revision: comment.revision,
          commentId: comment.id,
          revisionStatus:
            comment.revision === d.revision && !replaced.has(d.id) ? 'current' : 'superseded',
        });
    }
    return results;
  }
}
