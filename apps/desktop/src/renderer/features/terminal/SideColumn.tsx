import {
  useId,
  useRef,
  useState,
  useLayoutEffect,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import type { Artifact, HostItem, Overview, Session } from '@sessionhub/protocol';
import { useArrowList } from '../../keys/useArrowList.ts';
import { AskedDot } from '../../components/AskedDot.tsx';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import { Activity, activityActions, type MessageJump } from '../overview/Activity.tsx';
import { useWorktrees } from '../../api/queries.ts';
import { Worktrees } from '../overview/Worktrees.tsx';
import { useArtifactOpener, Artifacts, type ArtifactFocus } from '../overview/Artifacts.tsx';
import type { PhaseLinkContext } from '../overview/Phases.tsx';
import { SessionPhases } from '../projects/SessionPhases.tsx';
import type { Side } from './side.ts';
import { repositoryRequestCount } from './repositoryItems.ts';
import { Repositories } from './Repositories.tsx';
import styles from './Terminal.module.css';

export type NavigationSide = 'navigation' | 'files' | 'review' | 'activity' | 'phases';
type Panel = NavigationSide | Side | 'impact' | 'references' | 'plan';
const labels: Record<Panel, string> = {
  navigation: 'Navigation',
  files: 'Files',
  review: 'Your review',
  impact: 'Impact',
  references: 'References',
  plan: 'Plan',
  phases: 'Phases',
  repositories: 'Repositories',
  artifacts: 'Artifacts',
  activity: 'Activity',
  worktrees: 'Worktrees',
  shells: 'Shells',
};

/** Shows the marked tab’s name even when the tab is hidden. */
export function SidePreview({ side }: { side: Side | NavigationSide }) {
  return (
    <div role="status" aria-label="Session panel" className={styles.sidePreview}>
      {labels[side]}
    </div>
  );
}

export function focusContents(body: HTMLElement | null) {
  if (!body) return;
  const first = (selector: string) =>
    [...body.querySelectorAll<HTMLElement>(selector)].find((item) => !item.closest('[hidden]'));
  const item =
    first(`[data-agent-request] ${activityActions}`) ??
    first('[data-agent-request]') ??
    first('[data-asked="true"] a') ??
    first('[tabindex="0"]:not(:disabled, [aria-pressed], [data-stop], [data-list-heading])') ??
    first('[data-repository-item] a') ??
    first(':is(button, a[href]):not([tabindex="-1"], :disabled, [aria-pressed], [data-stop])');
  (item ?? body).focus();
}

/**
 * The column to the right of the agent terminal, with a tab for each side that it offers. The
 * children are the shells. They stay mounted while another side shows, and hide themselves.
 */
export function SideColumn({
  session,
  overview,
  gitItems = [],
  agentRequest,
  hasQuestions = false,
  gitArtifacts = [],
  onShowSession,
  onOpenProject,
  links,
  sides,
  side,
  marked = null,
  shellCount,
  onSide,
  onOpenThreads,
  visible,
  minimized = false,
  artifactFocus,
  onArtifactFocused,
  jump,
  style,
  children,
}: {
  session: Session;
  gitItems?: HostItem[];
  agentRequest?: ReactNode;
  hasQuestions?: boolean;
  gitArtifacts?: Artifact[];
  onShowSession?: ((id: string) => void) | undefined;
  onOpenProject?: ((projectId: string) => void) | undefined;
  /** Undefined while it loads. */
  overview:
    | Pick<
        Overview,
        'status' | 'reviewPhases' | 'artifacts' | 'artifactRequest' | 'activity' | 'activitySummary'
      >
    | undefined;
  links: PhaseLinkContext;
  sides: readonly Side[];
  side: Side;
  marked?: Side | null;
  shellCount: number;
  onSide: (side: Side, revealRequest?: boolean) => void;
  /** Opens the Changes tab at the review threads of a pull request. */
  onOpenThreads: (prUrl: string) => void;
  /** False while another tab of the session hides the column. */
  visible: boolean;
  minimized?: boolean;
  artifactFocus?: ArtifactFocus | null;
  onArtifactFocused?: () => void;
  /** Without it, the messages of the owner are plain text. */
  jump?: MessageJump;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const { data: worktrees, error } = useWorktrees(session.id, visible);
  const bar = useRef<HTMLElement>(null);
  useFocusZone(!visible || minimized ? null : { kind: 'sideTabs' }, bar);
  const body = useRef<HTMLElement>(null);
  // A side can have no control, such as phases without steps or links. Then the side itself
  // takes the focus.
  useFocusZone(!visible || minimized || side === 'shells' ? null : { kind: 'sideBody' }, body, () =>
    focusContents(body.current),
  );
  const openArtifact = useArtifactOpener(
    visible && side === 'repositories',
    session,
    links.onOpenFile,
  );
  const artifacts = overview?.artifacts ?? [];
  const asked = overview?.artifactRequest ?? null;
  function requested(rows: Artifact[]) {
    if (!asked) return null;
    const ids = new Set(rows.map((a) => a.id));
    const artifactIds = asked.artifactIds.filter((id) => ids.has(id));
    return artifactIds.length ? { ...asked, artifactIds } : null;
  }
  const requestTab = useRef<Side | null>(null);
  function switchRequestTab(next: Side) {
    requestTab.current = next;
    onSide(next, true);
  }
  useLayoutEffect(() => {
    if (requestTab.current === side)
      bar.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    requestTab.current = null;
  }, [side]);
  const gitRequest = requested(gitArtifacts);
  const artifactRequest = requested(artifacts);
  const counts: Partial<Record<Side, number>> = {
    artifacts: artifacts.length,
    shells: shellCount,
    ...(worktrees?.length ? { worktrees: worktrees.length } : {}),
  };

  return (
    <SidePanel
      bar={bar}
      body={body}
      minimized={minimized}
      style={style}
      sides={sides}
      side={side}
      marked={marked}
      counts={counts}
      asked={{
        artifacts: !!artifactRequest,
        repositories: !!gitRequest,
        activity: !!agentRequest && hasQuestions,
      }}
      onSide={onSide}
      persistent={children}
    >
      {side !== 'shells' &&
        (side === 'phases' ? (
          <SessionPhases
            session={session}
            phases={overview?.status?.phases ?? overview?.reviewPhases ?? []}
            links={links}
            onOpenProject={onOpenProject}
          />
        ) : side === 'repositories' ? (
          <Repositories
            items={gitItems}
            openArtifact={openArtifact}
            artifacts={gitArtifacts}
            asked={gitRequest}
            focus={artifactFocus ?? null}
            onFocused={onArtifactFocused}
            visible={visible}
            onOpenThreads={onOpenThreads}
            other={
              gitRequest && artifactRequest
                ? {
                    label: 'Artifacts',
                    count: artifactRequest.artifactIds.length,
                    open: () => switchRequestTab('artifacts'),
                  }
                : undefined
            }
            sessionId={session.id}
            open={links.onOpenGitItem}
            showSession={onShowSession}
          />
        ) : side === 'artifacts' ? (
          <Artifacts
            focus={artifactFocus ?? null}
            {...(onArtifactFocused ? { onFocused: onArtifactFocused } : {})}
            session={session}
            onOpenFile={links.onOpenFile}
            artifacts={artifacts}
            onOpenThreads={onOpenThreads}
            asked={artifactRequest}
            other={
              gitRequest && artifactRequest
                ? {
                    label: 'Repositories',
                    count: repositoryRequestCount(gitArtifacts, gitRequest.artifactIds),
                    open: () => switchRequestTab('repositories'),
                  }
                : undefined
            }
            visible={visible}
          />
        ) : side === 'worktrees' ? (
          error ? (
            <p>{error.message}</p>
          ) : (
            <Worktrees sessionId={session.id} worktrees={worktrees ?? []} />
          )
        ) : (
          <Activity
            sessionId={session.id}
            activity={overview?.activity ?? []}
            paged={!!overview?.activitySummary}
            visible={visible}
            jump={jump}
            request={agentRequest}
          />
        ))}
    </SidePanel>
  );
}

interface PanelTabs<T extends Panel> {
  sides: readonly T[];
  side: T;
  marked?: T | null;
  counts: Partial<Record<Panel, number | { count: number; label: string }>>;
  asked?: Partial<Record<Panel, boolean>>;
  onSide: (side: T) => void;
}

export function SidePanel<T extends Panel>({
  bar,
  body,
  minimized,
  style,
  persistent,
  keepMounted,
  children,
  ...tabs
}: PanelTabs<T> & {
  bar?: RefObject<HTMLElement | null>;
  body?: RefObject<HTMLElement | null>;
  minimized?: boolean;
  style?: CSSProperties | undefined;
  persistent?: ReactNode;
  keepMounted?: boolean;
  children: ReactNode;
}) {
  const { side, onSide } = tabs;
  return (
    <div
      data-session-side
      data-part-column
      hidden={minimized}
      className={styles.side}
      style={style}
    >
      <header ref={bar} className={styles.sideBar} data-part>
        <SideTabs {...tabs} />
      </header>
      {side !== 'shells' && (
        <section
          data-part={side === 'navigation' ? undefined : true}
          key={keepMounted ? 'content' : side}
          ref={body}
          className={keepMounted ? styles.navigationBody : styles.sideBody}
          aria-label={labels[side]}
          tabIndex={-1}
          // The side that the owner works in stays, also when a side that goes first by
          // default appears.
          onFocus={() => onSide(side)}
        >
          {children}
        </section>
      )}
      {persistent}
    </div>
  );
}

function SideTabs<T extends Panel>({
  sides,
  side,
  marked,
  counts,
  asked = {},
  onSide,
}: PanelTabs<T>) {
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const focusTab = useRef(false);
  const previousSide = useRef(side);
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState<T[]>([]);
  useArrowList(menu, { items: 'button' });

  useLayoutEffect(() => {
    const row = list.current!;
    const tabs = [...row.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const measure = () => {
      if (!row.clientWidth) return;
      const widths = tabs.map((tab) => tab.getBoundingClientRect().width);
      let total = widths.reduce((a, b) => a + b, 0);
      const hidden: T[] = [];
      if (total > row.clientWidth) {
        total += more.current!.offsetWidth;
        for (let i = sides.length - 1; i >= 0 && total > row.clientWidth; i--) {
          if (sides[i] === side) continue;
          total -= widths[i]!;
          hidden.unshift(sides[i]!);
        }
      }
      if (tabs.some((tab, i) => tab === document.activeElement && hidden.includes(sides[i]!))) {
        focusTab.current = true;
      }
      if (!hidden.length && (open || more.current === document.activeElement)) {
        focusTab.current = true;
        setOpen(false);
      }
      setOverflow((prev) => (prev.join() === hidden.join() ? prev : hidden));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    tabs.forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, [sides, side, open]);

  const hidden = overflow.filter((item) => item !== side && sides.includes(item));
  const askedInMenu = (['artifacts', 'repositories', 'activity'] as const)
    .filter((item) => asked[item] && hidden.some((id) => id === item))
    .join(' and ');
  const expanded = open && hidden.length > 0;
  useLayoutEffect(() => {
    if (previousSide.current === side) return;
    previousSide.current = side;
    if (
      open ||
      more.current === document.activeElement ||
      list.current?.contains(document.activeElement)
    ) {
      focusTab.current = true;
      setOpen(false);
    }
  }, [side, open]);
  useLayoutEffect(() => {
    if (!expanded || menu.current?.contains(document.activeElement)) return;
    menu.current?.querySelector('button')?.focus();
  }, [expanded, overflow]);
  // Last, because the list is still on the page while it closes and can take the focus above.
  useLayoutEffect(() => {
    if (focusTab.current) {
      list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      focusTab.current = false;
    }
  });

  function select(item: T) {
    focusTab.current = true;
    setOpen(false);
    onSide(item);
  }
  function label(item: T) {
    const count = counts[item];
    return (
      <>
        {labels[item]}
        {count !== undefined && (
          <>
            {' '}
            {typeof count === 'number' ? (
              <span className={styles.count}>{count}</span>
            ) : (
              <span className={styles.count} role="img" aria-label={count.label}>
                {count.count}
              </span>
            )}
          </>
        )}
        {asked[item] && side !== item && <AskedDot />}
      </>
    );
  }
  return (
    <>
      <div ref={list} role="tablist" aria-label="Side column" className={styles.sideTabs}>
        {sides.map((item) => (
          <button
            type="button"
            key={item}
            role="tab"
            data-switch-target={item === marked || undefined}
            hidden={hidden.includes(item)}
            aria-selected={side === item}
            tabIndex={side === item ? 0 : -1}
            onKeyDown={(event) => {
              if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
              const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              const next = step && sides[sides.indexOf(item) + step];
              if (!next) return;
              event.preventDefault();
              select(next);
            }}
            onClick={() => onSide(item)}
          >
            <span className={styles.tabLabel}>{label(item)}</span>
          </button>
        ))}
      </div>
      <div
        className={styles.more}
        hidden={!hidden.length}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && expanded) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            more.current?.focus();
          }
        }}
      >
        <button
          ref={more}
          type="button"
          aria-label={
            askedInMenu ? `More tabs, the agent asks you to review ${askedInMenu}` : 'More tabs'
          }
          aria-expanded={expanded}
          aria-controls={expanded ? menuId : undefined}
          onClick={() => setOpen(!expanded)}
        >
          •••
          {askedInMenu && <AskedDot />}
        </button>
        {expanded && (
          <div ref={menu} id={menuId} data-section="dialogs" className={styles.sideMenu}>
            {hidden.map((item) => (
              <button type="button" key={item} onClick={() => select(item)}>
                {label(item)}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
