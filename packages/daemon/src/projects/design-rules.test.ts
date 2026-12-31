import {
  emptyProjectDesign,
  RpcError,
  type DesignCommand,
  type DesignLinks,
  type ProjectView,
  type ReviewProposal,
} from '@sessionhub/protocol';
import { describe, expect, it } from 'vitest';
import { applyDesignCommand } from './design-rules.ts';
import { reconcileDesignPlan } from './design-plan.ts';
import { DesignReader } from './design-reader.ts';

const view: ProjectView = {
  project: {
    id: 'p',
    name: 'Cache',
    summary: 'Operator',
    ownerId: 'owner',
    createdAt: 0,
    updatedAt: 0,
  },
  sessionIds: ['controller', 'guide', 'upgrade', 'planning'],
  steps: [
    {
      id: '1',
      title: 'Reconcile',
      state: 'doing',
      sessionId: 'controller',
      links: [{ kind: 'artifact', artifactId: 7 }],
    },
    { id: '2', title: 'Guide', state: 'next', sessionId: 'guide', links: [] },
    { id: '3', title: 'Verify upgrades', state: 'next', sessionId: 'upgrade', links: [] },
  ],
  repositories: [],
  pending: [],
};
const owner = { memberId: 'owner', sessionId: null, changeId: '42', at: 101 };
const author = { ...owner, sessionId: 'planning', changeId: '40', at: 100 };
const links = (...sectionIds: string[]): DesignLinks => ({
  sectionIds,
  decisionIds: [],
  files: [],
});
const api = { title: 'API', body: 'Rolling', notes: '', global: false };
const reconcile = { ...api, title: 'Controller', body: 'Always roll' };
const publish: Extract<DesignCommand, { kind: 'publish' }> = {
  kind: 'publish',
  requestId: 'first',
  summary: 'New summary',
  steps: [],
  sections: [
    { ...api, id: 'api' },
    { ...reconcile, id: 'controller' },
  ],
  phases: [
    {
      id: 'build',
      title: 'Build',
      stepIds: ['1'],
      reason: 'Implement reconciliation',
      links: links('controller'),
    },
    { id: 'docs', title: 'Docs', stepIds: ['2', '3'], links: links() },
  ],
  links: [{ stepId: '2', links: links('api'), reason: 'Write the reference' }],
};

function published() {
  const { design } = applyDesignCommand(view, emptyProjectDesign(), publish, author);
  const apiId = design.sections[0]!.id;
  const controllerId = design.sections[1]!.id;
  const proposal: ReviewProposal = {
    title: 'Opt in',
    reason: 'Avoid restarts',
    alternatives: '',
    consequences: '',
    sections: [
      { ...api, sectionId: apiId, baseRevision: 1, body: 'Manual' },
      { ...reconcile, sectionId: controllerId, baseRevision: 1, body: 'Wait' },
    ],
    plan: [],
    links: [],
  };
  return { design, proposal, apiId, controllerId };
}

function pending(patch: Partial<ReviewProposal> = {}) {
  const initial = published();
  const proposal = { ...initial.proposal, ...patch };
  const { design } = applyDesignCommand(
    view,
    initial.design,
    { kind: 'propose', proposal },
    author,
  );
  return { ...initial, proposal, design, decisionId: design.decisions[0]!.id, revision: 1 };
}

const accept = { kind: 'accept', decisionId: '001', revision: 1 } as const;

describe('first design', () => {
  it('keeps an existing plan and notifies newly linked work without inventing a decision', () => {
    const { design, changes, alerts } = applyDesignCommand(
      view,
      emptyProjectDesign(),
      publish,
      author,
    );
    expect(changes).toEqual([]);
    expect(design.decisions).toEqual([]);
    expect(design.phases[0]!.links.sectionIds).toEqual([design.sections[1]!.id]);
    expect(alerts).toMatchObject({
      guide: { stepIds: ['2'], sections: [{ before: null, after: { title: 'API' } }] },
      controller: { stepIds: ['1'], sections: [{ before: null, after: { title: 'Controller' } }] },
    });
    expect(alerts.guide?.decisionId).toBeUndefined();
    expect(alerts.upgrade).toBeUndefined();
  });

  it('resolves submission aliases and publishes new work in order', () => {
    const { design, changes, alerts } = applyDesignCommand(
      { ...view, steps: [], project: { ...view.project, summary: '' } },
      emptyProjectDesign(),
      { ...publish, steps: view.steps, phases: [] },
      author,
    );
    const ids = design.phases[0]!.stepIds;
    expect(ids).toHaveLength(3);
    expect(ids[0]).not.toBe('1');
    expect(changes).toMatchObject([
      { kind: 'summary', text: 'New summary' },
      { kind: 'add', title: 'Reconcile', id: ids[0], after: null },
      { kind: 'add', title: 'Guide', id: ids[1], after: ids[0] },
      { kind: 'add', title: 'Verify upgrades', id: ids[2], after: ids[1] },
    ]);
    expect(design.links[0]?.stepId).toBe(ids[1]);
    expect(alerts.guide?.steps).toMatchObject([
      { after: { id: ids[1], title: 'Guide', sessionId: 'guide' } },
    ]);
    expect(alerts.upgrade).toMatchObject({
      stepIds: [ids[2]],
      sections: [],
      steps: [
        { before: null, after: { id: ids[2], title: 'Verify upgrades', sessionId: 'upgrade' } },
      ],
    });
    expect(alerts.planning).toBeUndefined();
  });

  it('allows only an exact retry, without repeating publication alerts', () => {
    const { design } = published();
    expect(applyDesignCommand(view, design, publish, author)).toEqual({
      design,
      changes: [],
      alerts: {},
    });
    for (const patch of [{ requestId: 'another' }, { summary: 'Different' }])
      expect(() => applyDesignCommand(view, design, { ...publish, ...patch }, author)).toThrow(
        RpcError,
      );
  });

  it.each([
    { steps: [{ id: 'extra', title: 'Append' }] },
    { phases: [{ ...publish.phases[0]!, stepIds: ['2', '1', '3'] }] },
    { links: [{ stepId: 'missing', links: links('api'), reason: 'Test' }] },
    { links: [{ stepId: '1', links: links('missing'), reason: 'Test' }] },
    {
      links: [
        {
          stepId: '1',
          links: { ...links(), files: [{ fileId: 'missing', version: 1 }] },
          reason: 'Test',
        },
      ],
    },
    { links: [{ stepId: '1', links: links('api'), reason: ' ' }] },
    { sections: [publish.sections[0]!, publish.sections[0]!] },
  ])('refuses invalid publication %j', (patch) => {
    expect(() =>
      applyDesignCommand(view, emptyProjectDesign(), { ...publish, ...patch }, author),
    ).toThrow(RpcError);
  });
});

