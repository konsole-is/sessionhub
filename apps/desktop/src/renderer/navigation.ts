import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ProjectFile } from '@sessionhub/protocol';
import { dialogOrInboxOpen } from './components/Dialog.tsx';
import type { RepositorySelection } from './features/terminal/Repositories.tsx';
import type { NavigationSide } from './features/terminal/SideColumn.tsx';
import type { Side } from './features/terminal/side.ts';
import type { Tab } from './features/session/SessionView.tsx';
import type { SectionId } from './features/settings/SettingsView.tsx';
import type { ConversationFilter } from './features/git/conversation.ts';
import type { DraftEntry } from './features/reviews/review.ts';
import type { GitFilter, ItemTab } from './features/git/git.ts';
import type { FileRef } from './features/changes/FileNav.tsx';
import type { ThreadFocus } from './features/changes/focus.ts';
import type { ViewMode } from './features/changes/FileView.tsx';

import type { ReadableFile } from './features/files/linked-file.ts';
import { usesDesktopViewer } from '../shared/viewer.ts';
import { bridge } from './api/bridge.ts';

type Route = {
  view: 'session' | 'settings' | 'project' | 'setup';
  sessionId: string | null;
  projectId: string | null;
  tab: Tab;
  visibleTab: Tab;
};
type Detail =
  | {
      kind: 'project';
      repositories: RepositorySelection;
      phases: [string, boolean][];
      file: ProjectFile | undefined;
      tab: 'Overview' | 'Design' | 'Decisions';
      section: string | null;
      review: { id: string; revision: number } | null;
      side: 'plan' | 'artifacts' | 'activity' | null;
    }
  | {
      kind: 'workspace';
      repositories: RepositorySelection;
      phases: [string, boolean][];
      minimized: boolean;
      side: Side | null;
      artifactId: number | null;
    }
  | {
      kind: 'git';
      explicit: boolean;
      entryId: string | null;
      tab: ItemTab;
      conversationFilter: ConversationFilter;
      key: string | null;
      filter: GitFilter;
      sessionFilter: string | null;
      repoFilter: string | null;
      repoFirst: boolean;
      /** Missing in a place that was saved before the grouping by phase. */
      phaseFirst?: boolean;
    }
  | {
      kind: 'review';
      path: string | null;
      changedOnly: boolean;
      mode: ViewMode;
      testPath: string | null;
      thread: number | null;
      openThreads: ReadonlySet<string> | undefined;
      draftEntry: DraftEntry | null;
    }
  | { kind: 'settings'; section: SectionId; query: string }
  | {
      kind: 'changes';
      file: (FileRef & { preview?: ThreadFocus }) | null;
      mode: ViewMode;
      testPath: string | null;
      thread: number | null;
    };

const controls = 'button,a,[role="link"],[data-file-key],[data-entry],[data-reply]';
const listScroller = () =>
  document.querySelector<HTMLElement>('[data-list-scroller]:not([hidden] *)');
const sideScroller = () =>
  document.querySelector<HTMLElement>('[data-session-side] > section:not([hidden] *)');
const scroller = () => document.querySelector<HTMLElement>('[data-main-scroller]:not([hidden] *)');
function controlKey(el: HTMLElement) {
  return {
    tag: el.tagName,
    repositoryItem: el.closest<HTMLElement>('[data-repository-item]')?.dataset.repositoryItem,
    title: el.getAttribute('title'),
    href: el.getAttribute('href'),
    label: el.getAttribute('aria-label'),
    text: el.matches('[data-entry],[data-reply],[data-session-id],[data-file-key]')
      ? undefined
      : el.textContent?.slice(0, 200),
    nav: el.closest('nav')?.getAttribute('aria-label'),
    session: el.dataset.sessionId,
    file: el.dataset.fileKey,
    reply: el.dataset.reply,
    step: el.closest('[data-step-id]')?.getAttribute('data-step-id'),
    entry: el.closest('[data-entry]')?.getAttribute('data-entry'),
    artifact: el.closest('[data-artifact]')?.getAttribute('data-artifact'),
    side: !!el.closest('[data-session-side]'),
    phase: el.closest('[data-phase-key]')?.getAttribute('data-phase-key'),
  };
}

/** The control of a repository row with this tag and `aria-label`, else the link of the item. */
export function repositoryControl(row: HTMLElement, tag: string, label: string | null) {
  const button = Array.from(row.querySelectorAll('button')).find(
    (el) => el.tagName === tag && el.getAttribute('aria-label') === label,
  );
  return button ?? row.querySelector('a');
}

function matchingControls(key: ReturnType<typeof controlKey>) {
  if (key.repositoryItem)
    return Array.from(document.querySelectorAll<HTMLElement>('[data-repository-item]'))
      .filter(
        (row) =>
          (row.dataset.repositoryItem === key.repositoryItem ||
            row.dataset.gitKey === key.repositoryItem) &&
          !row.closest('[hidden]'),
      )
      .flatMap((row) => repositoryControl(row, key.tag, key.label) ?? []);
  const expected = JSON.stringify(key);
  return Array.from(document.querySelectorAll<HTMLElement>(controls)).filter(
    (el) =>
      el.tagName === key.tag &&
      el.dataset.sessionId === key.session &&
      el.dataset.fileKey === key.file &&
      el.getAttribute('title') === key.title &&
      el.getAttribute('aria-label') === key.label &&
      !el.closest('[hidden]') &&
      JSON.stringify(controlKey(el)) === expected,
  );
}

