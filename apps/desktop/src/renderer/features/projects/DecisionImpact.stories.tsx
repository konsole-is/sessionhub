import {
  Children,
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { defaultConfig, type HostItem, type Phase, type PhaseLink } from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import { Button, IconButton } from '../../components/Button.tsx';
import { Dialog, dialogOpen } from '../../components/Dialog.tsx';
import { LinkLabel, LinkLabels, Phases, type PhaseLinkContext } from '../overview/Phases.tsx';
import { Sidebar } from '../sidebar/Sidebar.tsx';
import { groupSessions } from '../sidebar/grouping.ts';
import { Icon } from '../../components/Icon.tsx';
import overview from '../overview/Overview.module.css';
import { RepositoryRows } from './ProjectRepositories.tsx';
import { ProjectColumns, type ProjectTab } from './ProjectColumns.tsx';
import { ProjectNotifications } from './ProjectNotifications.tsx';
import { DesignMarkdown } from './DesignMarkdown.tsx';
import { itemState } from '../git/git.ts';
import type { MergeRequirement } from './MergePrerequisite.tsx';
import { ProjectSessionPage } from './ProjectSessionPage.tsx';
import { ProjectGitPage } from './ProjectGitPage.tsx';
import { ProjectFilePage, useDetailPage, useFilePage } from './ProjectFilePage.tsx';
import { cacheClusterExamples } from './designExamples.ts';
import {
  DecisionDiscussion,
  exampleConversation,
  useDiscussions,
  type DiscussionState,
  type Verdict,
} from './DecisionDiscussion.tsx';
import {
  affected,
  decision,
  decisionArtifact,
  decisionHistory,
  docsRequirement,
  draftReasons as otherDraftReasons,
  designArtifacts,
  designDiff,
  originalPlan,
  proposedPlan,
  originalDecision,
  upgradeDecision,
  type PastDecision,
  planEdits,
  project,
  projectFiles,
  reviewExample,
  type UpgradeStage,
  repositories,
  type SectionId,
  sectionIds,
  sections,
  sessions,
  statefulSetDocs,
  stepNumber,
  steps,
  type Step,
} from './decisionImpactData.ts';
import ui from './ProjectDiscussion.module.css';
import view from './DesignWalkthrough.module.css';
import styles from './DecisionImpact.module.css';

type Result = 'Proposed' | Verdict;
type Panel = 'previous' | PastDecision;
const tabs = ['Overview', 'Design', 'Decisions'] as const;
type Tab = (typeof tabs)[number];
type ReturnPoint = { tab: Tab; source: HTMLElement | null; scrollTop: number };

function SideList({ title, children }: { title: string; children: ReactNode }) {
  const [expanded, show] = useState(false);
  const items = Children.toArray(children);
  return (
    <section className={styles.sideList} aria-label={title}>
      {expanded ? items : items.slice(0, 3)}
      {items.length > 3 && (
        <button className={ui.link} aria-expanded={expanded} onClick={() => show(!expanded)}>
          {expanded ? 'Show less' : 'Show more (' + (items.length - 3) + ')'}
        </button>
      )}
    </section>
  );
}

function Diff({ before, after }: { before: string | null; after: string }) {
  return (
    <div className={ui.diff}>
      {before && <div data-sign="−">− {before}</div>}
      <div data-sign="+">+ {after}</div>
    </div>
  );
}

function DesignChanges() {
  const [examples, show] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <div className={styles.group}>
      <h3>Design changes</h3>
      {sectionIds.map((id) => {
        if (id === 'compatibility') return null;
        const section = sections[id];
        return (
          <details key={id} open>
            <summary>
              <span>{section.title}</span>
              <small>
                v{section.revision} → v{section.revision + 1}
              </small>
            </summary>
            <section className={styles.designDiff} aria-label={section.title + ' diff'}>
              <DesignMarkdown text={designDiff[id]} />
              {id === 'api' && (
                <>
                  <div className={ui.between}>
                    <p>{section.detail}</p>
                    <button
                      className={ui.link}
                      ref={toggle}
                      aria-expanded={examples}
                      onClick={() => show(!examples)}
                    >
                      {examples ? 'Hide YAML and Go' : 'Show YAML and Go'}
                    </button>
                  </div>
                  {examples && (
                    <>
                      <DesignMarkdown text={cacheClusterExamples} />
                      <button
                        className={ui.link}
                        onClick={() => {
                          show(false);
                          toggle.current?.focus({ preventScroll: true });
                          toggle.current?.closest('details')?.scrollIntoView({ block: 'start' });
                        }}
                      >
                        Back to diff ↑
                      </button>
                    </>
                  )}
                </>
              )}
            </section>
          </details>
        );
      })}
    </div>
  );
}