describe('review', () => {
  it('leaves out an edited section that the step no longer depends on', () => {
    const { design, proposal, controllerId } = pending();
    const changed = applyDesignCommand(
      view,
      design,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          sections: [],
          links: [
            { stepId: '2', links: links(controllerId), reason: 'Write about reconciliation' },
          ],
        },
      },
      author,
    );
    const current = applyDesignCommand(
      view,
      changed.design,
      { ...accept, decisionId: '002' },
      owner,
    ).design;
    const { alerts } = applyDesignCommand(view, current, accept, owner);
    expect(alerts.guide?.sections.map((edit) => edit.after.title)).toEqual(['Controller']);
  });

  describe('the sessions that a proposal concerns', () => {
    const concerned = (
      patch: Partial<ReviewProposal>,
      change: (current: ProjectView) => void = () => {},
    ) => {
      const { design, proposal } = published();
      const current = structuredClone(view);
      change(current);
      return applyDesignCommand(
        current,
        design,
        { kind: 'propose', proposal: { ...proposal, ...patch } },
        author,
      ).concerned?.toSorted();
    };

    it('are those with an open step that it affects', () => {
      expect(concerned({})).toEqual(['controller', 'guide']);
    });

    it('leave out a session whose affected step is done', () => {
      expect(concerned({}, (current) => (current.steps[1]!.state = 'done'))).toEqual([
        'controller',
      ]);
    });

    it('leave out the session that makes the proposal', () => {
      expect(concerned({}, (current) => (current.steps[1]!.sessionId = 'planning'))).toEqual([
        'controller',
      ]);
    });

    it('are all sessions with an open step for a project-wide decision', () => {
      expect(concerned({ global: true })).toEqual(['controller', 'guide', 'upgrade']);
    });

    it('are all sessions with an open step when only the summary changes', () => {
      const summary = {
        sections: [],
        links: [],
        plan: [{ kind: 'summary' as const, text: 'Run each controller in every region.' }],
      };
      expect(concerned(summary)).toEqual(['controller', 'guide', 'upgrade']);
      expect(concerned(summary, (current) => (current.steps[1]!.state = 'done'))).toEqual([
        'controller',
        'upgrade',
      ]);
    });

    it('are given for a proposal only', () => {
      const { design } = pending();
      expect(applyDesignCommand(view, design, accept, owner).concerned).toBeUndefined();
    });
  });

  it('requires an amendment when the proposal keeps part of the old decision', () => {
    const { design, proposal } = pending();
    const initial = applyDesignCommand(view, design, accept, owner).design;
    const partial = {
      ...proposal,
      sections: [{ ...proposal.sections[0]!, body: 'Paused', baseRevision: 2 }],
    };
    expect(() =>
      applyDesignCommand(
        view,
        initial,
        { kind: 'propose', proposal: { ...partial, replaces: '001' } },
        author,
      ),
    ).toThrow(/amend/i);
    const draft = applyDesignCommand(
      view,
      initial,
      { kind: 'propose', proposal: { ...partial, amends: '001' } },
      author,
    );
    expect(draft.design.decisions[1]?.affected).toEqual(['guide']);
  });

  it('tells the sessions that hold the steps at the time of the approval', () => {
    const { design } = pending();
    const swapped = structuredClone(view);
    swapped.steps[0]!.sessionId = 'guide';
    swapped.steps[1]!.sessionId = 'controller';
    const { alerts, design: approved } = applyDesignCommand(swapped, design, accept, owner);
    expect(alerts.guide?.stepIds).toEqual(['1']);
    expect(alerts.controller?.stepIds).toEqual(['2']);
    expect(approved.decisions[0]?.affected.toSorted()).toEqual(['controller', 'guide']);
  });

  it.each<[string, (current: ProjectView) => void, string[]]>([
    [
      'a session joined',
      (current) => current.sessionIds.push('new'),
      ['controller', 'guide', 'new', 'planning', 'upgrade'],
    ],
    [
      'a session left',
      (current) => current.sessionIds.splice(current.sessionIds.indexOf('planning'), 1),
      ['controller', 'guide', 'upgrade'],
    ],
    [
      'a session took a step',
      (current) => {
        current.steps[2]!.sessionId = 'planning';
      },
      ['controller', 'guide', 'planning', 'upgrade'],
    ],
  ])('accepts a project-wide edit after %s', (_event, change, told) => {
    const { proposal } = published();
    const { design } = pending({ sections: [{ ...proposal.sections[0]!, global: true }] });
    const current = structuredClone(view);
    change(current);
    const { alerts } = applyDesignCommand(current, design, accept, owner);
    expect(Object.keys(alerts).sort()).toEqual(told);
  });

  it('names a changed section by its title when it refuses an approval', () => {
    const { design, apiId } = pending();
    const { design: clarified } = applyDesignCommand(
      view,
      design,
      { kind: 'clarify', sectionId: apiId, baseRevision: 1, reason: 'Example', notes: 'Sample' },
      author,
    );
    expect(() => applyDesignCommand(view, clarified, accept, owner)).toThrow(
      'The section "API" changed in the meantime.',
    );
  });

  it('names a changed step by its title when it refuses an approval', () => {
    const { design } = pending({ plan: [{ kind: 'rename', stepId: '2', title: 'Manual guide' }] });
    const current = structuredClone(view);
    current.steps[1]!.sessionId = 'upgrade';
    expect(() => applyDesignCommand(current, design, accept, owner)).toThrow(
      'The step "Guide" changed in the meantime.',
    );
  });

  it('keeps approval and new relationships off a superseded revision', () => {
    const { design, proposal } = pending();
    const initial = applyDesignCommand(view, design, accept, owner).design;
    const next = {
      ...proposal,
      sections: [{ ...proposal.sections[0]!, body: 'Paused', baseRevision: 2 }],
    };
    const draft = applyDesignCommand(view, initial, { kind: 'propose', proposal: next }, author);
    const revised = applyDesignCommand(
      view,
      draft.design,
      {
        kind: 'revise',
        decisionId: '002',
        revision: 1,
        proposal: { ...next, amends: '001' },
      },
      author,
    );
    const approved = applyDesignCommand(
      view,
      revised.design,
      { ...accept, decisionId: '002', revision: 2 },
      owner,
    );
    const reader = new DesignReader({ ...view, design: approved.design });
    expect(reader.decision('002')).toMatchObject({ status: 'accepted', related: [{ id: '001' }] });
    const previous = reader.decision('002', 1);
    expect(previous).toMatchObject({
      status: 'superseded',
      revision: 1,
      currentRevision: 2,
      related: [],
    });
    expect(previous).not.toHaveProperty('outcome');
  });

  it('finds steps linked to a decision after approval without rewriting its review', () => {
    const { design, proposal } = pending();
    const first = applyDesignCommand(view, design, accept, owner).design;
    const later = applyDesignCommand(
      view,
      first,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          sections: [],
          links: [
            {
              stepId: '3',
              reason: 'Check the policy',
              links: { ...links(), decisionIds: ['001'] },
            },
          ],
        },
      },
      author,
    );
    const result = applyDesignCommand(view, later.design, { ...accept, decisionId: '002' }, owner);
    const reader = new DesignReader({ ...view, design: result.design });
    const decision = reader.decision('001');
    expect(decision.after).toEqual(first.decisions[0]!.after);
    expect(decision.currentLinks?.steps).toMatchObject([
      { id: '1', sessionId: 'controller' },
      { id: '2', sessionId: 'guide' },
      { id: '3', sessionId: 'upgrade' },
    ]);
  });

  it('keeps pending edits private to review and matches direct and inherited links', () => {
    const { design, proposal } = published();
    const result = applyDesignCommand(view, design, { kind: 'propose', proposal }, author);
    expect(result.alerts).toEqual({});
    expect(result.design.sections[0]?.body).toBe('Rolling');
    expect(result.design.decisions[0]?.affected.sort()).toEqual(['controller', 'guide']);
    const { alerts, design: accepted } = applyDesignCommand(view, result.design, accept, owner);
    expect(Object.keys(alerts).sort()).toEqual(['controller', 'guide']);
    expect(alerts.guide).toMatchObject({
      changeId: '42',
      decisionId: '001',
      reason: 'Avoid restarts',
      stepIds: ['2'],
      sections: [
        { before: { revision: 1, body: 'Rolling' }, after: { revision: 2, body: 'Manual' } },
      ],
    });
    expect(alerts.controller?.sections).toMatchObject([{ after: { body: 'Wait' } }]);
    expect(accepted.sections[1]).toMatchObject({ decisionId: '001', history: [{ revision: 1 }] });
    expect(accepted.decisions[0]).toMatchObject({
      status: 'accepted',
      outcome: { at: 101, memberId: 'owner' },
    });
    expect(() => applyDesignCommand(view, accepted, accept, owner)).toThrow(RpcError);
  });

  it('preserves the reviewed diff when a clarification updates only notes', () => {
    const { design, apiId } = pending();
    const accepted = applyDesignCommand(view, design, accept, owner).design;
    const clarify = {
      kind: 'clarify',
      sectionId: apiId,
      baseRevision: 2,
      notes: 'An example',
      reason: 'Explain',
    } as const;
    const result = applyDesignCommand(view, accepted, clarify, author);
    expect(result.alerts).toEqual({});
    expect(result.design.sections[0]).toMatchObject({
      body: 'Manual',
      revision: 3,
      notes: 'An example',
    });
    expect(result.design.decisions[0]?.after.sections[0]).toMatchObject({
      body: 'Manual',
      revision: 2,
      notes: '',
    });
    expect(() => applyDesignCommand(view, result.design, clarify, author)).toThrow(RpcError);
  });

  it('ties discussion to the reviewed revision even if the answer arrives after revision', () => {
    const { design, proposal, decisionId, revision } = pending();
    const ref = { decisionId, revision };
    const comment = { ...ref, kind: 'comment', text: 'Legacy?', askAgent: true } as const;
    const question = applyDesignCommand(view, design, comment, owner).design;
    const revise = {
      ...ref,
      kind: 'revise',
      proposal: { ...proposal, reason: 'Keep legacy' },
    } as const;
    expect(() =>
      applyDesignCommand(view, question, revise, { ...author, sessionId: 'guide' }),
    ).toThrow(RpcError);
    const revised = applyDesignCommand(view, question, revise, author).design;
    expect(() => applyDesignCommand(view, revised, accept, owner)).toThrow(RpcError);
    const reply = applyDesignCommand(
      view,
      revised,
      { ...ref, kind: 'comment', text: 'Wait', replyTo: '42' },
      author,
    );
    expect(reply.design.decisions[0]).toMatchObject({
      revision: 2,
      history: [{ proposal: { reason: 'Avoid restarts' } }],
      comments: [
        { revision: 1, agentStatus: 'answered' },
        { revision: 1, replyTo: '42' },
      ],
    });
    expect(reply.alerts).toEqual({});
  });

  it('records a rejection once with an optional comment and no published edits', () => {
    const { design } = pending();
    expect(() => applyDesignCommand(view, design, accept, author)).toThrow(RpcError);
    const result = applyDesignCommand(
      view,
      design,
      { ...accept, kind: 'reject', text: 'Needs tests' },
      owner,
    );
    expect(result.design.decisions[0]).toMatchObject({
      status: 'rejected',
      comments: [{ text: 'Needs tests', outcome: 'rejected' }],
    });
    expect(result.design.sections).toEqual(design.sections);
    expect(result.design.links).toEqual(design.links);
    expect(result.alerts).toEqual({});
    expect(() => applyDesignCommand(view, result.design, accept, owner)).toThrow(RpcError);
  });

  it('permits a correction only against an accepted rule in the same section', () => {
    const { design, proposal, apiId } = pending();
    const correction = {
      kind: 'correct',
      decisionId: '001',
      reason: 'Align the example with Manual',
      section: {
        ...proposal.sections[0]!,
        baseRevision: 2,
        body: 'Manual, even for an empty policy',
      },
    } as const;
    expect(() => applyDesignCommand(view, design, correction, author)).toThrow(RpcError);
    const accepted = applyDesignCommand(view, design, accept, owner).design;
    const draft = applyDesignCommand(view, accepted, correction, author);
    expect(draft.design.sections[0]?.revision).toBe(2);
    expect(draft.design.decisions[1]).toMatchObject({
      kind: 'correction',
      proposal: { amends: '001' },
    });
    const confirm = { ...accept, decisionId: '002' };
    const changed = applyDesignCommand(
      view,
      draft.design,
      { kind: 'clarify', sectionId: apiId, baseRevision: 2, notes: 'Notes', reason: 'Explain' },
      author,
    );
    expect(() => applyDesignCommand(view, changed.design, confirm, owner)).toThrow(
      expect.objectContaining({ code: 'stale' }),
    );
    const fixed = applyDesignCommand(view, draft.design, confirm, owner);
    expect(fixed.design.sections[0]).toMatchObject({
      revision: 3,
      decisionId: '002',
      body: correction.section.body,
    });
    expect(Object.keys(fixed.alerts)).toEqual(['guide']);
    const dependency = {
      stepId: '3',
      links: { ...links(), decisionIds: ['002'] },
      reason: 'Follow the policy',
    };
    expect(() =>
      applyDesignCommand(
        view,
        fixed.design,
        {
          kind: 'propose',
          proposal: { ...proposal, sections: [], links: [dependency] },
        },
        author,
      ),
    ).toThrow(/correction 002.*decision 001/i);
  });

  it('requires fresh review of a broad decision link after a correction', () => {
    const { design, proposal } = pending();
    const accepted = applyDesignCommand(view, design, accept, owner).design;
    const link: DesignCommand = {
      kind: 'propose',
      proposal: {
        ...proposal,
        sections: [],
        links: [
          { stepId: '3', reason: 'Check the policy', links: { ...links(), decisionIds: ['001'] } },
        ],
      },
    };
    const draft = applyDesignCommand(view, accepted, link, author);
    const correction = applyDesignCommand(
      view,
      draft.design,
      {
        kind: 'correct',
        decisionId: '001',
        reason: 'Explain the empty policy',
        section: { ...proposal.sections[0]!, baseRevision: 2, body: 'Manual even when empty' },
      },
      author,
    );
    const fixed = applyDesignCommand(
      view,
      correction.design,
      { ...accept, decisionId: '003' },
      owner,
    ).design;
    expect(() => applyDesignCommand(view, fixed, { ...accept, decisionId: '002' }, owner)).toThrow(
      /A linked decision changed/,
    );
    const fresh = applyDesignCommand(view, fixed, link, author);
    expect(fresh.design.decisions.at(-1)?.decisionTargets?.['001']).toEqual(['001', '003']);
    const approved = applyDesignCommand(
      view,
      fresh.design,
      { ...accept, decisionId: '004' },
      owner,
    );
    const reader = new DesignReader({ ...view, design: approved.design });
    expect(reader.step('3').decisions).toContainEqual(
      expect.objectContaining({ id: '003', kind: 'correction', amends: '001' }),
    );
    expect(reader.step('1').decisions.map((d) => d.id)).not.toContain('003');
  });

  it('delivers corrections to everyone covered by the original project-wide choice', () => {
    const { design, proposal } = pending({ global: true });
    const accepted = applyDesignCommand(view, design, accept, owner).design;
    const draft = applyDesignCommand(
      view,
      accepted,
      {
        kind: 'correct',
        decisionId: '001',
        reason: 'Correct example',
        section: { ...proposal.sections[0]!, baseRevision: 2, body: 'Only Manual' },
      },
      author,
    );
    const result = applyDesignCommand(view, draft.design, { ...accept, decisionId: '002' }, owner);
    expect(draft.design.decisions[1]?.affected).toContain('planning');
    expect(result.alerts.planning?.sections).toMatchObject([{ after: { body: 'Only Manual' } }]);
    const reader = new DesignReader({ ...view, design: result.design });
    expect(reader.step('3').sections.map((s) => s.body)).toContain('Only Manual');
    expect(reader.section(proposal.sections[0]!.sectionId)).toMatchObject({
      steps: expect.arrayContaining([expect.objectContaining({ id: '3' })]),
    });
    const amendment = applyDesignCommand(
      view,
      result.design,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          global: false,
          amends: '001',
          sections: [
            { ...proposal.sections[0]!, baseRevision: 3, body: 'Allow Manual and Automatic' },
          ],
        },
      },
      author,
    );
    const approved = applyDesignCommand(
      view,
      amendment.design,
      { ...accept, decisionId: '003' },
      owner,
    );
    expect(approved.alerts.planning?.sections).toMatchObject([
      { after: { body: 'Allow Manual and Automatic' } },
    ]);
  });

  it('retains the revision shown when removing a section link', () => {
    const { design, apiId } = pending({
      sections: [],
      links: [{ stepId: '2', reason: 'No longer needed', links: links() }],
    });
    const approved = applyDesignCommand(view, design, accept, owner);
    expect(approved.design.decisions[0]?.dependencyRevisions?.[apiId]).toBe(1);
  });

  it('pins unchanged links in a plan diff without blocking unrelated edits', () => {
    const { design, apiId, controllerId } = pending({
      sections: [],
      plan: [{ kind: 'rename', stepId: '2', title: 'Write the guide' }],
    });
    const clarified = applyDesignCommand(
      view,
      design,
      { kind: 'clarify', sectionId: apiId, baseRevision: 1, reason: 'Example', notes: 'Sample' },
      author,
    );
    const approved = applyDesignCommand(view, clarified.design, accept, owner);
    expect(approved.design.decisions[0]?.dependencyRevisions).toMatchObject({
      [apiId]: 1,
      [controllerId]: 1,
    });
  });

  it('alerts all sessions on a shared principle and includes each edit only once', () => {
    const { proposal } = published();
    const { design } = pending({ sections: [{ ...proposal.sections[0]!, global: true }] });
    const { alerts } = applyDesignCommand(view, design, accept, owner);
    expect(Object.keys(alerts).sort()).toEqual([...view.sessionIds].sort());
    expect(alerts.guide?.sections).toHaveLength(1);
    expect(alerts.planning?.sections).toMatchObject([{ after: { body: 'Manual' } }]);
  });

  it('identifies a removed direct link even when the phase keeps the rule', () => {
    const { design, proposal, apiId } = published();
    design.phases[1]!.links = links(apiId);
    design.phases[1]!.reason = 'Test the API';
    const draft = applyDesignCommand(
      view,
      design,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          sections: [],
          links: [{ stepId: '2', links: links(), reason: 'Inherit from the phase' }],
        },
      },
      author,
    );
    const result = applyDesignCommand(view, draft.design, accept, owner);
    const change = result.alerts.guide!;
    expect(change.steps[0]?.beforeContext?.sources).toMatchObject([
      { reason: 'Write the reference', links: { sectionIds: [apiId] } },
      { phaseId: design.phases[1]!.id, reason: 'Test the API' },
    ]);
    expect(change.links).toMatchObject([
      { reason: 'Inherit from the phase', links: { sectionIds: [] } },
      { phaseId: design.phases[1]!.id, links: { sectionIds: [apiId] } },
    ]);
  });

  it('does not lose an old dependency when removing its link and reassigning the step', () => {
    const { design } = pending({
      links: [{ stepId: '2', links: links(), reason: 'Transfer to migration team' }],
      plan: [{ kind: 'assign', stepId: '2', sessionId: 'upgrade' }],
    });
    const result = applyDesignCommand(view, design, { ...accept, text: 'Proceed' }, owner);
    expect(result.alerts.guide?.sections).toMatchObject([{ after: { title: 'API' } }]);
    expect(result.alerts.upgrade?.stepIds).toEqual(['2']);
    expect(result.design.links[0]?.links.decisionIds).toEqual(['001']);
    expect(result.design.decisions[0]?.comments).toMatchObject([
      { outcome: 'accepted', text: 'Proceed' },
    ]);
  });

  it('resolves new steps and rejects changed ownership but preserves newer progress', () => {
    const { apiId } = published();
    const { design } = pending({
      plan: [
        { kind: 'add', id: 'admit', after: '1', title: 'Admission', sessionId: 'controller' },
        { kind: 'rename', stepId: '2', title: 'Manual guide' },
      ],
      links: [{ stepId: 'admit', links: links(apiId), reason: 'Validate the default' }],
    });
    const reassigned = structuredClone(view);
    reassigned.steps[1]!.sessionId = 'upgrade';
    expect(() => applyDesignCommand(reassigned, design, accept, owner)).toThrow(
      expect.objectContaining({ code: 'stale' }),
    );
    const progressed = structuredClone(view);
    progressed.steps[1]!.state = 'done';
    const result = applyDesignCommand(progressed, design, accept, owner);
    const admission = result.design.phases[0]!.stepIds[1];
    expect(result.changes).toMatchObject([
      { kind: 'add', id: admission },
      { kind: 'rename', stepId: '2' },
    ]);
    expect(result.alerts.controller?.stepIds).toEqual(['1', admission]);
    expect(result.alerts.controller?.sections).toHaveLength(2);
    expect(result.design.links.find((link) => link.stepId === admission)?.links).toMatchObject({
      sectionIds: [apiId],
      decisionIds: ['001'],
    });
  });

  it('accepts a move even when removing another step restores its old index', () => {
    const { design } = pending({
      sections: [],
      plan: [
        { kind: 'move', stepId: '2', after: '3' },
        { kind: 'remove', stepId: '1' },
      ],
    });
    const result = applyDesignCommand(view, design, accept, owner);
    expect(result.design.phases[1]!.stepIds).toEqual(['3', '2']);
  });

  it('rejects a redundant assignment even when an insertion shifts the step', () => {
    expect(() =>
      pending({
        plan: [
          { kind: 'add', title: 'Validate', sessionId: 'guide', after: null },
          { kind: 'assign', stepId: '3', sessionId: 'upgrade' },
        ],
      }),
    ).toThrow(/Step 3 has no changes/);
  });

  it.each<Partial<ReviewProposal>>([
    { plan: [{ kind: 'assign', stepId: '3', sessionId: 'upgrade' }] },
    { plan: [{ kind: 'rename', stepId: '3', title: 'Verify upgrades' }] },
    { plan: [{ kind: 'move', stepId: '3', after: '3' }] },
    { plan: [{ kind: 'assign', stepId: '1', sessionId: 'elsewhere' }] },
    { plan: [{ kind: 'rename', stepId: 'missing', title: 'Unknown' }] },
    { links: [{ stepId: '1', links: { ...links(), decisionIds: ['999'] }, reason: 'Test' }] },
    { amends: 'missing' },
  ])('validates every target in a multi-edit proposal %j', (patch) => {
    expect(() => pending(patch)).toThrow(RpcError);
  });
});

