import {
  Component,
  createContext,
  Fragment,
  isValidElement,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Artifact } from '@sessionhub/protocol';
import type { SectionId } from '@sessionhub/protocol/themes';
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

function goToSection(target: HTMLElement) {
  for (
    let section = target.closest('details');
    section;
    section = section.parentElement?.closest('details') ?? null
  )
    section.open = true;
  if (target.tabIndex < 0 || target.matches('a:not([href])')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'start' });
}

function followFragment(article: HTMLElement, hash: string) {
  let fragment: string;
  try {
    fragment = decodeURIComponent(hash.slice(1));
  } catch {
    return;
  }
  if (!fragment) {
    article.closest('[role="region"]')?.scrollTo?.(0, 0);
    return;
  }
  const explicit = Array.from(article.querySelectorAll<HTMLElement>('[id],[name]')).find(
    (el) =>
      el.id === 'user-content-' + fragment ||
      el.getAttribute('name') === 'user-content-' + fragment,
  );
  if (explicit) goToSection(explicit);
}

function indexHeadings(article: HTMLElement) {
  const headings = Array.from(article.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'));
  const used = new Map<string, number>();
  const prefix = 'user-content-';
  for (const node of article.querySelectorAll('[id],[name]')) {
    for (const id of [node.id, node.getAttribute('name')]) {
      if (id?.startsWith(prefix)) used.set(id.slice(prefix.length), 0);
    }
  }
  for (const heading of headings) {
    if (heading.id) continue;
    const base = (heading.textContent ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
      .replaceAll(' ', '-');
    let slug = base;
    let suffix = used.get(base) ?? 0;
    while (used.has(slug)) slug = base + '-' + ++suffix;
    heading.id = prefix + slug;
    used.set(base, suffix);
    used.set(slug, 0);
  }
  return headings;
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
  return (
    <FileReader
      section="overview"
      name={name}
      path={path}
      data={data}
      error={error}
      onClose={onClose}
    />
  );
}

/** Without `section`, the reader has the look of the section that it opens in. */
export function FileReader({
  section,
  name,
  path,
  data,
  error,
  onClose,
  children,
  scrollRef,
}: {
  section?: SectionId;
  name: string;
  path?: string;
  data: string | null | undefined;
  error: Error | null;
  onClose: () => void;
  children?: ReactNode;
  scrollRef?: RefObject<HTMLDivElement | null>;
}) {
  const localScroll = useRef<HTMLDivElement>(null);
  const scroll = scrollRef ?? localScroll;
  const article = useRef<HTMLElement>(null);
  const [sections, setSections] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    scroll.current?.focus({ preventScroll: true });
  }, [scroll]);
  useLayoutEffect(() => {
    if (article.current) setSections(indexHeadings(article.current));
  }, [data]);
  return (
    <main data-section={section} className={styles.reader} aria-label="File reader">
      <header className={styles.bar}>
        <div title={path}>{name}</div>
        {path && (
          <Button size="sm" onClick={() => void bridge().openPath(path)}>
            Open externally
          </Button>
        )}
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
          <article
            ref={article}
            onClickCapture={(event) => {
              if (!(event.target instanceof Element)) return;
              const href = event.target.closest('a')?.getAttribute('href');
              if (!href?.startsWith('#')) return;
              event.preventDefault();
              event.stopPropagation();
              followFragment(event.currentTarget, href);
            }}
          >
            {children}
            {error ? (
              <p role="alert">{error.message}</p>
            ) : data === undefined ? (
              'Loading…'
            ) : data === null ? null : !data ? (
              'This file is empty.'
            ) : /\.(md|markdown|mdx)$/i.test(name) ? (
              <MarkdownPreview text={data} />
            ) : (
              <Source text={data} path={path ?? name} />
            )}
          </article>
          {sections.length > 1 && (
            <nav aria-label="On this page">
              <strong>On this page</strong>
              {sections.map((heading, i) => (
                <button key={i} onClick={() => goToSection(heading)}>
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
