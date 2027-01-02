import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  sessionPathKey,
  type ArtifactRequest,
  phaseLinks,
  type Artifact,
  type HostItem,
  type Phase,
  type PhaseItem,
  type PhaseLink,
} from '@sessionhub/protocol';
import { markArtifactOpened } from './opened.ts';
import { bridge } from '../../api/bridge.ts';
import { Icon, type IconName } from '../../components/Icon.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import { itemState, stateLabels } from '../git/git.ts';
import git from '../git/Git.module.css';
import { StepLinkRow } from './StepLinkRow.tsx';
import { SharedFileContext } from './FilePage.tsx';
import { clickPoint, FileMenuContext, type Point } from '../files/FileMenu.tsx';
import { hasLinkKey, LINK_KEY } from '../../platform.ts';
import styles from './Overview.module.css';
import { basename } from '../../components/format.ts';

/**
 * The phases that the owner opened or closed, and the keys of the phases of the last report
 * from `usePhaseKeys`, for lists that show that report and come and go.
 */
export const PhaseChoices = createContext<
  | [
      chosen: Map<string, boolean>,
      setChosen: (choices: Map<string, boolean>) => void,
      keys: string[],
    ]
  | null
>(null);

const phaseLabel: Record<Phase['state'], string> = {
  done: 'Done',
  doing: 'Doing',
  waiting: 'Waits for you',
  next: 'Next',
};

/**
 * The phases of a status report. A phase with steps is open while it runs or waits for
 * the owner, until the owner opens or closes it. That choice stays with the title of the
 * phase across reports, also when phases are added or removed above it.
 *
 * With `stepTag`, a phase or a step that works on a project step shows the tag of that step
 * behind its title. With `litStep`, the id of a project step, all work for other project steps
 * and for none is dimmed.
 *
 * From the keyboard, the toggles and the links are one Tab stop: Down, Up, Home and End move
 * between them. Right on a closed toggle opens its phase, and Left on an open one closes it.
 */
export function Phases({
  compact = false,
  scope = 'session',
  phases,
  links = {},
  stepTag,
  litStep = null,
  revealStep,
}: {
  phases: Phase[];
  stepTag?: ((stepId: string) => ReactNode) | undefined;
  litStep?: string | null;
  revealStep?: { id: string } | undefined;
  compact?: boolean;
  scope?: string;
  links?: PhaseLinkContext;
}) {
  const local = useState<Map<string, boolean>>(new Map());
  const own = usePhaseKeys(phases);
  const [chosen, setChosen, shared = own] = useContext(PhaseChoices) ?? local;
  const keys = shared.map((key) => JSON.stringify([scope, key]));
  const list = useRef<HTMLOListElement>(null);
  useArrowList(list, { items: '[data-phase-control]' });
  const revealed = useRef<typeof revealStep>(undefined);
  useEffect(() => {
    if (!revealStep || revealStep === revealed.current) return;
    const index = phases.findIndex((phase) =>
      phase.items?.some((item) => item.stepId === revealStep.id),
    );
    const key = keys[index];
    if (!key) return;
    const target = Array.from(
      list.current?.querySelectorAll<HTMLElement>('[data-step-id]') ?? [],
    ).find((row) => row.dataset.stepId === revealStep.id);
    if (!target) {
      if (!chosen.get(key)) setChosen(new Map(chosen).set(key, true));
      return;
    }
    revealed.current = revealStep;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'center' });
  });
  return (
    <ol ref={list} className={styles.phases} data-compact={compact || undefined}>
      {phases.map((phase, index) => {
        const key = keys[index]!;
        const open = chosen.get(key) ?? (phase.state === 'doing' || phase.state === 'waiting');
        return (
          <PhaseRow
            key={key}
            compact={compact}
            phaseKey={key}
            phase={phase}
            links={{
              ...links,
              preservePhaseExpansion: () => setChosen(new Map(chosen).set(key, open)),
            }}
            stepTag={stepTag}
            litStep={litStep}
            open={open}
            onToggle={() => setChosen(new Map(chosen).set(key, !open))}
          />
        );
      })}
    </ol>
  );
}

interface KeyedPhase {
  key: string;
  title: string;
  /** The project steps that the phase works on. */
  steps: string[];
  /** Set when the last report does not have the phase. */
  gone?: true;
}

/**
 * A key for each phase that stays with it across reports, also when it gets another project
 * step, and that no other phase ever gets. It has to see each report, also one with no phases.
 */