function capturePosition() {
  const focused = document.activeElement;
  // Clicks focus the destination before its handler runs. Keep the row or tab we are leaving.
  const list = focused?.closest('nav,[role="tablist"]');
  const active =
    list?.querySelector('[aria-selected="true"],[aria-current="true"],[aria-current="page"]') ??
    focused;
  const control =
    active instanceof HTMLElement && active.matches(controls) ? controlKey(active) : null;
  const occurrence = control ? matchingControls(control).findIndex((el) => el === active) : 0;
  const panel = scroller();
  return {
    control,
    occurrence,
    stepPhase: active?.closest<HTMLElement>('[data-phase-steps]')?.dataset.phaseSteps,
    listTop: listScroller()?.scrollTop,
    sideTop: sideScroller()?.scrollTop,
    top: panel?.scrollTop,
    left: panel?.scrollLeft,
  };
}

type SessionPanel = {
  side: NavigationSide | null;
  minimized: boolean;
  phases: Map<string, boolean>;
};
type Entry = {
  route: Route;
  detail: Detail | null;
  panel: SessionPanel | null;
  position: ReturnType<typeof capturePosition>;
};

function restorePosition(
  {
    control,
    occurrence,
    top,
    left,
    sideTop,
    listTop,
    source,
  }: Entry['position'] & { source?: Element | null },
  fallbackAllowed: boolean,
) {
  if (dialogOrInboxOpen()) return true;
  const panel = scroller();
  const matches = control ? matchingControls(control) : [];
  const target = matches.find((element) => element === source) ?? matches[occurrence];
  const fallback =
    panel ?? document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  if (target || fallbackAllowed) (target || fallback)?.focus({ preventScroll: true });
  if (target?.closest('nav[aria-label="Sessions"]')) target.scrollIntoView?.({ block: 'nearest' });
  const list = listScroller();
  if (list && listTop !== undefined) list.scrollTop = listTop;
  const side = sideScroller();
  if (side && sideTop !== undefined) side.scrollTop = sideTop;
  if (panel && top !== undefined && left !== undefined) {
    panel.scrollTop = top;
    panel.scrollLeft = left;
  }
  const repositoryLink = target && control?.repositoryItem;
  if (repositoryLink) target.scrollIntoView?.({ block: 'nearest' });
  return (
    (!control || target) &&
    (repositoryLink || listTop === undefined || list?.scrollTop === listTop) &&
    (repositoryLink || sideTop === undefined || side?.scrollTop === sideTop) &&
    (top === undefined || (panel?.scrollTop === top && panel.scrollLeft === left))
  );
}

function destination(detail: Detail | null) {
  if (detail?.kind === 'changes') {
    const { file, testPath, thread } = detail;
    return JSON.stringify([
      'changes',
      file?.root,
      file?.path,
      file?.preview?.line,
      testPath,
      thread,
    ]);
  }
  if (detail?.kind === 'review')
    return JSON.stringify([
      'review',
      detail.path,
      detail.testPath,
      detail.thread,
      [...(detail.openThreads ?? [])].sort(),
      detail.draftEntry,
    ]);
  return JSON.stringify(detail);
}

function samePlace(entry: Entry, route: Route, detail: Detail | null) {
  return (
    entry.route.view === route.view &&
    entry.route.sessionId === route.sessionId &&
    entry.route.projectId === route.projectId &&
    entry.route.visibleTab === route.visibleTab &&
    destination(entry.detail) === destination(detail)
  );
}

interface Navigation {
  restoringRepositoryItem: string | undefined;
  remember: () => void;
  registerPanel: (panel: SessionPanel | null) => SessionPanel | null;
  register: (detail: Detail | null) => Detail | null;
}
export const NavigationContext = createContext<Navigation | null>(null);

/** The session panel can change independently of the file or Git item in the main view. */
export function usePanelHistory(
  panel: SessionPanel | null,
  restore: (saved: SessionPanel) => void,
) {
  const navigation = useContext(NavigationContext);
  useLayoutEffect(() => {
    if (!navigation || !panel) return;
    const saved = navigation.registerPanel(panel);
    if (saved) restore(saved);
    return () => {
      navigation.registerPanel(null);
    };
  });
}

/** Only the visible panel registers its selection. Call the returned function before opening another item. */
export function useNavigationDetail<T extends Detail>(
  detail: T | null,
  restore: (saved: T) => void,
) {
  const navigation = useContext(NavigationContext);
  useLayoutEffect(() => {
    if (!navigation || !detail) return;
    const saved = navigation.register(detail);
    if (saved?.kind === detail.kind) restore(saved as T);
    return () => {
      navigation.register(null);
    };
  });
  return navigation?.remember;
}