it('moves inherited dependencies with ordinary plan edits and drops removed steps', () => {
  const { design } = published();
  const next = reconcileDesignPlan(design, view.steps, [
    { kind: 'move', stepId: '3', after: '1' },
    { kind: 'remove', stepId: '2' },
  ]);
  expect(next.phases[0]?.stepIds).toEqual(['1', '3']);
  expect(next.links).toEqual([]);
  expect(design.links).toHaveLength(1);
});

it('includes broad dependants in amendments but keeps the response focused on this revision', () => {
  const { design, proposal } = pending({
    plan: [{ kind: 'rename', stepId: '3', title: 'Verify upgrades and policy' }],
  });
  const first = applyDesignCommand(view, design, accept, owner);
  const updated = structuredClone(view);
  updated.steps[2]!.title = 'Verify upgrades and policy';
  const amend: ReviewProposal = {
    ...proposal,
    plan: [],
    amends: '001',
    sections: [{ ...proposal.sections[0]!, baseRevision: 2, body: 'Manual for new caches' }],
  };
  const draft = applyDesignCommand(
    updated,
    first.design,
    { kind: 'propose', proposal: amend },
    author,
  );
  const result = applyDesignCommand(updated, draft.design, { ...accept, decisionId: '002' }, owner);
  expect(Object.keys(result.alerts).sort()).toEqual(['guide', 'upgrade']);
  expect(result.alerts.upgrade).toMatchObject({
    amends: '001',
    stepIds: ['3'],
    sections: [
      {
        before: { revision: 2, body: 'Manual', history: [] },
        after: { revision: 3, body: 'Manual for new caches', history: [] },
      },
    ],
  });
  expect(result.design.sections[0]?.history.map((item) => item.body)).toEqual([
    'Rolling',
    'Manual',
  ]);
  expect(result.design.decisions[0]?.after.sections[0]?.body).toBe('Manual');
});