function StepLinkRow({ label, children }: { label: string; children: ReactNode[] }) {
  const row = useRef<HTMLSpanElement>(null);
  const [limit, setLimit] = useState<number>();
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const items = Array.from(element.querySelectorAll<HTMLElement>('[data-link-item]'));
    const heading = element.querySelector<HTMLElement>('[data-label]')!;
    const more = element.querySelector<HTMLElement>('[data-measure]')!;
    function measure() {
      if (!element?.clientWidth) return;
      const gap = parseFloat(getComputedStyle(element).columnGap);
      const available =
        element.getBoundingClientRect().width - heading.getBoundingClientRect().width;
      const reserve = more.getBoundingClientRect().width + gap;
      let total = 0;
      let fit = 0;
      for (const item of items) {
        total += item.getBoundingClientRect().width + gap;
        if (total + reserve <= available) fit++;
      }
      setLimit(total <= available ? items.length : fit);
    }
    const observer = new ResizeObserver(measure);
    for (const target of [element, heading, more, ...items]) observer.observe(target);
    measure();
    return () => observer.disconnect();
  }, [children.length]);
  const hidden = children.length - (limit ?? children.length);
  return (
    <span ref={row} className={styles.stepLinks} role="group" aria-label={label}>
      <span data-label>{label} ·</span>
      {children.map((child, index) => (
        <span
          key={index}
          data-link-item
          hidden={!expanded && limit !== undefined && index >= limit}
        >
          {child}
        </span>
      ))}
      <span data-measure aria-hidden>
        Show more ({children.length})
      </span>
      <button
        hidden={limit !== undefined && hidden === 0}
        type="button"
        className={ui.link}
        data-phase-control
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? 'Show less' : 'Show more (' + hidden + ')'}
      </button>
    </span>
  );
}

function sharedBy(file: (typeof projectFiles)[number]) {
  return 'Shared by ' + (file.sharedBy === 'You' ? 'you' : file.sharedBy);
}

function projectLinkRows(links: PhaseLink[], context: PhaseLinkContext) {
  const labels = {
    file: 'Shared files',
    pr: 'Pull requests',
    issue: 'Issues',
    web: 'External links',
  };
  const visible = links.filter(
    (link) =>
      link.kind !== 'artifact' ||
      context.artifacts?.some((artifact) => artifact.id === link.artifactId),
  );
  const rows = Map.groupBy(visible, (link) => {
    if (link.kind !== 'artifact') return labels[link.kind];
    return designArtifacts.some((artifact) => artifact.id === link.artifactId)
      ? 'Design'
      : 'Decisions';
  });
  return Array.from(rows, ([label, items]) => (
    <StepLinkRow label={label} key={label}>
      {items.map((link, index) => {
        const file = link.kind === 'file' && projectFiles.find((item) => item.path === link.path);
        if (file)
          return (
            <span className={styles.sharedFile} key={file.path}>
              <LinkLabel link={link} context={context} fullTitle />
              <span>{sharedBy(file)}</span>
            </span>
          );
        return link.kind === 'web' ? (
          <a
            key={link.url}
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className={overview.phaseLink}
            data-phase-control
          >
            <Icon name="external" size={12} />
            {link.url === statefulSetDocs ? 'Kubernetes StatefulSets' : new URL(link.url).hostname}
          </a>
        ) : (
          <LinkLabel key={index} link={link} context={context} fullTitle />
        );
      })}
    </StepLinkRow>
  ));
}

function PlanPhase({ phase, links }: { phase: Phase; links: PhaseLinkContext }) {
  const changed = phase === proposedPlan.phase;
  const items = phase.items ?? [];
  const position = proposedPlan.phases.indexOf(phase) + 1;
  return (
    <details open>
      <summary>
        <span>
          <small>
            Phase {position} of {proposedPlan.phases.length} ·{' '}
          </small>
          {phase.title}
        </span>
        <small>
          {changed && <>{originalPlan.phase.items.length} steps → </>}
          {items.length} {items.length === 1 ? 'step' : 'steps'}
        </small>
      </summary>
      <ol
        className={styles.phaseDiff}
        aria-label={phase.title + (changed ? ' phase diff' : ' steps')}
      >
        {items.map((item, index) => {
          const edit = changed ? planEdits.find((entry) => entry.id === item.stepId) : undefined;
          const number = stepNumber(index);
          return (
            <Fragment key={item.stepId ?? index}>
              {edit?.before && (
                <li data-sign="−">
                  <span>{number}</span>
                  <span>−</span>
                  <del>{edit.before}</del>
                </li>
              )}
              <li data-sign={edit ? '+' : undefined}>
                <span>{number}</span>
                <span>{edit ? '+' : <i data-state={item.state} aria-hidden />}</span>
                <div>
                  {edit ? <ins>{item.title}</ins> : item.title}
                  {!edit && item.note && <small> · {item.note}</small>}
                  <LinkLabels step={item} context={links} />
                  {edit && <small className={styles.reason}>Reason · {edit.linkReason}</small>}
                </div>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </details>
  );
}

function SurroundingPhases({
  phases,
  direction,
  links,
}: {
  phases: Phase[];
  direction: 'earlier' | 'later';
  links: PhaseLinkContext;
}) {
  const [count, setCount] = useState(0);
  const control = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (count > 0) control.current?.scrollIntoView({ block: 'nearest' });
  }, [count]);
  if (!phases.length) return null;
  const earlier = direction === 'earlier';
  const remaining = phases.length - count;
  const shown = earlier ? phases.slice(remaining) : phases.slice(0, count);
  const hideLabel = 'Hide ' + direction + (count === 1 ? ' phase' : ' phases');
  const controls = (
    <div className={styles.contextControls}>
      <button
        ref={control}
        className={ui.link}
        aria-expanded={count > 0}
        onClick={() => setCount(remaining ? count + 1 : 0)}
      >
        {remaining ? (
          <>
            <span aria-hidden>{earlier ? '↑' : '↓'}</span> Show more · {remaining} {direction}{' '}
            {remaining === 1 ? 'phase' : 'phases'}
          </>
        ) : (
          hideLabel
        )}
      </button>
      {count > 0 && remaining > 0 && (
        <button
          className={ui.link}
          onClick={() => {
            setCount(0);
            control.current?.focus();
          }}
        >
          {hideLabel}
        </button>
      )}
    </div>
  );
  return (
    <section aria-label={earlier ? 'Earlier phases' : 'Later phases'}>
      {earlier && controls}
      {shown.map((phase) => (
        <PlanPhase key={phase.title} phase={phase} links={links} />
      ))}
      {!earlier && controls}
    </section>
  );
}

function PlanChanges({ links, startAtPhase }: { links: PhaseLinkContext; startAtPhase: boolean }) {
  const heading = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (startAtPhase) heading.current?.scrollIntoView({ block: 'start' });
  }, [startAtPhase]);
  const { phases, phase } = proposedPlan;
  const index = phases.indexOf(phase);
  return (
    <div className={styles.group}>
      <div ref={heading}>
        <h3>Plan changes</h3>
      </div>
      <SurroundingPhases phases={phases.slice(0, index)} direction="earlier" links={links} />
      <PlanPhase phase={phase} links={links} />
      <SurroundingPhases phases={phases.slice(index + 1)} direction="later" links={links} />
    </div>
  );
}

