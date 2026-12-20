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
  phaseLinks,
  type Artifact,
  type HostItem,
  type Phase,
  type PhaseItem,
  type PhaseLink,
} from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { Icon, type IconName } from '../../components/Icon.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import { itemState, stateLabels } from '../git/git.ts';
import git from '../git/Git.module.css';
import styles from './Overview.module.css';
import { basename } from '../../components/format.ts';

export const PhaseChoices = createContext<
  [Map<string, boolean>, (choices: Map<string, boolean>) => void] | null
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
 * With `stepTitles`, the titles of the project steps by id, a phase or a step that works on
 * a project step names it, and a phase that works on none shows as outside the plan.
 *
 * From the keyboard, the toggles and the links are one Tab stop: Down, Up, Home and End move
 * between them. Right on a closed toggle opens its phase, and Left on an open one closes it.
 */
export function Phases({
  compact = false,
  scope = 'session',
  phases,
  links = {},
  stepTitles,
  revealStep,
}: {
  phases: Phase[];
  revealStep?: { id: string } | undefined;
  compact?: boolean;
  scope?: string;
  links?: PhaseLinkContext;
  stepTitles?: ReadonlyMap<string, string> | undefined;
}) {
  const local = useState<Map<string, boolean>>(new Map());
  const [chosen, setChosen] = useContext(PhaseChoices) ?? local;
  const keys = phaseKeys(phases).map((key) => JSON.stringify([scope, key]));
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
            links={links}
            stepTitles={stepTitles}
            open={open}
            onToggle={() => setChosen(new Map(chosen).set(key, !open))}
          />
        );
      })}
    </ol>
  );
}

/**
 * A key for each phase that stays with it across reports, also when phases are added or
 * removed above it. Two phases with one title stay apart by how many came before.
 */
