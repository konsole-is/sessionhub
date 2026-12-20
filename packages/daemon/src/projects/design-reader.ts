import {
  RpcError,
  type DesignSection,
  type ProjectDecision,
  type ProjectView,
  type ProjectDesign,
  emptyProjectDesign,
} from '@sessionhub/protocol';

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
    return {
      phases,
      design: sections.map(({ id, title, revision, global }) => ({ id, title, revision, global })),
      decisions: decisions.map((d) => ({
        id: d.id,
        title: d.proposal.title,
        kind: d.kind,
        status: d.status,
        revision: d.revision,
      })),
      sharedFiles: files,
    };
  }

  private dependencies(stepId: string) {
    const phase = this.design.phases.find((p) => p.stepIds.includes(stepId));
    const links = this.design.links.find((l) => l.stepId === stepId);
    const all = [phase?.links, links?.links];
    return {
      phaseId: phase?.id,
      reason: links?.reason,
      sectionIds: new Set(all.flatMap((l) => l?.sectionIds ?? [])),
      decisionIds: new Set(all.flatMap((l) => l?.decisionIds ?? [])),
      files: all.flatMap((l) => l?.files ?? []),
    };
  }

  step(stepId: string) {
    const step = this.view.steps.find((s) => s.id === stepId);
    if (!step) throw new RpcError('Unknown project step', 'not_found');
    const { phaseId, sectionIds, decisionIds, files, reason } = this.dependencies(stepId);
    const sections = this.design.sections.filter((s) => s.global || sectionIds.has(s.id));
    const decisions = this.design.decisions.filter(
      (d) => d.status === 'accepted' && d.kind === 'decision',
    );
    for (const d of decisions)
      if (
        d.proposal.global ||
        d.after.sections.some((s) => sections.some((current) => current.id === s.id))
      )
        decisionIds.add(d.id);
    if (!sectionIds.size)
      for (const d of decisions) {
        if (
          (d.proposal.amends && decisionIds.has(d.proposal.amends)) ||
          (d.proposal.replaces && decisionIds.has(d.proposal.replaces))
        )
          decisionIds.add(d.id);
      }
    const replaced = new Set(decisions.map((d) => d.proposal.replaces));
    const active = decisions.filter((d) => decisionIds.has(d.id) && !replaced.has(d.id));
    return {
      step,
      phaseId,
      reason,
      sections: sections.map(current),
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
                      !section.global && this.dependencies(s.id).sectionIds.has(section.id),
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
    return {
      ...version,
      id,
      currentRevision: section.revision,
      steps: this.view.steps
        .filter((s) => section.global || this.dependencies(s.id).sectionIds.has(id))
        .map((s) => ({ id: s.id, title: s.title })),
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
      history: d.history.map((r) => ({ revision: r.revision, at: r.at })),
      currentRevision: d.revision,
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
    const results: { kind: string; id: string; excerpt: string }[] = [];
    function add(kind: string, id: string, value: string) {
      const i = value.toLowerCase().indexOf(query.toLowerCase());
      if (i !== -1 && results.length < 30)
        results.push({ kind, id, excerpt: value.slice(Math.max(0, i - 60), i + 140) });
    }
    for (const p of this.design.phases) add('phase', p.id, p.title);
    for (const step of this.view.steps) add('step', step.id, step.title);
    for (const s of this.design.sections) add('design', s.id, [s.title, s.body, s.notes].join(' '));
    for (const d of this.design.decisions)
      add(
        'decision (' + d.status + ')',
        d.id,
        [
          d.proposal.title,
          d.proposal.reason,
          d.proposal.consequences,
          ...d.comments.map((c) => c.text),
        ].join(' '),
      );
    for (const f of this.design.files) add('reference v' + f.version, f.id, f.name);
    return results;
  }
}