export function usePhaseKeys(phases: Phase[]): string[] {
  const [known, setKnown] = useState<KeyedPhase[]>([]);
  const next = keyPhases(phases, known);
  if (JSON.stringify(next) !== JSON.stringify(known)) setKnown(next);
  return next.slice(0, phases.length).map(({ key }) => key);
}

/** The phases in their order, and then the ones that are gone. */
function keyPhases(phases: Phase[], known: KeyedPhase[]): KeyedPhase[] {
  const left = new Set(known);
  const next = phases.map((phase) => ({
    key: null as string | null,
    title: phase.title,
    steps: stepsOf(phase),
  }));
  type Unkeyed = (typeof next)[number];
  const carryOver = (
    from: 'last report' | 'gone',
    alike: (old: string[], steps: string[]) => boolean,
    { onlyIfClear }: { onlyIfClear: boolean },
  ) => {
    const fits = (old: KeyedPhase, phase: Unkeyed) =>
      phase.key === null && old.title === phase.title && alike(old.steps, phase.steps);
    for (const phase of next) {
      const found = [...left].filter((old) => !!old.gone === (from === 'gone') && fits(old, phase));
      const old = found[0];
      if (!old) continue;
      const clear = found.length === 1 && next.filter((other) => fits(old, other)).length === 1;
      if (onlyIfClear && !clear) continue;
      phase.key = old.key;
      left.delete(old);
    }
  };
  const same = (old: string[], steps: string[]) => String(old) === String(steps);
  const overlap = (old: string[], steps: string[]) => old.some((step) => steps.includes(step));
  carryOver('last report', same, { onlyIfClear: false });
  // Before the phases that are gone: a phase that is on screen must not lose the focus.
  carryOver('last report', overlap, { onlyIfClear: true });
  carryOver('gone', same, { onlyIfClear: false });
  carryOver('last report', () => true, { onlyIfClear: true });
  const used = new Set(known.map(({ key }) => key));
  const freshKey = (name: string) => {
    let count = 0;
    while (used.has(`${count}:${name}`)) count++;
    used.add(`${count}:${name}`);
    return `${count}:${name}`;
  };
  return [
    ...next.map(({ key, title, steps }) => ({
      key: key ?? freshKey(JSON.stringify([steps, title])),
      title,
      steps,
    })),
    ...[...left].map((old) => ({ ...old, gone: true as const })),
  ];
}

function stepsOf(phase: Phase): string[] {
  if (phase.stepId) return [phase.stepId];
  return [...new Set((phase.items ?? []).flatMap(({ stepId }) => stepId ?? []))].sort();
}

function occurrenceKeys(names: string[]) {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return `${count}:${name}`;
  });
}