export function phaseKeys(phases: Phase[]): string[] {
  const seen = new Map<string, number>();
  return phases.map((phase) => {
    const count = seen.get(phase.title) ?? 0;
    seen.set(phase.title, count + 1);
    return `${count}:${phase.title}`;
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
  stepTitles,
  open,
  onToggle,
}: {
  compact: boolean;
  phaseKey: string;
  children?: ReactNode;
  phase: Phase;
  links: PhaseLinkContext;
  stepTitles?: ReadonlyMap<string, string> | undefined;
  open: boolean;
  onToggle: () => void;
}) {
  const items = phase.items ?? [];
  const listId = useId();
  const done = items.filter((item) => item.state === 'done').length;
  const title = compact ? (
    <>
      <StateMark state={phase.state} />
      <span>
        {phase.title}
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
  return (
    <li className={styles.phase} data-phase-key={phaseKey} data-state={phase.state}>
      {!compact && <span className={styles.phaseMark} aria-hidden="true" />}
      <div className={styles.phaseBody}>
        {items.length === 0 ? (
          <div className={styles.phaseTitle}>
            {compact ? <div className={styles.phaseSummary}>{title}</div> : title}
            <LinkLabels step={phase} context={links} />
            <StepLabel stepId={phase.stepId} stepTitles={stepTitles} outside />
          </div>
        ) : (
          <>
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
            {compact && phase.state === 'doing' && (
              <div className={styles.track}>
                <div style={{ width: (done / items.length) * 100 + '%' }} />
              </div>
            )}
            <LinkLabels step={phase} context={links} />
            <StepLabel stepId={phase.stepId} stepTitles={stepTitles} outside />
          </>
        )}
        {phase.note && <div className={styles.muted}>{phase.note}</div>}
        {items.length > 0 && open && (
          <ol id={listId} className={styles.phaseItems} aria-label={phase.title}>
            {children ??
              items.map((item, index) => (
                <PhaseItemRow
                  key={`${index}:${item.title}`}
                  compact={compact}
                  item={item}
                  links={links}
                  stepTitles={stepTitles}
                />
              ))}
          </ol>
        )}
      </div>
    </li>
  );
}

/** One step of a phase, as a row of a list of steps. `label` shows after its links. */
export function PhaseItemRow({
  compact = false,
  item,
  links,
  stepTitles,
  label,
}: {
  item: PhaseItem;
  links: PhaseLinkContext;
  stepTitles?: ReadonlyMap<string, string> | undefined;
  compact?: boolean;
  label?: ReactNode;
}) {
  return (
    <li className={styles.phaseItem} data-state={item.state} data-step-id={item.stepId}>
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
        <LinkLabels step={item} context={links} />
        {label}
        <StepLabel stepId={item.stepId} stepTitles={stepTitles} />
        {item.note && <div className={styles.muted}>{item.note}</div>}
      </div>
    </li>
  );
}

/**
 * The project step that a phase or a step works on, as a line under its title. With
 * `outside`, a phase whose step is not in the plan, or that has none, says so.
 */
function StepLabel({
  stepId,
  stepTitles,
  outside = false,
}: {
  stepId: string | undefined;
  stepTitles: ReadonlyMap<string, string> | undefined;
  outside?: boolean;
}) {
  if (!stepTitles) return null;
  const title = stepId === undefined ? undefined : stepTitles.get(stepId);
  if (title === undefined && !outside) return null;
  return (
    <>
      {' '}
      <span className={styles.stepLabel} data-outside={title === undefined || undefined}>
        {title === undefined ? 'outside the plan' : `→ ${title}`}
      </span>
    </>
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
  renderLinks?: (links: PhaseLink[], context: PhaseLinkContext) => ReactNode;
  gitRepositories?: ReadonlyMap<string, string>;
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
}

/**
 * The link context of a session, from its artifacts and the pull requests and issues of its
 * Git tab. A handler left out leaves its links to open outside the app.
 */
export function phaseLinkContext(
  artifacts: Artifact[],
  gitItems: HostItem[],
  handlers: {
    [K in 'onOpenGitItem' | 'onOpenFile' | 'onShowArtifact']?: PhaseLinkContext[K] | undefined;
  },
): PhaseLinkContext {
  return {
    states: itemStates(artifacts, gitItems),
    artifacts,
    gitUrls: new Set(gitItems.map((item) => item.url)),
    ...(handlers.onOpenGitItem ? { onOpenGitItem: handlers.onOpenGitItem } : {}),
    ...(handlers.onOpenFile ? { onOpenFile: handlers.onOpenFile } : {}),
    ...(handlers.onShowArtifact ? { onShowArtifact: handlers.onShowArtifact } : {}),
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

function openArtifact(artifact: Artifact): void {
  if (artifact.url) void bridge().openUrl(artifact.url);
  else if (artifact.path) void bridge().openPath(artifact.path);
}

/** The name of a web page by its host, such as "example.com". */
function hostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Text that shows in full, or its start with an ellipsis. */
function short(text: string, length = 32): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/**
 * The links of a phase or a step as labels after its title. A click opens the link in the
 * app where it can: a pull request or an issue in the Git tab, an artifact in the side
 * panel, a file in the Changes tab. Shift and a click open it in the browser, as a web page
 * always opens.
 */
export function LinkLabels({ step, context }: { step: PhaseItem; context: PhaseLinkContext }) {
  const links = phaseLinks(step);
  if (links.length === 0) return null;
  if (context.renderLinks) return context.renderLinks(links, context);
  return links.map((link, index) => <LinkLabel key={index} link={link} context={context} />);
}

/** One link as a label that opens it, as LinkLabels shows each. */
export function LinkLabel({
  link,
  context,
  fullTitle = false,
}: {
  link: PhaseLink;
  context: PhaseLinkContext;
  fullTitle?: boolean;
}) {
  let icon: IconName;
  let text: string;
  let href: string | undefined;
  let title: string;
  let state: string | undefined;
  let inApp: (() => void) | undefined;
  let outside: (() => void) | undefined;
  switch (link.kind) {
    case 'pr':
    case 'issue': {
      const { url } = link;
      icon = link.kind === 'pr' ? 'pullRequest' : 'issue';
      const repository = context.gitRepositories?.get(url) ?? '';
      text = link.number > 0 ? `${repository}#${link.number}` : hostName(url);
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
      text = fullTitle ? artifact.title : short(artifact.title);
      href = artifact.url ?? undefined;
      state = (artifact.url && context.states?.get(artifact.url)) || artifact.pr?.state;
      const onShow = context.onShowArtifact;
      inApp = onShow ? () => onShow(artifact.id) : undefined;
      outside = artifact.url || artifact.path ? () => openArtifact(artifact) : undefined;
      title = artifact.title;
      break;
    }
    case 'file': {
      const { path } = link;
      icon = 'file';
      text = fullTitle ? basename(path) : short(basename(path));
      const onOpen = context.onOpenFile;
      inApp = onOpen ? () => onOpen(path) : undefined;
      title = path;
      break;
    }
    case 'web': {
      const { url } = link;
      icon = 'external';
      text = short(hostName(url));
      href = url;
      outside = () => void bridge().openUrl(url);
      title = url;
      break;
    }
  }
  if (state && Object.hasOwn(stateLabels, state))
    title += ' · ' + stateLabels[state as keyof typeof stateLabels];
  const open = inApp ?? outside;
  return (
    <>
      {' '}
      <a
        className={styles.phaseLink + ' ' + git.stateColor}
        data-phase-control
        href={href ?? '#'}
        title={inApp && outside ? `${title}\nShift and a click open it outside the app.` : title}
        data-kind={link.kind}
        data-pr-state={state}
        data-state={state}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.shiftKey && outside) outside();
          else open?.();
        }}
      >
        <Icon name={icon} size={12} />
        {text}
      </a>
    </>
  );
}