/** Saves the current route on explicit navigation. Back consumes entries until it finds a different, valid destination. */
export function useNavigation(route: Route) {
  const current = useRef(route);
  const panel = useRef<SessionPanel | null>(null);
  const pendingPanel = useRef<SessionPanel | null>(null);
  const detail = useRef<Detail | null>(null);
  const stack = useRef<Entry[]>([]);
  const pending = useRef<Detail | null>(null);
  const [position, setPosition] = useState<
    (Entry['position'] & { source?: Element | null }) | null
  >(null);
  const [reading, setReading] = useState<{
    file: ReadableFile;
    origin: Entry['position'];
    source: Element | null;
    sessionId: string | null;
  } | null>(null);
  const open = useCallback((file: ReadableFile, inReader = false) => {
    if (!file.path) return;
    const { sessionId } = current.current;
    if (!inReader && sessionId && usesDesktopViewer(file.path)) {
      void bridge().openPath(sessionId, file.path);
      return;
    }
    setPosition(null);
    setReading({
      file,
      source: document.activeElement,
      origin: capturePosition(),
      sessionId,
    });
  }, []);
  const closeFile = useCallback(() => {
    if (!reading) return;
    setPosition({ ...reading.origin, source: reading.source });
    setReading(null);
  }, [reading]);
  const reader = useMemo(
    () => ({ open, file: reading?.file ?? null, source: reading?.source ?? null }),
    [open, reading],
  );
  if (reading && (reading.sessionId !== route.sessionId || route.view !== 'session'))
    setReading(null);
  const registerPanel = useCallback((active: SessionPanel | null) => {
    panel.current = active;
    if (!active) return null;
    const saved = pendingPanel.current;
    pendingPanel.current = null;
    return saved;
  }, []);
  const register = useCallback((active: Detail | null) => {
    detail.current = active;
    if (!active) return null;
    const saved = pending.current;
    pending.current = null;
    return saved;
  }, []);
  useLayoutEffect(() => {
    current.current = route;
  });
  const captureOrigin = useCallback(
    (nextSessionId?: string) => {
      setPosition(null);
      const route = current.current;
      const selection = detail.current;
      const position = reading?.origin ?? capturePosition();
      const { stepPhase } = position;
      const currentPanel = panel.current;
      const side =
        stepPhase && currentPanel?.side === 'phases'
          ? { ...currentPanel, phases: new Map(currentPanel.phases).set(stepPhase, true) }
          : currentPanel;
      return () => {
        if (route.view === 'session' && (!route.sessionId || route.sessionId === nextSessionId))
          return;
        const previous = stack.current.at(-1);
        if (previous && samePlace(previous, route, selection)) stack.current.pop();
        stack.current.push({ route, detail: selection, panel: side, position });
        if (stack.current.length > 100) stack.current.shift();
      };
    },
    [reading],
  );
  const remember = useCallback(
    (nextSessionId?: string) => captureOrigin(nextSessionId)(),
    [captureOrigin],
  );
  const leaveSettings = useCallback(() => {
    while (stack.current.at(-1)?.route.view === 'settings') stack.current.pop();
    const origin = stack.current.at(-1);
    if (
      origin?.route.view === 'session' &&
      origin.route.sessionId === current.current.sessionId &&
      origin.route.visibleTab === current.current.visibleTab
    ) {
      stack.current.pop();
      pending.current = origin.detail;
      pendingPanel.current = origin.panel;
      setPosition(origin.position);
    }
  }, []);
  const back = useCallback((valid: (route: Route) => boolean) => {
    while (stack.current.length) {
      const entry = stack.current.pop()!;
      if (!valid(entry.route)) continue;
      if (samePlace(entry, current.current, detail.current)) continue;
      const origin = entry.position.control?.entry;
      pendingPanel.current = entry.panel;
      pending.current =
        entry.detail?.kind === 'git' && entry.detail.tab === 'conversation' && origin
          ? { ...entry.detail, entryId: origin }
          : entry.detail;
      setPosition(entry.position);
      return entry.route;
    }
    return null;
  }, []);
  useEffect(() => {
    pending.current = null;
    if (!position) return;
    const controller = new AbortController();
    const stop = () => {
      controller.abort();
      if (position.control?.repositoryItem)
        setPosition((current) => (current === position ? null : current));
    };
    const observer = new MutationObserver(() => {
      if (restorePosition(position, false)) stop();
    });
    const timer = window.setTimeout(stop, 2000);
    const frame = requestAnimationFrame(() => {
      if (restorePosition(position, true)) stop();
      else observer.observe(document.body, { childList: true, subtree: true });
    });
    for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
      window.addEventListener(event, stop, { capture: true, signal: controller.signal });
    }
    controller.signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.clearTimeout(timer);
    });
    return () => controller.abort();
  }, [position]);
  const restoringRepositoryItem = position?.control?.repositoryItem;
  const navigation = useMemo(
    () => ({ remember, register, registerPanel, restoringRepositoryItem }),
    [remember, register, registerPanel, restoringRepositoryItem],
  );
  return {
    reader,
    closeFile,
    dismissFile: () => setReading(null),
    navigation,
    remember,
    captureOrigin,
    back,
    leaveSettings,
  };
}
