import type { HostItem, Phase, PhaseItem, PhaseLink } from '@sessionhub/protocol';
import { artifact, session } from '../../stories/fixtures.ts';
import {
  cacheClusterExamples,
  cacheClusterFields,
  operatorExample,
  reconciliation,
} from './designExamples.ts';
import { gitExample } from './projectGitData.ts';
import { storyProject } from './storyData.ts';

export const project = {
  ...storyProject.project,
  name: operatorExample.name,
  summary: operatorExample.summary,
};

export const projectFiles = [
  {
    kind: 'file',
    path: 'initial-design.md',
    sharedBy: 'You',
    title: 'Initial operator design',
    note: 'Original proposal · Markdown',
    body: operatorExample.baseline,
  },
  {
    kind: 'file',
    path: 'cachecluster-examples.md',
    sharedBy: 'Sam',
    title: 'CacheCluster examples',
    note: 'Explicit update policy · YAML and Go',
    body: cacheClusterExamples,
  },
] as const;

export const originalDecision = {
  id: '003',
  title: 'Support rolling and manual updates',
  reason:
    'We chose Rolling as the default so small teams could deploy fixes without coordinating restarts. Teams that needed a maintenance window could select Manual.',
};

export const decision = {
  id: '017',
  by: 'Sam',
  title: 'Make rolling updates opt-in',
  reason:
    'A routine image change restarted a production cache during peak traffic. Require teams to opt in to rolling updates. Keep both policies and respect explicit choices.',
  amends: originalDecision.id,
  changeId: '42',
};

export const upgradeDecision = {
  id: '016',
  title: 'Preserve stored policies on upgrade',
  reason:
    'Existing clusters keep the policy saved when they were created. Changing a default should never force a scheduled restart.',
  topic: 'Rollout guarantees',
  from: 'Sam',
  message:
    'We should check what happens to the oldest clusters. Some were created before we stored an update policy.',
} as const;

export const pastDecisions = [
  upgradeDecision,
  {
    id: '015',
    title: 'Report the last observed generation',
    reason:
      'Expose the generation the controller has processed so teams can tell whether a status report reflects the latest configuration.',
    topic: 'Status during a rollout',
    from: 'Your agent',
    message:
      'The controller can report the observed generation even when it defers pod replacement.',
  },
  {
    id: '014',
    title: 'Allow teams to pause reconciliation',
    reason:
      'Teams need a safe way to pause changes during maintenance without deleting the resource.',
    topic: 'Paused workloads',
    from: 'Sam',
    message: 'I verified that a paused cache keeps its current pods while the image changes.',
  },
] as const;
export type PastDecision = (typeof pastDecisions)[number];

const defaults = { before: 'Rolling', after: 'Manual' } as const;

export const sections = {
  api: {
    title: 'CacheCluster API',
    revision: 4,
    before: 'spec.updatePolicy: ' + defaults.before,
    after: 'spec.updatePolicy: ' + defaults.after,
    detail: 'Default for new resources when the field is omitted. Explicit values always win.',
  },
  controller: {
    title: 'Reconciliation',
    revision: 3,
    before: 'If the policy is missing, start a rolling update.',
    after:
      'Start a rolling update only for Rolling. When the policy is missing or Manual, wait for the team to replace pods.',
    detail: 'Reconcile the desired image even when replacement is deferred.',
  },
  compatibility: {
    title: 'Upgrade compatibility',
    revision: 2,
    before: 'Preserve the stored update policy on existing clusters.',
    after: null,
    detail: 'The new default applies only at creation. Existing clusters keep their stored value.',
  },
} as const;

export type SectionId = keyof typeof sections;

export const sectionIds = Object.keys(sections) as SectionId[];
export const designArtifacts = sectionIds.map((id, index) =>
  artifact({ id: index + 1, title: sections[id].title }),
);
export const decisionArtifact = artifact({
  id: designArtifacts.length + 1,
  title: decision.id + ' ' + decision.title,
});
export const decisionHistory = [...pastDecisions, originalDecision].map((entry, index) => ({
  entry,
  label: artifact({ id: decisionArtifact.id + index + 1, title: entry.id + ' ' + entry.title }),
}));

function designLink(section: SectionId): PhaseLink {
  return { kind: 'artifact', artifactId: sectionIds.indexOf(section) + 1 };
}

export const designDiff = {
  api: cacheClusterFields(defaults),
  controller: reconciliation(
    'Update the desired image. Respect an explicit Rolling or Manual policy.' +
      '<del>− ' +
      sections.controller.before +
      '</del>' +
      '<ins>+ ' +
      sections.controller.after +
      '</ins>',
  ),
};

const operatorRepo = {
  slug: 'example/' + operatorExample.repository,
  name: operatorExample.repository,
  path: '/work/' + operatorExample.repository,
  base: 'main',
};
const docsRepo = {
  name: 'cache-operator-docs',
  slug: 'example/cache-operator-docs',
  path: '/work/cache-operator-docs',
  base: 'main',
};
export const repositories = [operatorRepo, docsRepo];

