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
import { dialogOrInboxOpen } from './components/Dialog.tsx';
import type { Side } from './features/terminal/side.ts';
import type { Tab } from './features/session/SessionView.tsx';
import type { SectionId } from './features/settings/SettingsView.tsx';
import type { ConversationFilter } from './features/git/conversation.ts';
import type { GitFilter, ItemTab } from './features/git/git.ts';
import type { FileRef } from './features/changes/FileNav.tsx';
import type { ThreadFocus } from './features/changes/focus.ts';
import type { ViewMode } from './features/changes/FileView.tsx';

type Route = {
  view: 'session' | 'settings' | 'project';
  sessionId: string | null;
  projectId: string | null;
  tab: Tab;
};
type Detail =
  | {
      kind: 'workspace';
      phases: [string, boolean][];
      minimized: boolean;
      side: Side | null;
      artifactId: number | null;
    }
  | {
      kind: 'git';
      entryId: string | null;
      tab: ItemTab;
      conversationFilter: ConversationFilter;
      key: string | null;
      filter: GitFilter;
      sessionFilter: string | null;
    }
  | {
      kind: 'review';
      path: string | null;
      changedOnly: boolean;
      mode: ViewMode;
      testPath: string | null;
      thread: number | null;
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
function capturePosition() {
  const focused = document.activeElement;
  // Clicks focus the destination before its handler runs. Keep the row or tab we are leaving.
  const list = focused?.closest('nav,[role="tablist"]');
  const active =
    list?.querySelector('[aria-selected="true"],[aria-current="true"],[aria-current="page"]') ??
    focused;
  const control =
    active instanceof HTMLElement && active.matches(controls)
      ? {
          tag: active.tagName,
          title: active.getAttribute('title'),
          href: active.getAttribute('href'),
          label: active.getAttribute('aria-label'),
          text: active.textContent?.slice(0, 200),
          nav: active.closest('nav')?.getAttribute('aria-label'),
          session: active.dataset.sessionId,
          file: active.dataset.fileKey,
          reply: active.dataset.reply,
          step: active.closest('[data-step-id]')?.getAttribute('data-step-id'),
          entry: active.closest('[data-entry]')?.getAttribute('data-entry'),
          artifact: active.closest('[data-artifact]')?.getAttribute('data-artifact'),
          side: !!active.closest('[data-session-side]'),
        }
      : null;
  const panel = scroller();
  return {
    control,
    listTop: listScroller()?.scrollTop,
    sideTop: sideScroller()?.scrollTop,
    top: panel?.scrollTop,
    left: panel?.scrollLeft,
  };
}

type Entry = { route: Route; detail: Detail | null; position: ReturnType<typeof capturePosition> };

function restorePosition(
  { control, top, left, sideTop, listTop }: Entry['position'],
  fallbackAllowed: boolean,
) {
  if (dialogOrInboxOpen()) return true;
  const panel = scroller();
  const target =
    control &&
    Array.from(document.querySelectorAll<HTMLElement>(controls)).find(
      (el) =>
        !el.closest('[hidden]') &&
        el.tagName === control.tag &&
        el.closest('[data-step-id]')?.getAttribute('data-step-id') === control.step &&
        el.dataset.sessionId === control.session &&
        el.dataset.reply === control.reply &&
        el.dataset.fileKey === control.file &&
        el.closest('[data-entry]')?.getAttribute('data-entry') === control.entry &&
        el.closest('[data-artifact]')?.getAttribute('data-artifact') === control.artifact &&
        !!el.closest('[data-session-side]') === control.side &&
        el.getAttribute('title') === control.title &&
        el.getAttribute('href') === control.href &&
        el.getAttribute('aria-label') === control.label &&
        el.closest('nav')?.getAttribute('aria-label') === control.nav &&
        (control.session ||
          control.file ||
          control.reply ||
          (control.entry && el.matches('[data-entry]')) ||
          el.textContent?.slice(0, 200) === control.text),
    );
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
  return (
    (!control || target) &&
    (listTop === undefined || list?.scrollTop === listTop) &&
    (sideTop === undefined || side?.scrollTop === sideTop) &&
    (top === undefined || (panel?.scrollTop === top && panel.scrollLeft === left))
  );
}

function samePlace(entry: Entry, route: Route, detail: Detail | null) {
  return (
    entry.route.view === route.view &&
    entry.route.sessionId === route.sessionId &&
    entry.route.projectId === route.projectId &&
    entry.route.tab === route.tab &&
    JSON.stringify(entry.detail) === JSON.stringify(detail)
  );
}

interface Navigation {
  remember: () => void;
  register: (detail: Detail | null) => Detail | null;
}
export const NavigationContext = createContext<Navigation | null>(null);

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
  const detail = useRef<Detail | null>(null);
  const stack = useRef<Entry[]>([]);
  const pending = useRef<Detail | null>(null);
  const [position, setPosition] = useState<Entry['position'] | null>(null);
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
  const captureOrigin = useCallback((nextSessionId?: string) => {
    setPosition(null);
    const route = current.current;
    const selection = detail.current;
    const position = capturePosition();
    return () => {
      if (route.view === 'session' && (!route.sessionId || route.sessionId === nextSessionId))
        return;
      const previous = stack.current.at(-1);
      if (previous && samePlace(previous, route, selection)) stack.current.pop();
      stack.current.push({ route, detail: selection, position });
      if (stack.current.length > 100) stack.current.shift();
    };
  }, []);
  const remember = useCallback(
    (nextSessionId?: string) => captureOrigin(nextSessionId)(),
    [captureOrigin],
  );
  const leaveSettings = useCallback(() => {
    while (stack.current.at(-1)?.route.view === 'settings') stack.current.pop();
  }, []);
  const back = useCallback((valid: (route: Route) => boolean) => {
    while (stack.current.length) {
      const entry = stack.current.pop()!;
      if (!valid(entry.route)) continue;
      if (samePlace(entry, current.current, detail.current)) continue;
      pending.current = entry.detail;
      setPosition(entry.position);
      return entry.route;
    }
    return null;
  }, []);
  useEffect(() => {
    pending.current = null;
    if (!position) return;
    const controller = new AbortController();
    const stop = () => controller.abort();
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
    return stop;
  }, [position]);
  const navigation = useMemo(() => ({ remember, register }), [remember, register]);
  return { navigation, remember, captureOrigin, back, leaveSettings };
}
