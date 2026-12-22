export interface DesignExample {
  name: string;
  repository: string;
  sessionTitle: string;
  summary: string;
  baseline: Record<string, string>;
  build: string;
  firstStepSections: string[];
  tasks: string[];
  finish: string;
  question: string;
  proposal: {
    section: string;
    title: string;
    reason: string;
    after: string;
    task: string;
    action: string;
  };
}

const exportScope = `Every export contains the entire session, including all activity, phases, changes and discussion threads.

Include each phase’s ordered steps and links. Preserve session and phase IDs. Read the session at a single point in time so a message that arrives mid-export cannot leave a dangling thread reference.`;

export const exportExample: DesignExample = {
  name: 'Session export',
  repository: 'sessionhub',
  sessionTitle: 'Plan session exports',
  summary: 'Save a session as a portable JSON file so a teammate can review the work offline.',
  baseline: {
    'Export scope': exportScope,
    'File format': `Write one versioned JSON file per session. Keep phases in the same order as the session Overview.

| Field | Type | Rule |
| --- | --- | --- |
| version | integer | Required, currently 1 |
| sessionId | string | Original session ID |
| phases | array | Ordered by position in the Overview |
| activity | array | Oldest first, with UTC timestamps |
| changes | array | Repository and relative path for each change |
| threads | array | Preserve reply order and thread IDs |

An empty collection is an empty array. Readers must tolerate additional fields in version 1.

~~~json
{
  "version": 1,
  "sessionId": "s-024",
  "phases": [],
  "activity": [],
  "changes": [],
  "threads": []
}
~~~`,
    'Entry points': `The CLI and the desktop Export button both call sessions.export. The daemon builds the file so both exports match.

The command accepts a session ID and an output path. Use a single dash for standard output. Report errors on standard error. Exit with code 2 for an unknown session. The desktop asks for the destination before starting the export.

~~~bash
sessionhub export s-024 ./session.json
sessionhub export s-024 - | jq '.phases'
~~~`,
    'Terminal history': `Leave raw terminal output out of the shared file. Only include the structured session record.

Exclude terminal scrollback and shell history, including from attachments. A string that appears only in terminal output must never appear in the exported JSON.`,
  },
  build: 'Build the export',
  firstStepSections: ['Export scope', 'File format', 'Entry points', 'Terminal history'],
  tasks: [
    'Implement sessions.export in the daemon',
    'Add the sessionhub export command',
    'Add the desktop Export button',
    'Verify the export excludes terminal-only data',
  ],
  finish: 'Verify the exported file and publish the format guide',
  question: 'Sam runs an export every evening. Can we send only what changed since yesterday?',
  proposal: {
    section: 'Export scope',
    title: 'Allow incremental exports',
    reason:
      'Sam exports a long session every evening. Filtering in the daemon avoids transferring yesterday’s work again. The trade-off is that readers must distinguish a partial export from a complete one.',
    after: `Export the whole session by default. With --since, include only activity, phase changes and thread updates since the supplied time. Mark the file as partial.

Accept an RFC 3339 timestamp in the CLI and pass it to sessions.export as since. Include updates at the exact boundary. Reject invalid timestamps before writing a file. Set partial to true and record the cutoff in UTC. Without since, preserve the full export and the existing file format.`,
    task: 'Add --since to the CLI and test the time boundary in the daemon',
    action: 'Propose incremental exports',
  },
};

type UpdatePolicy = 'Rolling' | 'Manual';