const apiPr = gitExample({
  repository: operatorRepo.name,
  kind: 'pr',
  number: 82,
  ownerSessionId: 'session-07',
  title: 'Define the CacheCluster API',
  body: 'Adds the CacheCluster resource and validates the update policy at admission. The controller and the API guide depend on these fields.',
});
const controllerPr = gitExample({
  repository: operatorRepo.name,
  kind: 'pr',
  number: 83,
  ownerSessionId: 'session-08',
  draft: true,
  login: 'sam',
  title: 'Reconcile the StatefulSet',
  body: 'Applies image changes to the StatefulSet and checks the update policy before replacing a pod. Depends on the API in #82.',
});
const docsPr = gitExample({
  repository: docsRepo.name,
  kind: 'pr',
  number: 12,
  ownerSessionId: 'session-12',
  draft: true,
  login: 'sam',
  title: 'Publish the CacheCluster reference',
  body: 'Documents the API fields, upgrade behavior and example manifests.',
});
export const docsRequirement = {
  sourceStepId: '09',
  consumerStepId: '12',
  output: 'The guide needs proof that upgrades preserve the stored update policy.',
  check: 'Check the Manual and Rolling examples against the merged tests.',
  result:
    'Both stored policies survived the upgrade. The agent updated the example and reran the checks.',
} as const;
const upgradeIssue = gitExample({
  repository: operatorRepo.name,
  kind: 'issue',
  number: 79,
  ownerSessionId: 'session-09',
  title: 'Preserve stored policies on upgrade',
  body: 'Verify that upgrading an existing cache preserves its update policy, even when the default changes.',
});
const validationIssue = gitExample({
  repository: operatorRepo.name,
  kind: 'issue',
  number: 76,
  ownerSessionId: 'session-07',
  title: 'Reject invalid update policies',
  body: 'Validate the policy on admission. Only Rolling and Manual are allowed.',
});
const retainedPr = gitExample({
  repository: operatorRepo.name,
  kind: 'pr',
  number: 81,
  ownerSessionId: 'session-archived',
  title: 'Add a readiness probe',
  body: 'Expose the operator readiness endpoint so deployments wait for the informer cache to sync.',
});
const docsIssue = gitExample({
  repository: docsRepo.name,
  kind: 'issue',
  number: 9,
  ownerSessionId: 'session-07',
  title: 'Document allowed update policies',
  body: 'Describe the API validation rules and include examples for both supported policies.',
});
const upgradePr = gitExample({
  repository: operatorRepo.name,
  ownerSessionId: 'session-09',
  kind: 'pr',
  number: 86,
  title: 'Verify upgrades of existing caches',
  body: 'Test that an upgrade preserves stored update policies. Merging this PR completes the upgrade verification step.',
});

export type UpgradeStage = 'testing' | 'open' | 'checking' | 'checked' | 'ready';

function withState(item: HostItem, state: 'merged' | 'open'): HostItem {
  return { ...item, pullRequest: { ...item.pullRequest!, state } };
}

export function reviewExample(stage: UpgradeStage) {
  const upstream =
    stage === 'testing' ? null : stage === 'open' ? upgradePr : withState(upgradePr, 'merged');
  const completed = upstream?.pullRequest?.state === 'merged';
  const guide = stage === 'ready' ? withState(docsPr, 'open') : docsPr;
  const items = projectGitItems.map((item) => (item.key === guide.key ? guide : item));
  if (upstream) items.push(upstream);
  return { upstream, guide, items, completed };
}

const replacementPr = gitExample({
  repository: operatorRepo.name,
  ownerSessionId: 'session-13',
  kind: 'pr',
  number: 85,
  title: 'Test manual pod replacement',
  body: 'Verify the manual policy with a rolling image change. This tests pod replacement on a running cluster and can merge independently of upgrade verification.',
});

const replicaPr = gitExample({
  repository: operatorRepo.name,
  ownerSessionId: 'session-07',
  kind: 'pr',
  number: 84,
  draft: true,
  title: 'Validate replica limits',
  body: 'Require a positive replica count within the supported range.',
});
export const draftReasons = new Map([
  [controllerPr.url, 'Waiting for the API in cache-operator#82.'],
  [replicaPr.url, 'Replica validation is still in progress.'],
]);

export const projectGitItems = [
  apiPr,
  controllerPr,
  docsPr,
  upgradeIssue,
  validationIssue,
  docsIssue,
  replicaPr,
  gitExample({
    repository: operatorRepo.name,
    ownerSessionId: 'session-07',
    kind: 'issue',
    number: 77,
    title: 'Specify default cache size',
    body: 'Choose the default size for new CacheCluster resources.',
  }),
  gitExample({
    repository: operatorRepo.name,
    ownerSessionId: 'session-08',
    kind: 'issue',
    number: 78,
    login: 'sam',
    title: 'Keep paused caches stable',
    body: 'Avoid replacing pods while reconciliation is paused.',
  }),
  gitExample({
    repository: operatorRepo.name,
    ownerSessionId: 'session-08',
    kind: 'issue',
    number: 80,
    login: 'sam',
    title: 'Report the observed generation',
    body: 'Reflect the last processed generation in status.',
  }),
  replacementPr,
  retainedPr,
];
export const statefulSetDocs =
  'https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/';