it('keeps a phase decision broad when a step also names an unrelated section', () => {
  const { proposal } = published();
  const { design } = pending({ sections: [proposal.sections[1]!] });
  const first = applyDesignCommand(view, design, accept, owner).design;
  first.phases[1]!.links.decisionIds = ['001'];
  const draft = applyDesignCommand(
    view,
    first,
    {
      kind: 'propose',
      proposal: {
        ...proposal,
        replaces: '001',
        sections: [{ ...proposal.sections[1]!, baseRevision: 2, body: 'Paused' }],
      },
    },
    author,
  );
  const result = applyDesignCommand(view, draft.design, { ...accept, decisionId: '002' }, owner);
  expect(result.alerts.guide?.stepIds).toEqual(['2']);
  const reader = new DesignReader({ ...view, design: result.design });
  expect(reader.step('2').decisions.map((d) => d.id)).toEqual(['002']);
  const rename = applyDesignCommand(
    view,
    result.design,
    {
      kind: 'propose',
      proposal: {
        ...proposal,
        sections: [],
        plan: [{ kind: 'rename', stepId: '2', title: 'New guide' }],
      },
    },
    author,
  );
  const approved = applyDesignCommand(view, rename.design, { ...accept, decisionId: '003' }, owner);
  expect(approved.design.decisions.at(-1)?.decisionTargets?.['001']).toEqual(['002']);
});