export function cacheClusterFields(
  policy: UpdatePolicy | { before: UpdatePolicy; after: UpdatePolicy },
  replicas = 1,
) {
  const row = (value: UpdatePolicy, field = 'spec.updatePolicy') =>
    `| ${field} | ${value} | string | No | Rolling or Manual |`;
  const policyRows =
    typeof policy === 'string'
      ? row(policy)
      : [
          row(policy.before, '<del>− spec.updatePolicy</del>'),
          row(policy.after, '<ins>+ spec.updatePolicy</ins>'),
        ].join('\n');
  return `\`CacheCluster\` declares a cache size, replica count and update policy. The operator manages one \`StatefulSet\` per resource.

**cache.example.io/v1alpha1 · CacheCluster**

| Field | Default | Type | Required | Constraints |
| --- | --- | --- | --- | --- |
| spec.sizeMiB | None | integer | Yes | 64–16384 per replica |
| spec.replicas | ${replicas} | integer | No | 1–9 |
${policyRows}
| spec.paused | false | boolean | No | true or false |`;
}

export const cacheClusterExamples = `**Example resource with an explicit rolling update policy**

~~~yaml
apiVersion: cache.example.io/v1alpha1
kind: CacheCluster
metadata:
  name: search
spec:
  sizeMiB: 256
  updatePolicy: Rolling
  paused: false
~~~

Reject missing \`sizeMiB\`, out-of-range values and unknown policies at admission. Apply defaults only to omitted fields. A user-supplied replica count always wins.

**Go API type**

A pointer distinguishes an omitted \`replicas\` value from an explicit zero, which fails validation.

~~~go
type CacheClusterSpec struct {
    SizeMiB      int32  \`json:"sizeMiB"\`
    Replicas     *int32 \`json:"replicas,omitempty"\`
    UpdatePolicy string \`json:"updatePolicy,omitempty"\`
    Paused       bool   \`json:"paused,omitempty"\`
}
~~~`;

export function reconciliation(policy: string) {
  return `Converge the StatefulSet and Service on the requested configuration. Leave paused workloads untouched.

1. Read the namespaced CacheCluster. For a paused cluster, record the pause and skip workload writes.
2. Ensure the Service and StatefulSet have the resource as owner. Never adopt another cluster’s workload.
3. Apply the desired replica count from the defaulted spec.
4. ${policy}
5. Update status only when an observed value changes. A second reconciliation on unchanged input performs no writes.`;
}

const spec = cacheClusterFields('Rolling') + '\n\n' + cacheClusterExamples;

export const operatorExample: DesignExample = {
  name: 'Cache operator',
  repository: 'cache-operator',
  sessionTitle: 'Define the CacheCluster API',
  summary:
    'Let teams run a cache in their Kubernetes namespace by declaring one CacheCluster resource.',
  baseline: {
    'CacheCluster spec': spec,
    'Status and conditions': `Report the number of ready replicas and whether the controller has observed the latest generation.

| Field | Type | Meaning |
| --- | --- | --- |
| status.readyReplicas | integer | Replicas ready to serve requests |
| status.observedGeneration | integer | Last generation the controller processed |
| status.conditions | array | One entry per condition type |

Set Ready to true only when all desired replicas are ready and the generation matches. When paused, set the Paused condition and preserve the last observed replica count.`,
    Reconciliation: reconciliation('With Manual updates, leave pod replacement to the owner.'),
    Compatibility: `Keep existing explicit values stable when a default changes.

Existing resources retain their persisted replica count across upgrades. Reconciliation must preserve their desired scale even when the default for new resources changes.`,
  },
  build: 'Build the operator',
  firstStepSections: ['CacheCluster spec', 'Compatibility'],
  tasks: [
    'Implement the CacheCluster CRD',
    'Reconcile the StatefulSet and Service',
    'Report status and conditions',
  ],
  finish: 'Publish the API reference and example manifests',
  question:
    'New caches need redundancy. Can we default to three replicas while leaving explicit counts alone?',
  proposal: {
    section: 'CacheCluster spec',
    title: 'Default new caches to three replicas',
    reason:
      'A single pod leaves a cache unavailable during restarts. We chose redundancy by default over asking each team to opt in. New caches will use more memory, but teams with tighter budgets can still choose a smaller deployment.',
    after: cacheClusterFields('Rolling', 3) + '\n\n' + cacheClusterExamples,
    task: 'Test omitted, explicit and invalid replica counts and existing resources',
    action: 'Propose three replicas',
  },
};