export interface Step {
  id: string;
  title: string;
  section: SectionId;
  sessionTitle: string;
  resources?: PhaseLink[];
  repository?: string;
  update?: { time: string; text: string };
  owner: string;
}

export const steps: Step[] = [
  {
    id: '07',
    title: 'Implement the CacheCluster CRD',
    section: 'api',
    sessionTitle: 'Define the API',
    resources: [{ kind: 'file', path: projectFiles[1].path }, apiPr, validationIssue],
    owner: 'You',
  },
  {
    id: '08',
    title: 'Reconcile the StatefulSet',
    section: 'controller',
    sessionTitle: 'Build the controller',
    resources: [
      ...decisionHistory.map(({ label }) => ({ kind: 'artifact' as const, artifactId: label.id })),
      controllerPr,
      { kind: 'web', url: statefulSetDocs },
    ],
    update: {
      time: '10:37',
      text: 'Found a rolling restart when the policy is missing. Waiting for decision 017.',
    },
    owner: 'Sam',
  },
  {
    id: '09',
    title: 'Verify upgrades of existing caches',
    section: 'compatibility',
    sessionTitle: 'Test upgrades',
    resources: [upgradeIssue],
    update: { time: '10:31', text: 'Checking that upgrades preserve stored policies.' },
    owner: 'You',
  },
  {
    id: '12',
    title: 'Generate the configuration reference',
    section: 'api',
    sessionTitle: 'Write the API guide',
    resources: [docsPr],
    repository: docsRepo.path,
    owner: 'Sam',
  },
  {
    id: '13',
    title: 'Verify the rollout sequence',
    section: 'controller',
    sessionTitle: 'Test pod replacement',
    resources: [replacementPr],
    owner: 'You',
  },
];

export const planEdits = [
  {
    id: '10',
    section: 'api',
    before: null,
    after: 'Test omitted and explicit update policies at admission',
    linkReason:
      'The new default must apply only when the policy is missing. Explicit Rolling must still work.',
  },
  {
    id: '11',
    section: 'controller',
    before: 'Document automatic rollouts',
    after: 'Document manual replacement and opt-in rollouts',
    linkReason:
      'The guide still promises automatic rollouts. It needs to explain when the controller waits.',
  },
] as const;

export function stepNumber(index: number) {
  return String(index + 1).padStart(2, '0');
}

function operatorPlan(version: 'before' | 'after') {
  const items: PhaseItem[] = steps.map((step) => ({
    stepId: step.id,
    title: step.title,
    state: 'doing',
    links: [designLink(step.section), ...(step.resources ?? [])],
    note: step.owner,
  }));
  for (const edit of planEdits) {
    const title = edit[version];
    if (!title) continue;
    items.push({
      stepId: edit.id,
      title,
      state: 'next',
      links:
        version === 'after'
          ? [designLink(edit.section), { kind: 'artifact', artifactId: decisionArtifact.id }]
          : [],
    });
  }
  const phase = {
    title: 'Build the operator',
    state: 'doing' as const,
    items: items.sort((a, b) => Number(a.stepId) - Number(b.stepId)),
  } satisfies Phase;
  const phases: Phase[] = [
    {
      title: 'Agree on the API',
      state: 'done',
      items: [
        {
          title: 'Define the CacheCluster fields',
          state: 'done',
          links: [
            {
              kind: 'pr',
              url: 'https://git.example/example/cache-operator/pull/82',
              number: 82,
            },
            {
              kind: 'issue',
              url: 'https://git.example/example/cache-operator/issues/77',
              number: 77,
            },
          ],
        },
        {
          title: 'Publish the initial design',
          state: 'done',
          links: [{ kind: 'file', path: projectFiles[0].path }],
        },
      ],
    },
    phase,
    {
      title: 'Ship it',
      state: 'next',
      items: [
        { title: 'Publish the API reference', state: 'next' },
        { title: 'Release the operator image', state: 'next' },
      ],
    },
  ];
  const stepNumbers = new Map(phase.items.map((item, index) => [item.stepId, stepNumber(index)]));
  return { phases, phase, stepNumbers };
}

export const originalPlan = operatorPlan('before');
export const proposedPlan = operatorPlan('after');

export const sessions = steps.map((step) => ({
  owner: step.owner,
  ...session({
    id: 'session-' + step.id,
    title: step.sessionTitle,
    projectId: project.id,
    cwd: step.repository ?? operatorRepo.path,
    state: 'working',
  }),
}));

export const affected = steps.filter((step) => sections[step.section].after !== null);
