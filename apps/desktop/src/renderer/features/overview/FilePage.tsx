import {
  Component,
  createContext,
  Fragment,
  isValidElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Artifact } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { Button } from '../../components/Button.tsx';
import { basename } from '../../components/format.ts';
import { useTokens } from '../changes/highlight.ts';
import { Markdown } from './Markdown.tsx';
import styles from './FilePage.module.css';

export const SharedFileContext = createContext<{
  open: (file: Artifact) => void;
  file: Artifact | null;
  source: Element | null;
} | null>(null);

async function loadContent(sessionId: string, file: Artifact) {
  if (file.savedCopy)
    return (await request('artifacts.readCopy', { sessionId: file.sessionId, id: file.id }))
      .content;
  const [location] = await request('files.locate', { sessionId, paths: [file.path!] });
  if (!location)
    throw new Error('File unavailable. It may have moved or be outside the session folders.');
  const { content } = await request('files.read', { sessionId, ...location, requireUtf8: true });
  return content;
}
async function readSharedFile(sessionId: string, file: Artifact) {
  const content = await loadContent(sessionId, file);
  if (content.length > 512000) throw new Error('This file is too large to preview.');
  if (content.includes('\0')) throw new Error('Preview requires a UTF-8 text file.');
  return content;
}

function Source({ text, path }: { text: string; path: string }) {
  const tokens = useTokens(text, path);
  return (
    <pre>
      <code>
        {tokens
          ? tokens.map((line, i) => (
              <Fragment key={i}>
                {i > 0 && '\n'}
                {line.map((token, j) => (
                  <span key={j} style={{ color: token.color }}>
                    {token.content}
                  </span>
                ))}
              </Fragment>
            ))
          : text}
      </code>
    </pre>
  );
}

function CodeBlock({ children }: { children?: ReactNode }) {
  if (
    !isValidElement<{ children?: ReactNode; className?: string }>(children) ||
    children.type !== 'code' ||
    typeof children.props.children !== 'string'
  )
    return <pre>{children}</pre>;
  const language = children.props.className?.match(/\blanguage-([\w+-]+)/)?.[1] ?? '';
  const extensions: Record<string, string> = {
    typescript: 'ts',
    javascript: 'js',
    python: 'py',
    rust: 'rs',
    ruby: 'rb',
    shell: 'sh',
  };
  return (
    <Source
      text={children.props.children.replace(/\n$/, '')}
      path={'example.' + (extensions[language] ?? language)}
    />
  );
}

class MarkdownPreview extends Component<{ text: string }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (
      <pre>{this.props.text}</pre>
    ) : (
      <Markdown text={this.props.text} pre={CodeBlock} />
    );
  }
}

export function FilePage({
  file,
  sessionId,
  onClose,
}: {
  file: Artifact;
  sessionId: string;
  onClose: () => void;
}) {
  const path = file.path!;
  const name = file.savedCopy ? file.title : basename(path);
  const { data, error } = useQuery({
    queryKey: ['shared-file', sessionId, file.id, path],
    queryFn: () => readSharedFile(sessionId, file),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  });
  const scroll = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const [sections, setSections] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    scroll.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const headings = article.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6');
    if (headings) setSections(Array.from(headings));
  }, [data]);
  return (
    <main className={styles.reader} aria-label="File reader">
      <header className={styles.bar}>
        <div title={path}>{name}</div>
        <Button size="sm" onClick={() => void bridge().openPath(path)}>
          Open externally
        </Button>
        <Button
          size="sm"
          shortcut="Esc"
          aria-keyshortcuts="Escape Shift+Backspace"
          onClick={onClose}
        >
          Close file
        </Button>
      </header>
      <div className={styles.scroll} ref={scroll} tabIndex={-1} role="region" aria-label={name}>
        <div className={styles.layout}>
          <article ref={article}>
            {error ? (
              <p role="alert">{error.message}</p>
            ) : data === undefined ? (
              'Loading…'
            ) : !data ? (
              'This file is empty.'
            ) : /\.(md|markdown|mdx)$/i.test(name) ? (
              <MarkdownPreview text={data} />
            ) : (
              <Source text={data} path={path} />
            )}
          </article>
          {sections.length > 1 && (
            <nav aria-label="On this page">
              <strong>On this page</strong>
              {sections.map((heading, i) => (
                <button
                  key={i}
                  onClick={() => {
                    for (
                      let section = heading.closest('details');
                      section;
                      section = section.parentElement?.closest('details') ?? null
                    )
                      section.open = true;
                    heading.tabIndex = -1;
                    heading.focus({ preventScroll: true });
                    heading.scrollIntoView?.({ block: 'start' });
                  }}
                >
                  {heading.textContent}
                </button>
              ))}
            </nav>
          )}
        </div>
      </div>
    </main>
  );
}
