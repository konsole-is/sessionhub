import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAction } from '../../api/useAction.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { basename } from '../../components/format.ts';
import { Icon } from '../../components/Icon.tsx';
import { menuStep } from '../../components/menuKeys.ts';
import { SharedFileContext } from '../overview/FilePage.tsx';
import {
  fileChoices,
  findFile,
  fullPath,
  locateFile,
  type FileChoice,
  type FileLink,
  type ReadableFile,
} from './linked-file.ts';
import styles from './FileMenu.module.css';

/** A place in the window, in pixels from its top left corner. */
export interface Point {
  x: number;
  y: number;
}

export interface FileMenuActions {
  /** Asks where to open a file. `readable` is what the reader opens, when that is not the path. */
  show: (file: FileLink, at: Point, readable?: ReadableFile, onChosen?: () => void) => void;
  /** As `show`, for a file that is still being looked up. Null shows no menu. */
  showFound: (file: Promise<FileLink | null>, at: Point) => Promise<void>;
  /** As `show`, for a path that can be missing. The reader then says that the file is missing. */
  showPath: (file: ReadableFile, at: Point, onChosen?: () => void) => Promise<void>;
  /** Reads a file that no folder of the session holds, and calls `inside` for any other path. */
  readOutside: (path: string, inside: () => void) => Promise<void>;
}

/** Null where no session is open, such as on the page of a project. */
export const FileMenuContext = createContext<FileMenuActions | null>(null);

/** Where a menu opens for a click: at the pointer, or under the link for a click by keyboard. */
export function clickPoint(event: MouseEvent<HTMLElement>): Point {
  if (event.detail > 0) return { x: event.clientX, y: event.clientY };
  const box = event.currentTarget.getBoundingClientRect();
  return { x: box.left, y: box.bottom };
}

interface OpenMenu {
  file: FileLink;
  at: Point;
  readable: ReadableFile;
  onChosen: (() => void) | undefined;
}

const modifierKeys = new Set(['Control', 'Meta', 'Shift', 'Alt']);

export function FileMenuProvider({
  sessionId,
  onShowChanges,
  children,
}: {
  sessionId: string | null;
  /** Opens the Changes tab of the session at a file. */
  onShowChanges: (path: string, line?: number) => void;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const reader = useContext(SharedFileContext);
  const openReader = reader?.open;
  const reading = reader?.file;
  const [menu, setMenu] = useState<(OpenMenu & { sessionId: string }) | null>(null);
  // An answer about a path must not open a menu over what the owner went to since.
  const asked = useRef(0);
  useEffect(
    () => () => {
      asked.current++;
      setMenu(null);
    },
    [sessionId, reading],
  );
  useEffect(() => {
    const moveOn = (event: Event) => {
      // The link key repeats while the owner holds it after the click.
      if (event instanceof window.KeyboardEvent && modifierKeys.has(event.key)) return;
      asked.current++;
    };
    window.addEventListener('pointerdown', moveOn, true);
    window.addEventListener('keydown', moveOn, true);
    return () => {
      window.removeEventListener('pointerdown', moveOn, true);
      window.removeEventListener('keydown', moveOn, true);
    };
  }, []);

  const actions = useMemo<FileMenuActions | null>(() => {
    if (!sessionId || !openReader) return null;
    const show: FileMenuActions['show'] = (file, at, readable, onChosen) => {
      asked.current++;
      setMenu({
        sessionId,
        file,
        at,
        readable: readable ?? { path: fullPath(file), line: file.line },
        onChosen,
      });
    };
    const latest = async <T,>(answer: Promise<T>) => {
      const ask = ++asked.current;
      const file = await answer;
      return ask === asked.current ? { file } : null;
    };
    return {
      show,
      async showFound(file, at) {
        const found = await latest(file);
        if (found?.file) show(found.file, at);
      },
      async showPath(readable, at, onChosen) {
        const found = await latest(
          findFile(client, sessionId, readable.path!, 'line' in readable ? readable.line : null),
        );
        if (!found) return;
        if (found.file) return show(found.file, at, readable, onChosen);
        onChosen?.();
        // The daemon can refuse a path on another share, which the desktop must not open either.
        openReader(readable, true);
      },
      async readOutside(path, inside) {
        const found = await latest(locateFile(sessionId, path));
        if (!found) return;
        if (found.file?.outside) openReader({ path: fullPath(found.file), line: null });
        else inside();
      },
    };
  }, [client, openReader, sessionId]);
  const close = useCallback(() => setMenu(null), []);

  return (
    <FileMenuContext value={actions}>
      {children}
      {menu && openReader && menu.sessionId === sessionId && (
        <FileMenu
          key={`${fullPath(menu.file)}:${menu.at.x}:${menu.at.y}`}
          title={basename(fullPath(menu.file))}
          at={menu.at}
          choices={fileChoices(menu.file, {
            sessionId,
            read: () => openReader(menu.readable, true),
            showChanges: onShowChanges,
          })}
          onChosen={menu.onChosen}
          onClose={close}
        />
      )}
    </FileMenuContext>
  );
}

/**
 * The places where a file can open, as a menu at `at`. It opens with the focus on the first
 * entry. Up, Down, Home and End move, Enter chooses, and Escape closes it. Then the control
 * that had the focus gets it back. A choice that fails keeps the menu open with the reason.
 */
export function FileMenu({
  title,
  at,
  choices,
  onChosen,
  onClose,
}: {
  title: string;
  at: Point;
  choices: FileChoice[];
  onChosen?: (() => void) | undefined;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const action = useAction();
  const entries = () => [
    ...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
  ];

  useLayoutEffect(() => {
    const popup = menu.current!;
    popup.style.left = `${Math.max(0, Math.min(at.x, window.innerWidth - popup.offsetWidth))}px`;
    popup.style.top = `${Math.max(0, Math.min(at.y, window.innerHeight - popup.offsetHeight))}px`;
  }, [at, action.error]);
  useEffect(() => {
    opener.current ??= document.activeElement as HTMLElement | null;
    entries()[0]?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [onClose]);

  const close = () => {
    onClose();
    opener.current?.focus();
  };
  const choose = async (choice: FileChoice) => {
    if (action.busy) return;
    // The app itself goes to these two, and the way back starts at the control with the focus.
    if (choice.id === 'read' || choice.id === 'changes') {
      close();
      onChosen?.();
      void choice.run();
      return;
    }
    if (!(await action.run(async () => choice.run()))) return;
    onChosen?.();
    // The owner can close this menu while the app starts, and open the menu of another file.
    if (!menu.current) return;
    // The owner can click elsewhere while the app starts, and keeps the focus there.
    if (menu.current.contains(document.activeElement)) close();
    else onClose();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const next = menuStep(event.key, entries(), document.activeElement as HTMLElement);
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  return (
    <div
      ref={menu}
      role="menu"
      aria-label={`Open ${title}`}
      data-section="dialogs"
      className={styles.menu}
      onKeyDown={onKeyDown}
    >
      <span className={styles.title} aria-hidden="true">
        {title}
      </span>
      {choices.map((choice) => (
        <button
          key={choice.id}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={styles.item}
          aria-disabled={action.busy || undefined}
          onClick={() => void choose(choice)}
        >
          <Icon name={choice.icon} size={14} /> {choice.label}
        </button>
      ))}
      <ErrorText error={action.error} />
    </div>
  );
}