export function StateMark({ state }: { state: Phase['state'] }) {
  return (
    <svg
      className={styles.stateMark}
      data-state={state}
      aria-hidden={state === 'waiting' || undefined}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      role="img"
      aria-label={phaseLabel[state]}
    >
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      {state === 'done' && (
        <path
          d="M5 8l2 2 4-4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      )}
      {state === 'doing' && <circle cx="8" cy="8" r="3" fill="currentColor" />}
    </svg>
  );
}

export function PhaseRow({
  compact,
  phaseKey,
  children,
  phase,
  links,
  stepTag,
  litStep = null,
  open,
  onToggle,
  aside,
  action,
}: {
  compact: boolean;
  phaseKey: string;
  children?: ReactNode;
  /** A short text before the count of the steps. */
  aside?: ReactNode;
  /** A control at the end of the title row, beside the toggle. */
  action?: ReactNode;
  phase: Phase;
  links: PhaseLinkContext;
  stepTag?: ((stepId: string) => ReactNode) | undefined;
  litStep?: string | null;
  open: boolean;
  onToggle: () => void;
}) {
  const items = phase.items ?? [];
  const itemKeys = occurrenceKeys(items.map((item) => item.title));
  const listId = useId();
  const done = items.filter((item) => item.state === 'done').length;
  const dimmed = (stepId: string | undefined) => litStep !== null && stepId !== litStep;
  const phaseDimmed =
    dimmed(phase.stepId) && items.every((item) => dimmed(item.stepId ?? phase.stepId));
  const tagOf = (stepId: string | undefined) => {
    const tag = stepId === undefined ? undefined : stepTag?.(stepId);
    return tag ? <span className={styles.stepTag}> {tag}</span> : null;
  };
  const title = compact ? (
    <>
      <StateMark state={phase.state} />
      <span>
        {phase.title}
        {tagOf(phase.stepId)}
        {phase.state === 'waiting' && (
          <span className={styles.phaseWaiting}> · {phaseLabel[phase.state]}</span>
        )}
      </span>
    </>
  ) : (
    <>
      {phase.title} <span className={styles.muted}>· {phaseLabel[phase.state]}</span>
    </>
  );
  const toggle = (
    <button
      type="button"
      className={styles.phaseToggle}
      data-phase-control
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      onClick={onToggle}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key !== (open ? 'ArrowLeft' : 'ArrowRight')) return;
        event.preventDefault();
        onToggle();
      }}
    >
      {compact ? (
        <>
          {title}
          {aside && <span className={styles.phaseAside}>{aside}</span>}
          <span className={styles.fraction} role="img" aria-label={itemCount(items)}>
            {done}/{items.length}
          </span>
        </>
      ) : (
        <>
          <span className={styles.phaseTitle}>{title}</span>{' '}
          <span className={styles.muted}>· {itemCount(items)}</span>
        </>
      )}
    </button>
  );
  return (
    <li
      className={styles.phase}
      data-phase-key={phaseKey}
      data-state={phase.state}
      data-dimmed={phaseDimmed || undefined}
    >
      {!compact && <span className={styles.phaseMark} aria-hidden="true" />}
      <div className={styles.phaseBody}>
        {items.length === 0 ? (
          <div className={styles.phaseTitle}>
            {compact ? <div className={styles.phaseSummary}>{title}</div> : title}
          </div>
        ) : (
          <>
            {action === undefined ? (
              toggle
            ) : (
              <div className={styles.phaseHead}>
                {toggle}
                <span className={styles.phaseAction}>{action}</span>
              </div>
            )}
            {compact && phase.state === 'doing' && (
              <div className={styles.track}>
                <div style={{ width: (done / items.length) * 100 + '%' }} />
              </div>
            )}
          </>
        )}
        <LinkLabels step={phase} context={{ ...links, rowKey: phaseKey }} />
        {phase.note && <div className={styles.muted}>{phase.note}</div>}
        {items.length === 0 && children}
        {items.length > 0 && open && (
          <ol
            id={listId}
            data-phase-steps={phaseKey}
            className={styles.phaseItems}
            aria-label={phase.title}
          >
            {children ??
              items.map((item, index) => (
                <PhaseItemRow
                  key={itemKeys[index]}
                  compact={compact}
                  item={item}
                  links={{ ...links, rowKey: JSON.stringify([phaseKey, itemKeys[index]]) }}
                  label={item.stepId === phase.stepId ? null : tagOf(item.stepId)}
                  dimmed={!phaseDimmed && dimmed(item.stepId ?? phase.stepId)}
                />
              ))}
          </ol>
        )}
      </div>
    </li>
  );
}

/** One step of a phase, as a row of a list of steps. `label` follows the title. */
export function PhaseItemRow({
  compact = false,
  item,
  links,
  label,
  dimmed = false,
}: {
  item: PhaseItem;
  links: PhaseLinkContext;
  compact?: boolean;
  label?: ReactNode;
  dimmed?: boolean;
}) {
  return (
    <li
      className={styles.phaseItem}
      data-state={item.state}
      data-step-id={item.stepId}
      data-dimmed={dimmed || undefined}
    >
      {compact ? (
        <StateMark state={item.state} />
      ) : (
        <span className={styles.phaseItemMark} aria-hidden="true" />
      )}
      <div>
        {item.title}
        {(item.state === 'waiting' || (!compact && item.state === 'doing')) && (
          <span className={styles.muted}> · {phaseLabel[item.state]}</span>
        )}
        {label}
        <LinkLabels step={item} context={links} />
        {item.note && <div className={styles.muted}>{item.note}</div>}
      </div>
    </li>
  );
}

/** Such as "7 steps, 5 done". */
export function itemCount(items: PhaseItem[]): string {
  const done = items.filter((item) => item.state === 'done').length;
  const steps = `${items.length} ${items.length === 1 ? 'step' : 'steps'}`;
  return done > 0 ? `${steps}, ${done} done` : steps;
}

/** What the labels of the links need from the session: states, artifacts and where to open them. */
export interface PhaseLinkContext {
  rowKey?: string;
  renderLinks?: (links: PhaseLink[], context: PhaseLinkContext) => ReactNode;
  gitRepositories?: ReadonlyMap<string, string>;
  preservePhaseExpansion?: () => void;
  /** The session whose links these are. Its folders decide which files can open. */
  sessionId?: string;
  cwd?: string;
  asked?: ArtifactRequest | null;
  /** The state of each pull request and issue that the session tracks, by its URL. */
  states?: ReadonlyMap<string, string>;
  artifacts?: Artifact[];
  /** The URLs of the pull requests and issues that the Git tab of the session lists. */
  gitUrls?: ReadonlySet<string>;
  /** Opens a pull request or an issue of `gitUrls` in the Git tab. */
  onOpenGitItem?: (url: string) => void;
  /** Opens a file in the Changes tab. */
  onOpenFile?: (path: string) => void;
  /** Shows an artifact in the side panel. */
  onShowArtifact?: (id: number) => void;
  canShowArtifact?: (id: number) => boolean;
}