it('explains effective scope in focused changes and unlinked step reads', () => {
  const { proposal } = published();
  const { design } = pending({ global: true, sections: [proposal.sections[0]!] });
  const result = applyDesignCommand(view, design, accept, owner);
  expect(result.alerts.upgrade).toMatchObject({
    global: true,
    sections: [{ before: { projectWide: false }, after: { global: false, projectWide: true } }],
  });
  const step = new DesignReader({ ...view, design: result.design }).step('3');
  expect(step.sections).toMatchObject([{ global: false, projectWide: true }]);
  expect(step.decisions).toMatchObject([{ id: '001', global: true }]);
});

it('preserves inherited project scope when replacing only the latest amendment', () => {
  const { proposal } = published();
  const edit = proposal.sections[0]!;
  const { design } = pending({ global: true, sections: [edit] });
  const first = applyDesignCommand(view, design, accept, owner).design;
  const amendment = applyDesignCommand(
    view,
    first,
    {
      kind: 'propose',
      proposal: {
        ...proposal,
        global: true,
        amends: '001',
        sections: [{ ...edit, baseRevision: 2, body: 'Paused' }],
      },
    },
    author,
  );
  const second = applyDesignCommand(
    view,
    amendment.design,
    { ...accept, decisionId: '002' },
    owner,
  ).design;
  const replacement = applyDesignCommand(
    view,
    second,
    {
      kind: 'propose',
      proposal: {
        ...proposal,
        replaces: '002',
        sections: [{ ...edit, baseRevision: 3, body: 'Manual' }],
      },
    },
    author,
  );
  const reviewed = replacement.design.decisions.at(-1)!;
  expect(reviewed.after.sections[0]).toMatchObject({ global: false, projectWide: true });
  const result = applyDesignCommand(
    view,
    replacement.design,
    { ...accept, decisionId: '003' },
    owner,
  );
  expect(result.alerts.upgrade?.sections[0]).toEqual({
    before: reviewed.before.sections[0],
    after: reviewed.after.sections[0],
  });
});

it.each(['Paused', 'Manual'])(
  'tells all sessions when a replacement ends a project-wide rule with %s',
  (body) => {
    const { proposal } = published();
    const { design } = pending({ global: true, sections: [proposal.sections[0]!] });
    const first = applyDesignCommand(view, design, accept, owner).design;
    const draft = applyDesignCommand(
      view,
      first,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          replaces: '001',
          sections: [{ ...proposal.sections[0]!, baseRevision: 2, body }],
        },
      },
      author,
    );
    const result = applyDesignCommand(view, draft.design, { ...accept, decisionId: '002' }, owner);
    expect(result.alerts.planning).toMatchObject({
      replaces: '001',
      endsGlobalScope: true,
      sections: [],
    });
    expect(result.alerts.controller?.sections).toEqual([]);
    expect(result.alerts.guide?.sections).toMatchObject([
      { before: { projectWide: true }, after: { projectWide: false, body } },
    ]);
    expect(new DesignReader({ ...view, design: result.design }).step('1').decisions).toEqual([]);
    expect(new DesignReader({ ...view, design: result.design }).step('3').sections).toEqual([]);
  },
);

it('flags an ownership change in a phase whose dependencies are under review', () => {
  const { design, apiId } = published();
  const phases = structuredClone(design.phases);
  phases[0]!.links = links(apiId);
  const draft = pending({ phases, sections: [] });
  const reassigned = structuredClone(view);
  reassigned.steps[0]!.sessionId = 'guide';
  expect(() => applyDesignCommand(reassigned, draft.design, accept, owner)).toThrow(
    expect.objectContaining({ code: 'stale' }),
  );
});

