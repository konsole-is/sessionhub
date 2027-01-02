import type {
  PendingPlanChange,
  PendingQuestion,
  PlanChangeTouch,
  ProjectStep,
  ProjectDecision,
  ProjectView,
  Session,
} from '@sessionhub/protocol';

export const pendingQuestion = (patch: Partial<PendingQuestion> = {}): PendingQuestion => ({
  id: 'item:0',
  groupId: 'item',
  title: 'Which servers?',
  options: ['Dedicated', 'Shared'],
  at: 1,
  status: 'ready',
  ...patch,
});

export const session = (patch: Partial<Session> = {}): Session => ({
  id: 's1',
  title: 'Add retries',
  cwd: '/work/widgets-api',
  agent: 'claude',
  state: 'idle',
  outside: false,
  parentId: null,
  agentSessionId: null,
  configDir: null,
  transcriptPath: null,
  attention: null,
  needsReopen: false,
  hooksSeen: true,
  workspaces: ['/work/widgets-api'],
  createdAt: 0,
  updatedAt: 0,
  endedAt: null,
  ...patch,
});

export const projectStep = (
  patch: Partial<ProjectStep> & Pick<ProjectStep, 'id'>,
): ProjectStep => ({
  title: `Step ${patch.id}`,
  state: 'next',
  sessionId: null,
  links: [],
  ...patch,
});

export const touch = (patch: Partial<PlanChangeTouch> = {}): PlanChangeTouch => ({
  stepId: 'st1',
  stepTitle: 'Export command',
  sessionId: 's2',
  sessionTitle: 'Export (Sam)',
  state: 'doing',
  phasesDone: 2,
  phasesTotal: 3,
  ...patch,
});

export const pendingChange = (patch: Partial<PendingPlanChange> = {}): PendingPlanChange => ({
  id: 'c1',
  projectId: 'p1',
  changes: [{ kind: 'remove', stepId: 'st1' }],
  reason: null,
  touches: [touch()],
  requestedBy: null,
  at: 0,
  ...patch,
});

/** A pending decision of the session `s1` that changes nothing in the design or the plan. */
export const projectDecision = (patch: Partial<ProjectDecision> = {}): ProjectDecision => {
  const nothing = { sections: [], summary: '', steps: [], links: [], phases: [] };
  return {
    id: '001',
    kind: 'decision',
    revision: 1,
    status: 'pending',
    memberId: 'owner',
    sessionId: 's1',
    at: 1,
    history: [],
    before: nothing,
    after: nothing,
    proposal: {
      title: 'Export two items',
      reason: 'Include a backup',
      alternatives: '',
      consequences: '',
      sections: [],
      plan: [],
      links: [],
    },
    affected: [],
    comments: [],
    ...patch,
  };
};

export const projectView = (patch: Partial<ProjectView> = {}): ProjectView => ({
  project: {
    id: 'p1',
    name: 'Session export',
    summary: '',
    ownerId: 'owner',
    createdAt: 0,
    updatedAt: 0,
  },
  steps: [],
  sessionIds: [],
  repositories: [],
  pending: [],
  ...patch,
});