/**
 * The link context of a session, from its artifacts and the pull requests and issues of its
 * Git tab. A handler left out leaves its links to open outside the app.
 */
export function phaseLinkContext(
  artifacts: Artifact[],
  gitItems: HostItem[],
  handlers: {
    [
      K in
        | 'asked'
        | 'sessionId'
        | 'cwd'
        | 'onOpenGitItem'
        | 'onOpenFile'
        | 'onShowArtifact'
        | 'canShowArtifact'
    ]?: PhaseLinkContext[K] | undefined;
  },
): PhaseLinkContext {
  return {
    asked: handlers.asked ?? null,
    ...(handlers.sessionId ? { sessionId: handlers.sessionId } : {}),
    ...(handlers.cwd ? { cwd: handlers.cwd } : {}),
    states: itemStates(artifacts, gitItems),
    artifacts,
    gitUrls: new Set(gitItems.map((item) => item.url)),
    ...(handlers.onOpenGitItem ? { onOpenGitItem: handlers.onOpenGitItem } : {}),
    ...(handlers.onOpenFile ? { onOpenFile: handlers.onOpenFile } : {}),
    ...(handlers.onShowArtifact ? { onShowArtifact: handlers.onShowArtifact } : {}),
    ...(handlers.canShowArtifact ? { canShowArtifact: handlers.canShowArtifact } : {}),
  };
}

/**
 * The state of each pull request and issue, by its URL: as the Git tab read it, else as
 * the artifacts of the session have it.
 */
function itemStates(artifacts: Artifact[], items: HostItem[]): ReadonlyMap<string, string> {
  return new Map<string, string>([
    ...artifacts.flatMap((artifact) =>
      artifact.url && artifact.pr ? [[artifact.url, artifact.pr.state] as const] : [],
    ),
    ...items.flatMap((item) => {
      const state = itemState(item);
      return state === 'unknown' ? [] : [[item.url, state] as const];
    }),
  ]);
}

function openArtifact(artifact: Artifact, sessionId = artifact.sessionId): void {
  if (artifact.url) void bridge().openUrl(artifact.url);
  else if (artifact.path) void bridge().openPath(sessionId, artifact.path);
}

/** The name of a web page by its host, such as "example.com". */
function hostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const labels = {
  pr: 'Pull requests',
  issue: 'Issues',
  web: 'External links',
  file: 'Files',
  claude: 'Artifacts',
  other: 'External links',
};

export function LinkLabels({ step, context }: { step: PhaseItem; context: PhaseLinkContext }) {
  const links = phaseLinks(step);
  if (!links.length) return null;
  if (context.renderLinks) return context.renderLinks(links, context);
  return <PhaseLinkRows links={links} context={context} />;
}

export function PhaseLinkRows({
  links,
  context,
}: {
  links: PhaseLink[];
  context: PhaseLinkContext;
}) {
  const choices = useContext(PhaseChoices);
  const rows = new Map<string, PhaseLink[]>();
  for (const link of links) {
    const kind =
      link.kind === 'artifact'
        ? context.artifacts?.find((a) => a.id === link.artifactId)?.kind
        : link.kind;
    if (!kind) continue;
    const label = labels[kind];
    const row = rows.get(label) ?? [];
    row.push(link);
    rows.set(label, row);
  }
  return Array.from(rows, ([label, links]) => {
    const keys = occurrenceKeys(
      links.map((link) => {
        const target =
          link.kind === 'artifact' ? link.artifactId : link.kind === 'file' ? link.path : link.url;
        return link.kind + ':' + target;
      }),
    );
    const key = JSON.stringify(['links', context.rowKey, label]);
    return (
      <StepLinkRow
        label={label}
        key={label}
        expansion={
          choices
            ? [
                choices[0].get(key) ?? false,
                (expanded) => choices[1](new Map(choices[0]).set(key, expanded)),
              ]
            : undefined
        }
      >
        {links.map((link, index) => (
          <LinkLabel key={keys[index]} link={link} context={context} />
        ))}
      </StepLinkRow>
    );
  });
}