it('cannot expand the scope of a rule through a correction', () => {
  const { design, proposal } = pending();
  const accepted = applyDesignCommand(view, design, accept, owner).design;
  expect(() =>
    applyDesignCommand(
      view,
      accepted,
      {
        kind: 'correct',
        decisionId: '001',
        reason: 'Widen to every project session',
        section: { ...proposal.sections[0]!, baseRevision: 2, global: true },
      },
      author,
    ),
  ).toThrow(RpcError);
});

it('rejects a section edit that leaves the published text and scope unchanged', () => {
  const { design, proposal } = published();
  expect(() =>
    applyDesignCommand(
      view,
      design,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          sections: [{ ...proposal.sections[0]!, body: 'Rolling' }],
        },
      },
      author,
    ),
  ).toThrow(RpcError);
});

it.each([
  { kind: 'summary', text: view.project.summary },
  { kind: 'rename', stepId: '2', title: 'Guide' },
  { kind: 'assign', stepId: '2', sessionId: 'guide' },
  { kind: 'move', stepId: '2', after: '2' },
] as const)(
  'refuses a decision when the plan edits leave the review unchanged for $kind',
  (edit) => {
    expect(() =>
      pending({
        global: true,
        sections: [],
        plan: [edit],
      }),
    ).toThrow(/at least one edit/);
  },
);

it('includes both phase names when a phase without dependencies is renamed', () => {
  const phases = published().design.phases;
  phases[1]!.title = 'Reference';
  const draft = pending({ phases, sections: [] });
  const { alerts } = applyDesignCommand(view, draft.design, accept, owner);
  expect(alerts.upgrade!.steps[0]).toMatchObject({
    beforeContext: { phaseTitle: 'Docs' },
    afterContext: { phaseTitle: 'Reference' },
  });
});

it('accepts a summary comment only for a revision that changes the summary', () => {
  const comment = {
    kind: 'comment',
    decisionId: '001',
    revision: 1,
    text: 'Explain upgrades',
    editId: 'summary',
  } as const;
  expect(() => applyDesignCommand(view, pending().design, comment, author)).toThrow(/Unknown edit/);
  const { design } = pending({ plan: [{ kind: 'summary', text: 'Upgrade caches' }] });
  const result = applyDesignCommand(view, design, comment, author);
  expect(result.design.decisions[0]?.comments[0]?.editId).toBe('summary');
});

it('allows a comment on a phase that only changed position', () => {
  const { design, proposal } = published();
  const empty = { id: 'later', title: 'Launch', stepIds: [], links: links() };
  design.phases.push(empty);
  const phases = [empty, ...design.phases.slice(0, -1)];
  const draft = applyDesignCommand(
    view,
    design,
    { kind: 'propose', proposal: { ...proposal, phases, sections: [] } },
    author,
  );
  const comment = {
    kind: 'comment',
    decisionId: '001',
    revision: 1,
    text: 'Launch first?',
    editId: empty.id,
  } as const;
  const result = applyDesignCommand(view, draft.design, comment, owner);
  expect(result.design.decisions[0]?.comments[0]?.editId).toBe(empty.id);
});

it('comments may point to a changed phase but not an unrelated step in the same snapshot', () => {
  const { design, apiId } = published();
  const phases = structuredClone(design.phases);
  phases[0]!.links = links(apiId);
  const draft = pending({ phases, sections: [] });
  const command = {
    kind: 'comment',
    decisionId: '001',
    revision: 1,
    text: 'What about legacy caches?',
  } as const;
  const commented = applyDesignCommand(
    view,
    draft.design,
    { ...command, editId: phases[0]!.id },
    owner,
  );
  expect(commented.design.decisions[0]?.comments[0]?.editId).toBe(phases[0]!.id);
  const reject = { ...command, kind: 'reject' as const, editId: phases[0]!.id };
  const rejected = applyDesignCommand(view, draft.design, reject, owner);
  expect(rejected.design.decisions[0]?.comments).toMatchObject([
    { editId: phases[0]!.id, text: command.text, outcome: 'rejected' },
  ]);
  expect(() => applyDesignCommand(view, draft.design, { ...reject, editId: '3' }, owner)).toThrow(
    RpcError,
  );
  expect(() => applyDesignCommand(view, draft.design, { ...command, editId: '3' }, owner)).toThrow(
    RpcError,
  );
});

it('refuses to amend a rule without naming a section it governs', () => {
  const { design, proposal } = pending();
  const accepted = applyDesignCommand(view, design, accept, owner).design;
  expect(() =>
    applyDesignCommand(
      view,
      accepted,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          amends: '001',
          sections: [{ ...api, sectionId: 'unrelated', baseRevision: 0 }],
        },
      },
      author,
    ),
  ).toThrow(RpcError);
});

it('follows decisions accepted out of proposal order for a step without a section', () => {
  const { design, proposal } = pending({
    plan: [{ kind: 'rename', stepId: '3', title: 'Verify upgrades and policy' }],
  });
  const first = applyDesignCommand(view, design, accept, owner).design;
  const replacement = (replaces: string, baseRevision: number, body: string) => ({
    ...proposal,
    plan: [],
    replaces,
    sections: proposal.sections.map((s) => ({ ...s, baseRevision, body })),
  });
  const second = applyDesignCommand(
    view,
    first,
    { kind: 'propose', proposal: replacement('001', 2, 'Delayed') },
    author,
  );
  const third = applyDesignCommand(
    view,
    second.design,
    { kind: 'propose', proposal: replacement('001', 2, 'Paused') },
    author,
  );
  const paused = applyDesignCommand(view, third.design, { ...accept, decisionId: '003' }, owner);
  const revised = applyDesignCommand(
    view,
    paused.design,
    {
      kind: 'revise',
      decisionId: '002',
      revision: 1,
      proposal: replacement('003', 3, 'Resumable'),
    },
    author,
  );
  const latest = applyDesignCommand(
    view,
    revised.design,
    { ...accept, decisionId: '002', revision: 2 },
    owner,
  );
  const reader = new DesignReader({ ...view, design: latest.design });
  expect(reader.step('3').decisions.map((d) => d.id)).toEqual(['002']);
  expect(reader.decision('001').status).toBe('accepted');
});

it('sends summary edits to every session by default without exposing unrelated sections', () => {
  const { design } = pending({ plan: [{ kind: 'summary', text: 'Operator and guide' }] });
  const { alerts } = applyDesignCommand(view, design, accept, owner);
  expect(alerts.planning).toMatchObject({
    summary: { before: 'Operator', after: 'Operator and guide' },
    sections: [],
  });
  expect(alerts.guide?.sections).toHaveLength(1);
});

it('alerts a broad dependant when a plan-only choice is replaced', () => {
  const { design, proposal } = pending({
    sections: [],
    plan: [{ kind: 'rename', stepId: '3', title: 'Test policy' }],
  });
  const first = applyDesignCommand(view, design, accept, owner).design;
  const update = applyDesignCommand(
    view,
    first,
    {
      kind: 'propose',
      proposal: {
        ...proposal,
        replaces: '001',
        plan: [{ kind: 'rename', stepId: '1', title: 'Verify defaults' }],
      },
    },
    author,
  );
  const result = applyDesignCommand(view, update.design, { ...accept, decisionId: '002' }, owner);
  expect(result.alerts.upgrade).toMatchObject({
    decisionId: '002',
    replaces: '001',
    stepIds: ['3'],
    sections: [],
  });
  expect(result.alerts.guide).toBeUndefined();
});