function Review({
  links,
  previewPlan,
  thread,
  jump,
  result,
  open,
  decide,
}: {
  links: PhaseLinkContext;
  previewPlan: boolean;
  thread: DiscussionState;
  jump: (target: 'review' | 'discussion') => void;
  result: Result;
  open: (panel: Panel) => void;
  decide: (verdict: Verdict) => void;
}) {
  const pending = result === 'Proposed';
  const count = thread.count;
  const hasDiscussion = pending || thread.messages.length > 0;
  return (
    <>
      <div className={ui.line}>
        <small>Decision {decision.id}</small>
        <Badge tone={pending ? 'attention' : result === 'Accepted' ? 'done' : 'danger'}>
          {result}
        </Badge>
        <small>Proposed by {decision.by}</small>
        <button className={ui.link} onClick={() => open('previous')}>
          {pending ? 'Would amend' : result === 'Accepted' ? 'Amends' : 'Did not amend'} decision{' '}
          {decision.amends}
        </button>
        {hasDiscussion && (
          <button className={ui.link + ' ' + styles.jump} onClick={() => jump('discussion')}>
            {count === 0
              ? pending
                ? 'Add a comment'
                : 'View outcome'
              : count + (count === 1 ? ' comment' : ' comments')}{' '}
            ↓
          </button>
        )}
      </div>
      <h2 tabIndex={-1} data-decision-title>
        {decision.title}
      </h2>
      <p>{decision.reason}</p>
      <DesignChanges />
      <PlanChanges links={links} startAtPhase={previewPlan} />
      {hasDiscussion && (
        <div className={styles.discussion}>
          <div className={ui.between}>
            <h3 tabIndex={-1} data-discussion>
              Discussion · {count} {count === 1 ? 'comment' : 'comments'}
            </h3>
            <button className={ui.link} onClick={() => jump('review')}>
              Back to changes ↑
            </button>
          </div>
          <DecisionDiscussion
            thread={thread}
            readOnly={!pending}
            onDecide={decide}
            outcome={
              result === 'Accepted'
                ? 'Plan and design updated. ' + affected.length + ' agents notified.'
                : 'No changes applied.'
            }
          />
        </div>
      )}
    </>
  );
}