function repository(url: string) {
  try {
    return new URL(url).pathname.split('/').slice(1, 3).join('/');
  } catch {
    return hostName(url);
  }
}

export function LinkLabel({ link, context }: { link: PhaseLink; context: PhaseLinkContext }) {
  const reader = useContext(SharedFileContext);
  const menu = useContext(FileMenuContext);
  function openShared(file: Artifact, external = false) {
    markArtifactOpened(context.asked, file.id);
    if (external) return openArtifact(file, context.sessionId);
    context.preservePhaseExpansion?.();
    reader?.open(file);
  }
  let icon: IconName;
  let text: string;
  let href: string | undefined;
  let title: string;
  let state: string | undefined;
  let inApp: (() => void) | undefined;
  let outside: (() => void) | undefined;
  let choose: ((at: Point) => void) | undefined;
  const chooseShared = (file: Artifact) =>
    menu &&
    ((at: Point) =>
      void menu.showPath(file, at, () => {
        markArtifactOpened(context.asked, file.id);
        context.preservePhaseExpansion?.();
      }));
  switch (link.kind) {
    case 'pr':
    case 'issue': {
      const { url } = link;
      icon = link.kind === 'pr' ? 'pullRequest' : 'issue';
      text =
        link.number > 0
          ? `${context.gitRepositories?.get(url) ?? repository(url)}#${link.number}`
          : hostName(url);
      href = url;
      state = context.states?.get(url);
      const onOpen = context.onOpenGitItem;
      inApp = onOpen && context.gitUrls?.has(url) ? () => onOpen(url) : undefined;
      outside = () => void bridge().openUrl(url);
      title = `${link.kind === 'pr' ? 'Pull request' : 'Issue'} ${url}`;
      break;
    }
    case 'artifact': {
      const artifact = context.artifacts?.find((candidate) => candidate.id === link.artifactId);
      if (!artifact) return null;
      icon = 'document';
      text = artifact.title;
      href = artifact.url ?? undefined;
      state = (artifact.url && context.states?.get(artifact.url)) || artifact.pr?.state;
      const onShow = context.onShowArtifact;
      if (onShow && context.canShowArtifact?.(artifact.id) !== false)
        inApp = () => onShow(artifact.id);
      outside = artifact.url || artifact.path ? () => openShared(artifact, true) : undefined;
      title = artifact.path ?? artifact.title;
      if (reader && artifact.path && artifact.kind === 'file') {
        inApp = () => openShared(artifact);
        choose = chooseShared(artifact) ?? undefined;
      }
      break;
    }
    case 'file': {
      const { path } = link;
      icon = 'file';
      text = basename(path);
      const onOpen = context.onOpenFile;
      const { cwd } = context;
      const target = cwd ? sessionPathKey(cwd, path) : path;
      if (onOpen)
        inApp = () => {
          context.preservePhaseExpansion?.();
          if (menu) void menu.readOutside(path, () => onOpen(path));
          else onOpen(path);
        };
      if (menu)
        choose = (at) =>
          void menu.showPath({ path, line: null }, at, context.preservePhaseExpansion);
      title = path;
      const matches =
        context.artifacts?.filter(
          (a) =>
            a.kind === 'file' && a.path && (cwd ? sessionPathKey(cwd, a.path) : a.path) === target,
        ) ?? [];
      const shared = matches.find((a) => context.asked?.artifactIds.includes(a.id)) ?? matches[0];
      if (shared && reader) {
        inApp = () => openShared(shared);
        outside = () => openShared(shared, true);
        choose = chooseShared(shared) ?? undefined;
      }
      break;
    }
    case 'web': {
      const { url } = link;
      icon = 'external';
      text = hostName(url);
      href = url;
      outside = () => void bridge().openUrl(url);
      title = url;
      break;
    }
  }
  if (state && Object.hasOwn(stateLabels, state))
    title += ' · ' + stateLabels[state as keyof typeof stateLabels];
  if (inApp && outside) title += '\nShift and a click open it outside the app.';
  if (choose) title += `\n${LINK_KEY} and a click ask where to open it.`;
  const open = inApp ?? outside;
  return (
    <>
      {' '}
      <a
        className={styles.phaseLink + ' ' + git.stateColor}
        data-phase-control
        href={href ?? '#'}
        title={title}
        data-kind={link.kind}
        data-pr-state={state}
        data-state={state}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (choose && hasLinkKey(event)) choose(clickPoint(event));
          else if (event.shiftKey && outside) outside();
          else open?.();
        }}
      >
        <Icon name={icon} size={12} />
        {text}
      </a>
    </>
  );
}