it('sends the reviewed summary to every affected session including those without steps', () => {
  const { design } = pending({
    global: true,
    sections: [],
    plan: [{ kind: 'summary', text: 'Operator and guide' }],
  });
  const result = applyDesignCommand(view, design, accept, owner);
  for (const id of view.sessionIds)
    expect(result.alerts[id]?.summary).toEqual({ before: 'Operator', after: 'Operator and guide' });
});

it('warns broad dependants of a replacement chain even when the intermediate decision has no step edits', () => {
  const { design, proposal } = pending({
    plan: [{ kind: 'rename', stepId: '3', title: 'Verify upgrades and policy' }],
  });
  const initial = applyDesignCommand(view, design, accept, owner).design;
  const replace = {
    ...proposal,
    plan: [],
    replaces: '001',
    sections: proposal.sections.map((s) => ({ ...s, baseRevision: 2, body: 'Paused' })),
  };
  const draft = applyDesignCommand(view, initial, { kind: 'propose', proposal: replace }, author);
  const replaced = applyDesignCommand(view, draft.design, { ...accept, decisionId: '002' }, owner);
  const amend = {
    ...proposal,
    plan: [],
    amends: '002',
    sections: [{ ...proposal.sections[0]!, baseRevision: 3, body: 'Resumable' }],
  };
  const revised = applyDesignCommand(
    view,
    replaced.design,
    { kind: 'propose', proposal: amend },
    author,
  );
  const latest = applyDesignCommand(view, revised.design, { ...accept, decisionId: '003' }, owner);
  expect(latest.alerts.upgrade?.sections).toMatchObject([{ after: { body: 'Resumable' } }]);
  expect(latest.alerts.controller).toBeUndefined();
});