function NotificationPreview({ step, result }: { step: Step; result: Result }) {
  const [read, show] = useState(false);
  const section = sections[step.section];
  const edit = planEdits.find((e) => e.section === step.section);
  if (result === 'Rejected' || !section.after) return null;
  return (
    <details className={styles.notification}>
      <summary>
        {result === 'Accepted' ? 'Agent notification' : 'Preview agent notification'}
      </summary>
      <p className={styles.notice}>
        Decision {decision.id} affects step {proposedPlan.stepNumbers.get(step.id)}. Call{' '}
        <code>read_project(&#123;change_id: "{decision.changeId}"&#125;)</code> before continuing.
      </p>
      <Button onClick={() => show(!read)} aria-expanded={read}>
        {read ? 'Hide response' : 'Preview focused MCP response'}
      </Button>
      {read && (
        <>
          <h3>
            Decision {decision.id} · {decision.title} · Amends decision {decision.amends}
          </h3>
          <p>{decision.reason}</p>
          <h3>
            {section.title} · v{section.revision} → v{section.revision + 1}
          </h3>
          <Diff before={section.before} after={section.after} />
          {edit && (
            <>
              <h3>Related step {proposedPlan.stepNumbers.get(edit.id)}</h3>
              <Diff {...edit} />
            </>
          )}
        </>
      )}
    </details>
  );
}

type ProjectFile = (typeof projectFiles)[number];

function artifactNote(file: ProjectFile) {
  return sharedBy(file) + ' · ' + file.note;
}

function contextTabs({
  tab,
  result,
  messages,
  open,
  go,
  jump,
  openSession,
  showFile,
  showGit,
  gitItems,
  draftReasons,
  requestVisible,
  dismissRequest,
}: {
  tab: Tab;
  result: Result;
  messages: DiscussionState['messages'];
  open: (target: Panel) => void;
  go: (tab: Tab) => void;
  jump: (target: 'review' | number) => void;
  openSession: (id: string) => void;
  showFile: (file: ProjectFile) => void;
  showGit: (item: HostItem) => void;
  gitItems: HostItem[];
  draftReasons: ReadonlyMap<string, ReactNode>;
  requestVisible: boolean;
  dismissRequest: () => void;
}): ProjectTab[] {
  const artifacts: ProjectTab = {
    label: 'Artifacts',
    count: projectFiles.length,
    content: (
      <>
        {requestVisible && (
          <div className={overview.asked} role="status">
            <div>
              <span className={overview.askedFrom}>Sam requested your review</span>
              Check the Rolling example before accepting decision {decision.id}. An explicit policy
              should still take precedence.
            </div>
            <IconButton label="Dismiss" onClick={dismissRequest}>
              <Icon name="close" size={14} />
            </IconButton>
          </div>
        )}
        <ul className={overview.artifacts}>
          {projectFiles.map((file) => (
            <li
              key={file.title}
              className={overview.artifact}
              data-asked={(requestVisible && file === projectFiles[1]) || undefined}
            >
              <span className={overview.kind}>File</span>
              <div className={overview.artifactMain}>
                <button className={ui.link + ' ' + styles.fileLink} onClick={() => showFile(file)}>
                  {file.title}
                </button>
                <small className={styles.fileNote}>{artifactNote(file)}</small>
              </div>
            </li>
          ))}
        </ul>
      </>
    ),
  };
  if (tab === 'Overview') {
    const events = [
      ...messages
        .map((message, index) => ({
          at: message.time,
          from: message.from,
          kind: message.verdict ? 'Decisions' : 'Discussions',
          source: message.verdict
            ? 'Decision ' + decision.id + ' · Review'
            : 'Discussion · ' + decision.id + ' · ' + decision.title,
          text: message.verdict
            ? message.verdict +
              ' “' +
              decision.title +
              '”' +
              (message.text ? ' · ' + message.text : '')
            : message.text,
          visit: () => jump(index),
        }))
        .reverse(),
      ...(result !== 'Proposed' && !messages.some((m) => m.verdict)
        ? [
            {
              at: '10:42',
              from: 'You',
              kind: 'Decisions',
              source: 'Decision ' + decision.id,
              text: result + ' “' + decision.title + '”',
              visit: () => jump('review'),
            },
          ]
        : []),
      ...steps.flatMap((step) =>
        step.update
          ? [
              {
                at: step.update.time,
                from: step.owner,
                kind: 'Sessions',
                source: 'Session · ' + step.sessionTitle,
                text: step.update.text,
                visit: () => openSession('session-' + step.id),
              },
            ]
          : [],
      ),
      {
        at: '10:20',
        from: decision.by,
        kind: 'Decisions',
        source: 'Decision ' + decision.id,
        text: 'Proposed “' + decision.title + '”',
        visit: () => jump('review'),
      },
      {
        at: '10:14',
        from: 'You',
        kind: 'Decisions',
        source: 'Decision ' + upgradeDecision.id,
        text: 'Accepted “' + upgradeDecision.title + '”',
        visit: () => open(upgradeDecision),
      },
      {
        at: '09:50',
        from: projectFiles[1].sharedBy,
        kind: 'Artifacts',
        source: 'Artifact · ' + projectFiles[1].title,
        text: 'Added a manifest with an explicit Rolling policy.',
        visit: () => showFile(projectFiles[1]),
      },
      {
        at: '09:12',
        from: projectFiles[0].sharedBy,
        kind: 'Artifacts',
        source: 'Artifact · ' + projectFiles[0].title,
        text: 'Published the first version of the operator design.',
        visit: () => showFile(projectFiles[0]),
      },
    ].sort((a, b) => b.at.localeCompare(a.at));
    return [
      {
        label: 'Repositories',
        filters: ['Pull requests', 'Issues'],
        content: (filter) => (
          <RepositoryRows
            repositories={repositories}
            sessions={sessions}
            onSelect={openSession}
            git={{ items: gitItems, open: showGit, draftReasons }}
            filter={filter}
          />
        ),
      },
      artifacts,
      {
        label: 'Activity',
        filters: ['Discussions', 'Sessions', 'Decisions', 'Artifacts'].filter((kind) =>
          events.some((event) => event.kind === kind),
        ),
        content: (filter) => (
          <ol className={overview.activity}>
            {events
              .filter((event) => filter === 'All' || event.kind === filter)
              .map((event, index) => (
                <li key={index}>
                  <button className={overview.jump + ' ' + styles.event} onClick={event.visit}>
                    <span className={styles.source}>
                      {event.source} <span aria-hidden>↗</span>
                    </span>
                    <span className={overview.time + ' ' + styles.eventTime}>{event.at}</span>
                    <span className={styles.excerpt}>
                      <strong>{event.from}</strong> · {event.text}
                    </span>
                  </button>
                </li>
              ))}
          </ol>
        ),
      },
    ];
  }
  const related: ProjectTab = {
    label: 'Related decisions',
    count: tab === 'Design' ? 3 : 2,
    content: (
      <SideList title="Related decisions">
        {tab === 'Design' && (
          <button className={ui.row} onClick={() => jump('review')}>
            <small>
              {decision.id} · {result}
            </small>
            {decision.title}
          </button>
        )}
        <button className={ui.row} onClick={() => open('previous')}>
          <small>
            {originalDecision.id} · {result === 'Accepted' ? 'Amended by 017' : 'Original policy'}
          </small>
          {originalDecision.title}
        </button>
        <button className={ui.row} onClick={() => open(upgradeDecision)}>
          <small>{upgradeDecision.id} · Upgrade compatibility</small>
          {upgradeDecision.title}
        </button>
      </SideList>
    ),
  };
  if (tab === 'Design') return [related, artifacts];
  return [
    {
      label: 'Affected sessions',
      count: affected.length,
      content: (
        <>
          <SideList title="Affected sessions">
            {affected.map((step) => (
              <div key={step.id}>
                <button className={ui.row} onClick={() => openSession('session-' + step.id)}>
                  <span>{step.sessionTitle} ↗</span>
                  <small>
                    {step.owner} · Step {proposedPlan.stepNumbers.get(step.id)} ·{' '}
                    {result === 'Accepted'
                      ? 'Notified'
                      : result === 'Rejected'
                        ? 'No alert'
                        : 'Will notify'}
                  </small>
                </button>
                <NotificationPreview step={step} result={result} />
              </div>
            ))}
          </SideList>
          {result === 'Accepted' && (
            <div className={ui.actions}>
              <Button onClick={() => go('Overview')}>Open plan</Button>
              <Button onClick={() => go('Design')}>Open design</Button>
            </div>
          )}
        </>
      ),
    },
    related,
  ];
}

function Impact({
  initial = 'Proposed',
  start = 'Decisions',
  conversation = 'empty',
  inbox = false,
  previewPlan = false,
  simulateStep = false,
  initialPanel,
}: {
  initial?: Result;
  start?: Tab;
  conversation?: 'empty' | 'new' | 'follow-up' | 'review';
  inbox?: boolean;
  previewPlan?: boolean;
  simulateStep?: boolean;
  initialPanel?: 'Activity' | 'Artifacts';
}) {
  const discussions = useDiscussions();
  const [seeded, seed] = useState(conversation === 'follow-up' || conversation === 'review');
  const thread = discussions.forDecision(decision.id, seeded ? exampleConversation : []);
  const page = useRef<HTMLElement>(null);
  const [run, restart] = useState(0);
  const [stage, setStage] = useState<UpgradeStage>('testing');
  const [held, hold] = useState(false);
  const { upstream, guide, items: gitItems, completed } = reviewExample(stage);
  const [revealStep, setRevealStep] = useState<{ id: string }>();
  const [tab, setTab] = useState<Tab>(start);
  const [trail, setTrail] = useState<ReturnPoint[]>([]);
  const previous = trail.at(-1);
  const [result, setResult] = useState(initial);
  const [panel, open] = useState<Panel | null>(null);
  const [requestVisible, setRequestVisible] = useState(initialPanel === 'Artifacts');
  const { reading, readFile, closeFile } = useFilePage();
  const git = useDetailPage<HostItem>();
  function showFile(file?: ProjectFile) {
    if (file) readFile({ ...file, note: artifactNote(file) });
  }
  const [design, preview] = useState<SectionId>();
  const artifacts = [...designArtifacts, ...decisionHistory.map(({ label }) => label)];
  function openPastDecision(id: number) {
    const entry = decisionHistory.find(({ label }) => label.id === id)?.entry;
    if (entry) open('topic' in entry ? entry : 'previous');
  }
  const links: PhaseLinkContext = {
    artifacts,
    renderLinks: projectLinkRows,
    gitRepositories: new Map(gitItems.map((item) => [item.url, item.repo.split('/').at(-1)!])),
    gitUrls: new Set(gitItems.map((item) => item.url)),
    states: new Map(gitItems.map((item) => [item.url, itemState(item)])),
    onOpenGitItem: (url) => {
      const item = gitItems.find((item) => item.url === url);
      if (item) git.show(item);
    },
    onOpenFile: (path) => showFile(projectFiles.find((file) => file.path === path)),
    onShowArtifact: (id) => {
      const section = sectionIds[id - 1];
      if (section) preview(section);
      else openPastDecision(id);
    },
  };
  const overviewLinks: PhaseLinkContext = {
    ...links,
    artifacts: [...artifacts, decisionArtifact],
    onShowArtifact: (id) => {
      if (id === decisionArtifact.id) return jump('review');
      const section = sectionIds[id - 1];
      if (!section) return openPastDecision(id);
      follow('Design');
      setDestination({ selector: '[data-design-section="' + section + '"]', block: 'center' });
    },
  };
  const startAtPlan = previewPlan && run === 0 && result === initial && tab === 'Decisions';
  useLayoutEffect(() => {
    if (page.current && !startAtPlan) page.current.scrollTop = 0;
  }, [tab, run, startAtPlan]);
  useLayoutEffect(() => {
    if (conversation === 'review')
      page.current
        ?.querySelector('[data-composer]')
        ?.closest('section')
        ?.scrollIntoView({ block: 'end' });
    if (conversation === 'new')
      page.current?.querySelector<HTMLElement>('[data-composer]')?.focus();
  }, [conversation, run]);
  const accepted = result === 'Accepted';
  const publishedPlan = accepted ? proposedPlan : originalPlan;
  const phase = {
    ...publishedPlan.phase,
    items: publishedPlan.phase.items.map((item) => {
      if (item.stepId === docsRequirement.sourceStepId && upstream) {
        return {
          ...item,
          state: completed ? ('done' as const) : item.state,
          links: [...(item.links ?? []), upstream],
        };
      }
      return item;
    }),
  };
  const phases = publishedPlan.phases.map((entry) =>
    entry === publishedPlan.phase ? phase : entry,
  );
  const requirement: MergeRequirement = {
    dependency: docsRequirement,
    pullRequest: guide,
    upstream,
    stage,
    held,
    simulate: simulateStep
      ? {
          toggleHold() {
            hold(!held);
            if (held && stage === 'checked') setStage('checking');
          },
          advance() {
            switch (stage) {
              case 'testing':
                return setStage('open');
              case 'open':
                return setStage('checking');
              case 'checking':
                return setStage('checked');
              case 'checked':
                if (!held) setStage('ready');
                return;
              case 'ready':
                return setStage('testing');
            }
          },
        }
      : undefined,
    phase: phase.title,
    number: publishedPlan.stepNumbers.get(docsRequirement.sourceStepId)!,
    step: phase.items.find((step) => step.stepId === docsRequirement.sourceStepId)!,
    showStep: () => {
      go('Overview');
      setRevealStep({ id: docsRequirement.sourceStepId });
    },
  };
  const draftReasons = new Map<string, ReactNode>(otherDraftReasons);
  draftReasons.set(
    guide.url,
    <>
      {held && 'Sam asked to keep this draft for edits. '}
      {!completed ? (
        <>
          Waiting for the upgrade tests to merge. {docsRequirement.output}{' '}
          <button className={ui.link} onClick={requirement.showStep}>
            {requirement.step.title} ↗
          </button>
        </>
      ) : (
        !held &&
        (stage === 'checking'
          ? 'Checking the guide against the merged upgrade tests.'
          : 'The checks passed. The agent has yet to request review.')
      )}
    </>,
  );
  const sessionPage = useDetailPage<Step>();
  const currentSession = sessionPage.detail;
  const openSession = (id: string) => {
    const step = steps.find((step) => 'session-' + step.id === id);
    if (step) sessionPage.show(step);
  };
  const close = () => open(null);
  const [destination, setDestination] = useState<
    { selector: string; block: ScrollLogicalPosition } | ReturnPoint
  >();
  function go(next: Tab) {
    sessionPage.close();
    closeFile();
    git.close();
    setRevealStep(undefined);
    setDestination(undefined);
    setTrail([]);
    setTab(next);
  }
  function follow(next: Tab) {
    if (next === tab) return;
    const source = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTrail([...trail, { tab, source, scrollTop: source?.closest('main')?.scrollTop ?? 0 }]);
    setTab(next);
  }
  function back() {
    if (!previous) return;
    setTrail(trail.slice(0, -1));
    setTab(previous.tab);
    setDestination(previous);
  }
  useEffect(() => {
    if (!previous || reading || git.detail || currentSession) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key !== 'Backspace' ||
        !event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.defaultPrevented ||
        event.isComposing ||
        dialogOpen() ||
        (event.target instanceof HTMLElement &&
          event.target.closest('input, textarea, [contenteditable], [role="textbox"]'))
      )
        return;
      event.preventDefault();
      if (!event.repeat) back();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });
  useLayoutEffect(() => {
    if (!destination) return;
    if ('source' in destination) {
      if (page.current) page.current.scrollTop = destination.scrollTop;
      destination.source?.focus({ preventScroll: true });
      return;
    }
    const item = page.current?.querySelector<HTMLElement>(destination.selector);
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: destination.block });
  }, [destination]);
  function jump(target: 'review' | 'discussion' | number) {
    follow('Decisions');
    if (typeof target === 'number') {
      setDestination({ selector: '[data-comment="' + target + '"]', block: 'center' });
      return;
    }
    const selector =
      target === 'review'
        ? '[data-decision-title]'
        : thread.messages.length
          ? '[data-discussion]'
          : '[data-composer]';
    setDestination({ selector, block: 'start' });
  }
  return (
    <div className={ui.workspace}>
      <div className={ui.sidebar}>
        <Sidebar
          width={244}
          grouped={groupSessions(
            sessions.map((s) =>
              s.id !== guide.ownerSessionId
                ? s
                : {
                    ...s,
                    state: !completed ? 'waiting' : stage === 'checking' ? 'working' : 'idle',
                  },
            ),
            [project],
          )}
          selectedId={currentSession ? 'session-' + currentSession.id : null}
          selectedProjectId={currentSession ? null : project.id}
          onSelect={openSession}
          onOpenProject={() => go('Overview')}
          onOpenLauncher={() => {}}
          onOpenRestart={() => {}}
          onOpenSettings={() => {}}
        />
      </div>
      {currentSession && (
        <ProjectSessionPage
          key={currentSession.id}
          step={currentSession}
          stage={stage}
          held={held}
          decision={result}
          back={git.detail ? 'Git' : reading ? 'file' : tab}
          onClose={sessionPage.close}
          gitItems={gitItems}
          draftReasons={draftReasons}
        />
      )}
      <div className={styles.detailSource} hidden={!!currentSession}>
        {reading && <ProjectFilePage project={project.name} file={reading} onClose={closeFile} />}
        {git.detail && (
          <ProjectGitPage
            name={project.name}
            items={gitItems}
            draftReasons={draftReasons}
            initial={git.detail}
            requirement={requirement}
            sessions={sessions}
            onClose={git.close}
            onSession={openSession}
          />
        )}
        <main ref={page} className={ui.page + ' ' + styles.page} hidden={!!reading || !!git.detail}>
          <div className={view.tools + ' ' + styles.toolbar}>
            <div className={ui.line}>
              {previous ? (
                <Button
                  className={styles.back}
                  size="sm"
                  variant="ghost"
                  shortcut="Shift+Backspace"
                  aria-keyshortcuts="Shift+Backspace"
                  onClick={back}
                >
                  ← Back to {previous.tab}
                </Button>
              ) : (
                <>
                  <Badge tone="accent">Storybook</Badge>
                  <small>Decision impact · Simulated project</small>
                </>
              )}
            </div>
            <div className={ui.line}>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  restart(run + 1);
                  setStage('testing');
                  hold(false);
                  discussions.reset();
                  seed(conversation === 'review');
                  setResult('Proposed');
                  go('Decisions');
                }}
              >
                Start over
              </Button>
              <ProjectNotifications
                key={run}
                thread={thread}
                initiallyOpen={inbox && run === 0}
                visit={(target) => {
                  if (typeof target === 'object' || target === 'previous') {
                    open(target);
                    return;
                  }
                  jump(target);
                }}
              />
            </div>
          </div>
          <header className={ui.between}>
            <h1>{project.name}</h1>
          </header>
          <nav className={ui.tabs}>
            {tabs.map((name) => (
              <button
                key={name}
                onClick={() => go(name)}
                aria-current={name === tab ? 'page' : undefined}
              >
                {name}
                {name === 'Decisions' && result === 'Proposed' && <b>1</b>}
              </button>
            ))}
            <button onClick={() => git.show(gitItems[0]!)}>Git</button>
          </nav>
          {[...trail.map((entry) => entry.tab), tab].map((screen) => (
            <ProjectColumns
              key={screen + run}
              hidden={screen !== tab}
              initialTab={screen === 'Overview' && run === 0 ? initialPanel : undefined}
              tabs={contextTabs({
                tab: screen,
                result,
                messages: thread.messages,
                open,
                go,
                jump,
                openSession,
                showFile,
                showGit: git.show,
                gitItems,
                draftReasons,
                requestVisible: requestVisible && result === 'Proposed',
                dismissRequest: () => setRequestVisible(false),
              })}
            >
              <div className={styles.main}>
                {screen === 'Decisions' ? (
                  <Review
                    links={links}
                    previewPlan={startAtPlan}
                    thread={thread}
                    jump={jump}
                    result={result}
                    open={open}
                    decide={setResult}
                  />
                ) : screen === 'Design' ? (
                  <>
                    <small>Published design</small>
                    <h2>Update policy</h2>
                    {sectionIds.map((id) => {
                      const s = sections[id];
                      const changed = accepted && s.after !== null;
                      const current = changed ? s.after : s.before;
                      return (
                        <section
                          className={view.section}
                          key={id}
                          tabIndex={-1}
                          data-design-section={id}
                        >
                          <div className={ui.between}>
                            <strong>{s.title}</strong>
                            <small>v{s.revision + Number(changed)}</small>
                          </div>
                          {id === 'api' ? (
                            <DesignMarkdown
                              text={'~~~yaml\nspec:\n  ' + current.replace('spec.', '') + '\n~~~'}
                            />
                          ) : (
                            <p>{current}</p>
                          )}
                          <p>{s.detail}</p>
                          {s.after && (
                            <button
                              className={ui.link}
                              onClick={() => (changed ? jump('review') : open('previous'))}
                            >
                              Decision {changed ? decision.id : decision.amends} · Read rationale
                            </button>
                          )}
                        </section>
                      );
                    })}
                  </>
                ) : (
                  <>
                    <small>Project overview</small>
                    <h2>Plan</h2>
                    <p>{project.summary}</p>
                    <div className={styles.plan}>
                      <Phases phases={phases} links={overviewLinks} revealStep={revealStep} />
                    </div>
                  </>
                )}
              </div>
            </ProjectColumns>
          ))}
          {design && (
            <Dialog label={sections[design].title} width={680} onClose={() => preview(undefined)}>
              <div className={view.panel + ' ' + styles.main}>
                <small>
                  Design ·{' '}
                  {tab === 'Decisions' && design !== 'compatibility'
                    ? result + ' change'
                    : 'Published'}
                </small>
                <h2>{sections[design].title}</h2>
                {tab === 'Decisions' && design !== 'compatibility' ? (
                  <div className={styles.designDiff}>
                    <DesignMarkdown text={designDiff[design]} />
                  </div>
                ) : (
                  <p>
                    {accepted
                      ? (sections[design].after ?? sections[design].before)
                      : sections[design].before}
                  </p>
                )}
                <p>{sections[design].detail}</p>
              </div>
            </Dialog>
          )}
          {panel && (
            <Dialog
              label={panel === 'previous' ? 'Decision 003' : panel.title}
              width={640}
              onClose={close}
            >
              <div className={view.panel}>
                {panel === 'previous' ? (
                  <>
                    <Badge tone="done">Accepted</Badge>
                    <h2>
                      {originalDecision.id} · {originalDecision.title}
                    </h2>
                    <p>{originalDecision.reason}</p>
                    <h3>
                      {accepted
                        ? 'Amended by decision 017'
                        : result === 'Rejected'
                          ? 'Rejected amendment 017'
                          : 'Proposed amendment 017'}
                    </h3>
                    <p>
                      {accepted
                        ? 'Manual is now the default for new clusters and the fallback for older clusters with no stored policy.'
                        : result === 'Rejected'
                          ? 'Rolling remains the default and the fallback when the policy is missing.'
                          : 'Manual would become the default for new clusters and the fallback for older clusters with no stored policy.'}
                    </p>
                    <h3>What stays the same</h3>
                    <p>
                      Both modes remain available. The controller respects any policy already set on
                      a cluster.
                    </p>
                    <Button
                      onClick={() => {
                        close();
                        go('Decisions');
                      }}
                    >
                      View decision 017
                    </Button>
                  </>
                ) : (
                  <>
                    <small>Decision {panel.id} · Accepted</small>
                    <h2>{panel.title}</h2>
                    <p>{panel.reason}</p>
                    <h3>Discussion · {panel.topic}</h3>
                    <div className={ui.message}>
                      <strong>{panel.from}</strong>
                      <p>{panel.message}</p>
                    </div>
                  </>
                )}
              </div>
            </Dialog>
          )}
        </main>
      </div>
    </div>
  );
}

