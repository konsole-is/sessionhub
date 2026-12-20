import { useRef, useState, useLayoutEffect, type CSSProperties, type ReactNode } from 'react';
import type { Overview, Session } from '@sessionhub/protocol';
import { useArrowList } from '../../keys/useArrowList.ts';
import { AskedDot } from '../../components/AskedDot.tsx';
import { focusFirstInOrder, useFocusZone } from '../../keys/FocusZones.tsx';
import { Activity, type MessageJump } from '../overview/Activity.tsx';
import { useWorktrees } from '../../api/queries.ts';
import { Worktrees } from '../overview/Worktrees.tsx';
import { Artifacts, type ArtifactFocus } from '../overview/Artifacts.tsx';
import type { PhaseLinkContext } from '../overview/Phases.tsx';
import { SessionPhases } from '../projects/ProjectPhases.tsx';
import type { Side } from './side.ts';
import styles from './Terminal.module.css';

const labels: Record<Side, string> = {
  phases: 'Phases',
  artifacts: 'Artifacts',
  activity: 'Activity',
  worktrees: 'Worktrees',
  shells: 'Shells',
};

/**
 * The column to the right of the agent terminal, with a tab for each side that it offers. The
 * children are the shells. They stay mounted while another side shows, and hide themselves.
 */
export function SideColumn({
  session,
  overview,
  links,
  sides,
  side,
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
  /** Undefined while it loads. */
  overview: Pick<Overview, 'status' | 'artifacts' | 'artifactRequest' | 'activity'> | undefined;
  links: PhaseLinkContext;
  sides: readonly Side[];
  side: Side;
  shellCount: number;
  onSide: (side: Side) => void;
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
  useFocusZone(minimized ? null : { kind: 'sideTabs' }, bar);
  const body = useRef<HTMLElement>(null);
  // A side can have no control, such as phases without steps or links. Then the side itself
  // takes the focus.
  useFocusZone(
    minimized || side === 'shells' ? null : { kind: 'sideBody' },
    body,
    () => focusFirstInOrder(body.current) || body.current?.focus(),
  );
  const artifacts = overview?.artifacts ?? [];
  const asked = overview?.artifactRequest ?? null;
  const counts: Partial<Record<Side, number>> = {
    artifacts: artifacts.length,
    shells: shellCount,
    ...(worktrees?.length ? { worktrees: worktrees.length } : {}),
  };

  return (
    <div
      data-session-side
      data-part-column
      hidden={minimized}
      className={styles.side}
      style={style}
    >
      <header ref={bar} className={styles.sideBar} data-part>
        <SideTabs sides={sides} side={side} counts={counts} asked={!!asked} onSide={onSide} />
      </header>
      {side !== 'shells' && (
        <section
          data-part
          key={side}
          ref={body}
          className={styles.sideBody}
          aria-label={labels[side]}
          tabIndex={-1}
          // The side that the owner works in stays, also when a side that goes first by
          // default appears.
          onFocus={() => onSide(side)}
        >
          {side === 'phases' ? (
            <SessionPhases
              session={session}
              phases={overview?.status?.phases ?? []}
              links={links}
            />
          ) : side === 'artifacts' ? (
            <Artifacts
              focus={artifactFocus ?? null}
              {...(onArtifactFocused ? { onFocused: onArtifactFocused } : {})}
              session={session}
              onOpenFile={links.onOpenFile}
              artifacts={artifacts}
              onOpenThreads={onOpenThreads}
              asked={asked}
              visible={visible}
            />
          ) : side === 'worktrees' ? (
            error ? (
              <p>{error.message}</p>
            ) : (
              <Worktrees sessionId={session.id} worktrees={worktrees ?? []} />
            )
          ) : (
            <Activity sessionId={session.id} activity={overview?.activity ?? []} jump={jump} />
          )}
        </section>
      )}
      {children}
    </div>
  );
}

function SideTabs({
  sides,
  side,
  counts,
  asked,
  onSide,
}: {
  sides: readonly Side[];
  side: Side;
  counts: Partial<Record<Side, number>>;
  asked: boolean;
  onSide: (side: Side) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusTab = useRef(false);
  const previousSide = useRef(side);
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState<Side[]>([]);
  useArrowList(menu, { items: 'button' });

  useLayoutEffect(() => {
    const row = list.current!;
    const tabs = [...row.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const measure = () => {
      if (!row.clientWidth) return;
      const widths = tabs.map((tab) => tab.getBoundingClientRect().width);
      let total = widths.reduce((a, b) => a + b, 0);
      const hidden: Side[] = [];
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
  const askedInMenu = asked && hidden.includes('artifacts');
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
    if (focusTab.current) {
      list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      focusTab.current = false;
    }
  });
  useLayoutEffect(() => {
    if (!expanded || menu.current?.contains(document.activeElement)) return;
    menu.current?.querySelector('button')?.focus();
  }, [expanded, overflow]);

  function select(item: Side) {
    focusTab.current = true;
    setOpen(false);
    onSide(item);
  }
  function label(item: Side) {
    return (
      <>
        {labels[item]}
        {counts[item] !== undefined && (
          <>
            {' '}
            <span className={styles.count}>{counts[item]}</span>
          </>
        )}
        {item === 'artifacts' && asked && side !== 'artifacts' && <AskedDot />}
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
            askedInMenu ? 'More tabs, the agent asks you to review artifacts' : 'More tabs'
          }
          aria-expanded={expanded}
          onClick={() => setOpen(!expanded)}
        >
          •••
          {askedInMenu && <AskedDot />}
        </button>
        {expanded && (
          <div ref={menu} className={styles.sideMenu}>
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