describe('reviewing plan dependencies', () => {
  it('requires fresh review for a new direct link already inherited from the phase', () => {
    const { design, proposal, apiId } = published();
    design.phases[1]!.links = links(apiId);
    const draft = applyDesignCommand(
      view,
      design,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          sections: [],
          links: [{ stepId: '3', links: links(apiId), reason: 'Keep API after a move' }],
        },
      },
      author,
    );
    const updated = applyDesignCommand(
      view,
      draft.design,
      { kind: 'clarify', sectionId: apiId, baseRevision: 1, reason: 'Example', notes: 'Sample' },
      author,
    );
    expect(() => applyDesignCommand(view, updated.design, accept, owner)).toThrow(
      expect.objectContaining({ code: 'stale' }),
    );
  });

  it('checks amendments when a direct edit broadens a decision inherited from the phase', () => {
    const { design, proposal } = pending();
    const first = applyDesignCommand(view, design, accept, owner).design;
    const phases = structuredClone(first.phases);
    phases[1]!.reason = 'Document the policy';

    phases[1]!.links.decisionIds = ['001'];
    const withPhase = applyDesignCommand(
      view,
      first,
      { kind: 'propose', proposal: { ...proposal, sections: [], phases } },
      author,
    );
    const linked = applyDesignCommand(
      view,
      withPhase.design,
      { ...accept, decisionId: '002' },
      owner,
    ).design;
    const previous = linked.links.find((l) => l.stepId === '2')!;
    const expand = {
      ...proposal,
      sections: [],
      links: [{ ...previous, links: { ...previous.links, sectionIds: [] } }],
    };
    const draft = applyDesignCommand(view, linked, { kind: 'propose', proposal: expand }, author);
    const amendment = applyDesignCommand(
      view,
      draft.design,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          amends: '001',
          sections: [{ ...proposal.sections[1]!, baseRevision: 2, body: 'Paused' }],
        },
      },
      author,
    );
    const updated = applyDesignCommand(
      view,
      amendment.design,
      { ...accept, decisionId: '004' },
      owner,
    ).design;
    const reader = new DesignReader({ ...view, design: updated });
    expect(reader.step('2').decisions.map((d) => d.id)).not.toContain('004');
    expect(() =>
      applyDesignCommand(view, updated, { ...accept, decisionId: '003' }, owner),
    ).toThrow(/A linked decision changed/);
  });

  it('keeps unrelated amendments out of a section-specific decision link', () => {
    const { design, proposal, apiId } = pending();
    const accepted = applyDesignCommand(view, design, accept, owner).design;
    const link = {
      ...proposal,
      sections: [],
      links: [{ stepId: '3', reason: 'API', links: { ...links(apiId), decisionIds: ['001'] } }],
    };
    const draft = applyDesignCommand(view, accepted, { kind: 'propose', proposal: link }, author);
    const amendment = applyDesignCommand(
      view,
      draft.design,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          amends: '001',
          sections: [{ ...proposal.sections[1]!, baseRevision: 2, body: 'Paused' }],
        },
      },
      author,
    );
    const updated = applyDesignCommand(
      view,
      amendment.design,
      { ...accept, decisionId: '003' },
      owner,
    ).design;
    const fresh = applyDesignCommand(view, updated, { kind: 'propose', proposal: link }, author);
    expect(Object.values(fresh.design.decisions.at(-1)!.decisionTargets!)).toEqual([['001']]);
    const approved = applyDesignCommand(view, updated, { ...accept, decisionId: '002' }, owner);
    const reader = new DesignReader({ ...view, design: approved.design });
    expect(reader.step('3').decisions.map((d) => d.id)).toEqual(['001', '002']);
  });

  it.each(['step', 'phase'])(
    'checks the current decision before removing a %s dependency',
    (target) => {
      const { design, proposal } = pending();
      const first = applyDesignCommand(view, design, accept, owner).design;
      const dependency = { ...links(), decisionIds: ['001'] };
      const phases = structuredClone(first.phases);
      if (target === 'phase') phases[1]!.links = dependency;
      else first.links.push({ stepId: '3', reason: 'Policy tests', links: dependency });
      const linked = { ...first, phases };
      const remove = {
        ...proposal,
        sections: [],
        ...(target === 'phase'
          ? { phases: first.phases }
          : {
              links: [{ stepId: '3', reason: 'Separate tests', links: links() }],
            }),
      };
      const draft = applyDesignCommand(view, linked, { kind: 'propose', proposal: remove }, author);
      const replacement = applyDesignCommand(
        view,
        draft.design,
        {
          kind: 'propose',
          proposal: {
            ...proposal,
            replaces: '001',
            sections: proposal.sections.map((s) => ({ ...s, baseRevision: 2, body: 'Paused' })),
          },
        },
        author,
      );
      const updated = applyDesignCommand(
        view,
        replacement.design,
        { ...accept, decisionId: '003' },
        owner,
      ).design;
      expect(
        new DesignReader({ ...view, design: updated }).step('3').decisions.map((d) => d.id),
      ).toEqual(['003']);
      expect(() =>
        applyDesignCommand(view, updated, { ...accept, decisionId: '002' }, owner),
      ).toThrow(expect.objectContaining({ code: 'stale' }));
      const fresh = applyDesignCommand(
        view,
        updated,
        { kind: 'propose', proposal: remove },
        author,
      );
      const applied = applyDesignCommand(
        view,
        fresh.design,
        { ...accept, decisionId: '004' },
        owner,
      );
      expect(
        new DesignReader({ ...view, design: applied.design }).step('3').decisions.map((d) => d.id),
      ).toEqual(['004']);
    },
  );

  it('links every step that inherits a changed phase dependency to the rationale', () => {
    const { design, controllerId } = published();
    const phases = structuredClone(design.phases);
    phases[1]!.reason = 'Explain upgrade behavior';
    phases[1]!.links = links(controllerId);
    const draft = pending({ sections: [], phases });
    const approved = applyDesignCommand(view, draft.design, accept, owner);
    const reader = new DesignReader({ ...view, design: approved.design });
    expect(reader.step('1').decisions).toEqual([]);
    for (const id of ['2', '3'])
      expect(reader.step(id).decisions.map((d) => d.id)).toEqual(['001']);
  });

  it.each(['step', 'phase'])(
    'requires fresh review if a proposed %s link now points to a replaced decision',
    (target) => {
      const { design, proposal } = pending();
      const first = applyDesignCommand(view, design, accept, owner).design;
      const dependency = { ...links(), decisionIds: ['001'] };
      const phases = structuredClone(first.phases);
      phases[1]!.reason = 'Explain upgrade behavior';
      phases[1]!.links = dependency;
      const linkProposal = {
        ...proposal,
        sections: [],
        ...(target === 'phase'
          ? { phases }
          : { links: [{ stepId: '3', reason: 'Test this policy', links: dependency }] }),
      };
      const draft = applyDesignCommand(
        view,
        first,
        { kind: 'propose', proposal: linkProposal },
        author,
      );
      const replacement = applyDesignCommand(
        view,
        draft.design,
        {
          kind: 'propose',
          proposal: {
            ...proposal,
            replaces: '001',
            sections: proposal.sections.map((s) => ({ ...s, baseRevision: 2, body: 'Paused' })),
          },
        },
        author,
      );
      const updated = applyDesignCommand(
        view,
        replacement.design,
        { ...accept, decisionId: '003' },
        owner,
      ).design;
      expect(() =>
        applyDesignCommand(view, updated, { ...accept, decisionId: '002' }, owner),
      ).toThrow(expect.objectContaining({ code: 'stale' }));
      expect(() =>
        applyDesignCommand(view, updated, { kind: 'propose', proposal: linkProposal }, author),
      ).toThrow(/001/);
    },
  );

  it.each<ReviewProposal['plan'][number]>([
    { kind: 'add', title: 'Validate', sessionId: 'guide', after: null },
    { kind: 'move', stepId: '3', after: null },
  ])('requires a new review when the first phase changes before $kind', (change) => {
    const { design, apiId, proposal } = pending({ sections: [], plan: [change] });
    const phases = structuredClone(design.phases);
    phases[0]!.links = links(apiId);
    const other = applyDesignCommand(
      view,
      design,
      { kind: 'propose', proposal: { ...proposal, plan: [], phases } },
      author,
    );
    const updated = applyDesignCommand(
      view,
      other.design,
      { ...accept, decisionId: '002' },
      owner,
    ).design;
    expect(() => applyDesignCommand(view, updated, accept, owner)).toThrow(
      expect.objectContaining({ code: 'stale' }),
    );
  });

  it.each(['direct', 'inherited', 'phase'])(
    'checks the revision of each new %s dependency',
    (kind) => {
      const { apiId, controllerId, design } = published();
      const phases = structuredClone(design.phases);
      phases[1]!.reason = 'Explain upgrade behavior';
      phases[1]!.links = links(controllerId);
      const patch: Partial<ReviewProposal> =
        kind === 'direct'
          ? {
              links: [
                { stepId: '2', reason: 'Document behavior', links: links(apiId, controllerId) },
              ],
            }
          : kind === 'inherited'
            ? { plan: [{ kind: 'move', stepId: '3', after: '1' }] }
            : { phases };
      const draft = pending({ sections: [], ...patch }).design;
      const updated = applyDesignCommand(
        view,
        draft,
        {
          kind: 'clarify',
          sectionId: controllerId,
          baseRevision: 1,
          notes: 'New guidance',
          reason: 'Explain',
        },
        author,
      ).design;
      expect(() => applyDesignCommand(view, updated, accept, owner)).toThrow(
        expect.objectContaining({ code: 'stale' }),
      );
      const unrelated = applyDesignCommand(
        view,
        draft,
        {
          kind: 'clarify',
          sectionId: apiId,
          baseRevision: 1,
          notes: 'Unrelated',
          reason: 'Explain',
        },
        author,
      ).design;
      expect(applyDesignCommand(view, unrelated, accept, owner).design.decisions[0]?.status).toBe(
        'accepted',
      );
    },
  );

  it('distinguishes positions in a same-phase move', () => {
    const { design } = pending({ sections: [], plan: [{ kind: 'move', stepId: '2', after: '3' }] });
    const { alerts } = applyDesignCommand(view, design, accept, owner);
    const phaseId = design.phases[1]!.id;
    expect(alerts.guide?.steps).toMatchObject([
      {
        beforeContext: { phaseId, position: 2 },
        afterContext: { phaseId, position: 3 },
      },
    ]);
  });

  it('separates historical design scope from the current dependencies', () => {
    const { design } = published();
    const section = design.sections[0]!;
    const { id, history, ...first } = section;
    history.push({ ...first, global: true });
    section.revision = 2;
    const reader = new DesignReader({ ...view, design });
    const old = reader.section(id, 1);
    expect(old).toMatchObject({
      global: true,
      currentLinks: { projectWide: false, steps: [{ id: '2' }] },
    });
    expect(old).not.toHaveProperty('projectWide');
    expect(old).not.toHaveProperty('steps');
    expect(reader.section(id)).toMatchObject({ projectWide: false, steps: [{ id: '2' }] });
  });

  it('lists only the latest shares while a step keeps its pinned version', () => {
    const { design } = published();
    const first = {
      id: 'sketch',
      version: 1,
      name: 'Sketch',
      digest: 'first',
      size: 10,
      at: 1,
      memberId: 'owner',
      sessionId: null,
    };
    const other = { ...first, id: 'other' };
    const latest = { ...first, version: 2, digest: 'second' };
    design.files.push(first, other, latest);
    design.phases[1]!.links.files = [{ fileId: first.id, version: 1 }];
    const reader = new DesignReader({ ...view, design });
    expect(reader.overview().sharedFiles).toEqual([latest, other]);
    expect(reader.step('2').files).toEqual([first]);
  });

  it('includes the old and new dependencies and the exact inherited file version', () => {
    const { design, apiId, controllerId, proposal } = published();
    const pin = { fileId: 'sketch', version: 2 };
    design.files.push({
      id: 'sketch',
      version: 2,
      name: 'Sketch',
      digest: 'digest',
      size: 10,
      at: 1,
      memberId: 'owner',
      sessionId: null,
    });
    design.phases[1]!.links.files = [pin];
    const draft = applyDesignCommand(
      view,
      design,
      {
        kind: 'propose',
        proposal: {
          ...proposal,
          sections: [],
          links: [{ stepId: '2', reason: 'Swap', links: links(controllerId) }],
        },
      },
      author,
    );
    const { alerts } = applyDesignCommand(view, draft.design, accept, owner);
    expect(alerts.guide?.steps).toMatchObject([
      {
        beforeContext: { links: { sectionIds: [apiId], files: [pin] } },
        afterContext: { links: { sectionIds: [controllerId], files: [pin], decisionIds: ['001'] } },
      },
    ]);
  });
});