const meta = {
  title: 'Projects/Decision impact',
  component: Impact,
  parameters: {
    bridge: {
      handlers: {
        'config.get': () => defaultConfig(),
        'install.status': () => [],
        'projects.list': () => [project],
        'restart.status': () => ({
          safe: true,
          midTurn: [],
          background: [],
          live: [],
          needsReopen: [],
        }),
      },
    },
  },
} satisfies Meta<typeof Impact>;
export default meta;
type Story = StoryObj<typeof meta>;
export const ProjectPanels: Story = { args: { start: 'Overview', conversation: 'follow-up' } };
export const MergePrerequisites: Story = { args: { ...ProjectPanels.args, simulateStep: true } };
export const DraftDetails: Story = {
  args: ProjectPanels.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'PR #12' }));
    await userEvent.click(await canvas.findByRole('button', { name: /Draft.*Show reason/ }));
  },
};
export const ProjectGit: Story = {
  args: ProjectPanels.args,
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Git' }));
  },
};
export const ProjectActivity: Story = { args: { ...ProjectPanels.args, initialPanel: 'Activity' } };
export const ArtifactReview: Story = { args: { ...ProjectPanels.args, initialPanel: 'Artifacts' } };
export const ReadSharedFile: Story = {
  args: ArtifactReview.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Initial operator design' }));
  },
};
export const ReviewChanges: Story = { args: { initial: 'Proposed' } };
export const DiscussBeforeApproval: Story = { args: { conversation: 'follow-up' } };
export const ReviewInThread: Story = { args: { conversation: 'review' } };
export const Notifications: Story = { args: { conversation: 'follow-up', inbox: true } };
export const StartDiscussion: Story = { args: { conversation: 'new' } };
export const PlanContext: Story = { args: { previewPlan: true, conversation: 'follow-up' } };
export const UpdatedDesign: Story = { args: { initial: 'Accepted', start: 'Design' } };
export const SharedSession: Story = {
  args: { initial: 'Accepted', start: 'Overview' },
  play: async ({ canvasElement }) => {
    const panel = await within(canvasElement).findByRole('complementary', {
      name: 'Project context',
    });
    await userEvent.click(
      await within(panel).findByRole('button', { name: /Write the API guide/ }),
    );
  },
};
export const UpdatedPlan: Story = { args: { initial: 'Accepted', start: 'Overview' } };
