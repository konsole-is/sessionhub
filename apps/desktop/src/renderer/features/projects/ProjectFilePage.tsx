import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from '../../components/Button.tsx';
import { dialogOpen } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { NavigationContext } from '../../navigation.ts';
import { DesignMarkdown } from './DesignMarkdown.tsx';
import styles from './ProjectFilePage.module.css';

type DocumentFile = {
  path: string;
  title: string;
  note: string;
  summary?: string;
  body: string | Record<string, string>;
};

export function useDetailPage<T>() {
  const [detail, setDetail] = useState<T>();
  const source = useRef<HTMLElement | null>(null);
  const show = useCallback((value: T) => {
    source.current ??=
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDetail(value);
  }, []);
  function close() {
    setDetail(undefined);
  }
  useLayoutEffect(() => {
    if (detail || !source.current) return;
    source.current.focus({ preventScroll: true });
    source.current = null;
  }, [detail]);
  return { detail, show, close };
}

export function useFilePage() {
  const { detail, show, close } = useDetailPage<DocumentFile>();
  return { reading: detail, readFile: show, closeFile: close };
}

export function useDetailKeys(onClose?: () => void) {
  const navigation = useContext(NavigationContext);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!onClose) return;
    const close = onClose;
    function onKeyDown(event: KeyboardEvent) {
      if (
        scroll.current?.closest('[hidden]') ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        dialogOpen() ||
        (event.target instanceof HTMLElement &&
          event.target.closest('input, textarea, [contenteditable], [role="textbox"]'))
      )
        return;
      if (event.shiftKey ? navigation || event.key !== 'Backspace' : event.key !== 'Escape') return;
      event.preventDefault();
      if (!event.repeat) close();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, navigation]);
  return scroll;
}

export function ProjectFilePage({
  file,
  project,
  onClose,
  children,
}: {
  file: DocumentFile;
  project: string;
  onClose: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const scroll = useDetailKeys(onClose);
  const sections = typeof file.body === 'string' ? [] : Object.entries(file.body);
  return (
    <main className={styles.reader} aria-label="File reader">
      <header className={styles.bar}>
        <div>
          <span>{project} / </span>
          <Icon name="file" size={14} /> {file.path}
        </div>
        <Button
          size="sm"
          shortcut="Esc"
          aria-keyshortcuts="Escape Shift+Backspace"
          onClick={onClose}
        >
          <Icon name="close" size={13} /> Close file
        </Button>
      </header>
      <div className={styles.scroll} ref={scroll} tabIndex={-1} role="region" aria-labelledby={id}>
        <div className={styles.layout}>
          <article>
            <h1 id={id}>{file.title}</h1>
            <div className={styles.note}>{file.note}</div>
            {file.summary && <p>{file.summary}</p>}
            {children}
            {typeof file.body === 'string' && <DesignMarkdown text={file.body} />}
            {sections.map(([heading, text], index) => (
              <section key={heading}>
                <h2 tabIndex={-1} id={id + '-' + index}>
                  {heading}
                </h2>
                <DesignMarkdown text={text} />
              </section>
            ))}
          </article>
          {sections.length > 1 && (
            <nav aria-label="On this page">
              <strong>On this page</strong>
              {sections.map(([heading], index) => (
                <button
                  key={heading}
                  onClick={() => {
                    const target = document.getElementById(id + '-' + index);
                    target?.focus({ preventScroll: true });
                    target?.scrollIntoView({ block: 'start' });
                  }}
                >
                  {heading}
                </button>
              ))}
            </nav>
          )}
        </div>
      </div>
    </main>
  );
}
