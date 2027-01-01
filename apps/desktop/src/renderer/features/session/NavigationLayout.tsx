import {
  createContext,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { focusFirstInOrder, useFocusZone } from '../../keys/FocusZones.tsx';
import { nextSide } from '../terminal/side.ts';
import { PaneResizer } from '../terminal/PaneResizer.tsx';
import {
  focusContents,
  SidePanel,
  SidePreview,
  type NavigationSide,
} from '../terminal/SideColumn.tsx';
import type { SideActions } from '../terminal/TerminalView.tsx';
import terminal from '../terminal/Terminal.module.css';
import { usePanelWidth } from './panelWidth.ts';
import styles from './Session.module.css';

export interface NavigationActions {
  showReview(): void;
}

interface SessionNavigation {
  tabBarSlot: (slot: HTMLElement | null) => void;
  minimized: boolean;
  side: NavigationSide | null;
  onSide: (side: NavigationSide) => void;
  actions: Ref<SideActions> | undefined;
  activity: ReactNode;
  phases: ReactNode;
}

export const NavigationVisible = createContext(true);
export const NavigationContext = createContext<SessionNavigation | null>(null);

export function NavigationLayout({
  navigation,
  visible = true,
  review,
  reviewCount,
  children,
  ref,
}: {
  navigation: ReactNode;
  visible?: boolean;
  review?: ReactNode;
  reviewCount?: { count: number; label: string };
  children: ReactNode;
  ref?: Ref<NavigationActions>;
}) {
  const session = useContext(NavigationContext);
  const layout = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  const body = useRef<HTMLElement>(null);
  const { widths, moveWidth, resetWidth } = usePanelWidth(layout);
  const [local, setLocal] = useState<NavigationSide | null>(null);
  const [marked, setMarked] = useState<NavigationSide | null>(null);
  const pendingFocus = useRef(false);
  const minimized = session?.minimized ?? false;
  const first = review === undefined ? 'navigation' : 'files';
  // Keep navigation at the far left so opening another tab never moves it.
  const sides: NavigationSide[] = first === 'files' ? ['files', 'review'] : ['navigation'];
  if (session?.activity) sides.push('activity');
  if (session?.phases) sides.push('phases');
  const chosen = session ? session.side : local;
  const side = chosen && sides.includes(chosen) ? chosen : first;
  const [opened, setOpened] = useState({ activity: false, phases: false });
  if ((side === 'activity' || side === 'phases') && !opened[side])
    setOpened({ ...opened, [side]: true });
  const choose = session?.onSide ?? setLocal;
  const active = session && !minimized;
  useFocusZone(active ? { kind: 'sideTabs' } : null, bar);
  useFocusZone(active ? { kind: 'sideBody' } : null, body, () => {
    if (side !== first || !focusFirstInOrder(body.current)) focusContents(body.current);
  });
  useImperativeHandle(ref, () => ({ showReview: () => choose('review') }));
  if (marked && (!session || !sides.includes(marked))) setMarked(null);
  useImperativeHandle(session?.actions, () => ({
    showNext: () => choose(nextSide(side, sides)),
    switching: marked !== null,
    preview: (backwards) => setMarked(marked ? nextSide(marked, sides, backwards) : side),
    endSwitch(commit) {
      setMarked(null);
      if (!commit || !marked) return;
      pendingFocus.current = true;
      choose(marked);
    },
  }));
  useLayoutEffect(() => {
    if (!pendingFocus.current || minimized) return;
    pendingFocus.current = false;
    focusContents(body.current);
  }, [marked, minimized, side]);

  return (
    <div ref={layout} className={terminal.layout}>
      <div className={terminal.main} style={{ flexGrow: minimized ? 1 : widths[0] }}>
        <div ref={session?.tabBarSlot} />
        <div data-session-main className={styles.navigationMain}>
          {children}
        </div>
      </div>
      {!minimized && (
        <PaneResizer
          label="Session panel width"
          orientation="vertical"
          handle="side"
          sizes={widths}
          value={widths[0]! * 100}
          onMove={moveWidth}
          onReset={resetWidth}
        />
      )}
      {marked && <SidePreview side={marked} />}
      <SidePanel
        bar={bar}
        body={body}
        minimized={minimized}
        keepMounted
        style={{ flexGrow: widths[1] }}
        sides={sides}
        side={side}
        marked={marked}
        counts={reviewCount?.count ? { review: reviewCount } : {}}
        onSide={choose}
      >
        <div className={styles.navigationList} hidden={side !== first}>
          <NavigationVisible value={visible && !minimized && side === first}>
            {navigation}
          </NavigationVisible>
        </div>
        {first === 'files' && (
          <div className={styles.navigationList} hidden={side !== 'review'}>
            {review}
          </div>
        )}
        {opened.activity && session?.activity && (
          <div className={terminal.sideBody} hidden={side !== 'activity'}>
            {session.activity}
          </div>
        )}
        {opened.phases && session?.phases && (
          <div
            className={terminal.sideBody}
            hidden={side !== 'phases'}
            data-list-scroller={side === 'phases' ? true : undefined}
          >
            {session.phases}
          </div>
        )}
      </SidePanel>
    </div>
  );
}
