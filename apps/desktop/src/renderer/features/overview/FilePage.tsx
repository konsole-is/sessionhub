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
import type { Element as MarkdownElement } from 'hast';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SectionId } from '@sessionhub/protocol/themes';
import { bridge, request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { basename } from '../../components/format.ts';
import { useTokens } from '../changes/highlight.ts';
import {
  fileChoices,
  findFile,
  fullPath,
  isMarkdownFile,
  type ReadableFile,
} from '../files/linked-file.ts';
import { Markdown } from './Markdown.tsx';
import styles from './FilePage.module.css';

export const SharedFileContext = createContext<{
  /** Pictures and documents go to the desktop viewer, except with `inReader`. */
  open: (file: ReadableFile, inReader?: boolean) => void;
  file: ReadableFile | null;
  source: Element | null;
} | null>(null);

async function loadContent(sessionId: string, file: ReadableFile) {
  if ('savedCopy' in file && file.savedCopy)
    return (await request('artifacts.readCopy', { sessionId: file.sessionId, id: file.id }))
      .content;
  const [location] = await request('files.locate', {
    sessionId,
    paths: [file.path!],
    outside: true,
  });
  if (!location) throw new Error('File unavailable. It may have moved.');
  const { root, path, outside } = location;
  const { content } = outside
    ? await request('files.readOutside', { sessionId, path: fullPath(location) })
    : await request('files.read', { sessionId, root, path, requireUtf8: true });
  return content;
}
async function readSharedFile(sessionId: string, file: ReadableFile) {
  const content = await loadContent(sessionId, file);
  if (content.length > 512000) throw new Error('This file is too large to preview.');
  if (content.includes('\0')) throw new Error('Preview requires a UTF-8 text file.');
  return content;
}

function Source({ text, path, line }: { text: string; path: string; line?: number | null }) {
  const tokens = useTokens(text, path);
  const code = tokens
    ? tokens.map((parts) =>
        parts.map((token, j) => (
          <span key={j} style={{ color: token.color }}>
            {token.content}
          </span>
        )),
      )
    : line
      ? text.split('\n')
      : null;
  return (
    <pre>
      <code>
        {code
          ? code.map((content, i) => (
              <Fragment key={i}>
                {i > 0 && '\n'}
                {i + 1 === line ? <span data-line-target={line}>{content}</span> : content}
              </Fragment>
            ))
          : text}
      </code>
    </pre>
  );
}

/** The line of a code block that holds a line of the document. A fence counts as the line next to it. */
function lineInBlock(
  line: number,
  code: string,
  { start, end }: NonNullable<MarkdownElement['position']>,
) {
  const lines = code.split('\n').length;
  const fenced = end.line - start.line + 1 > lines;
  return Math.min(lines, Math.max(1, line - start.line + (fenced ? 0 : 1)));
}

function CodeBlock({
  children,
  node,
  'data-line-target': marked,
}: {
  children?: ReactNode;
  node?: MarkdownElement | undefined;
  'data-line-target'?: string;
}) {
  if (
    !isValidElement<{ children?: ReactNode; className?: string }>(children) ||
    children.type !== 'code' ||
    typeof children.props.children !== 'string'
  )
    return <pre data-line-target={marked}>{children}</pre>;
  const language = children.props.className?.match(/\blanguage-([\w+-]+)/)?.[1] ?? '';
  const extensions: Record<string, string> = {
    typescript: 'ts',
    javascript: 'js',
    python: 'py',
    rust: 'rs',
    ruby: 'rb',
    shell: 'sh',
  };
  const text = children.props.children.replace(/\n$/, '');
  return (
    <Source
      text={text}
      line={marked && node?.position ? lineInBlock(Number(marked), text, node.position) : null}
      path={'example.' + (extensions[language] ?? language)}
    />
  );
}

class MarkdownPreview extends Component<
  { text: string; line: number | null },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (
      <pre>{this.props.text}</pre>
    ) : (
      <Markdown text={this.props.text} line={this.props.line} pre={CodeBlock} />
    );
  }
}

function unfold(target: Element) {
  for (
    let section = target.closest('details');
    section;
    section = section.parentElement?.closest('details') ?? null
  )
    section.open = true;
}

function goToSection(target: HTMLElement) {
  unfold(target);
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

/** Buttons for the other places where the file can open. */
function FileActions({
  sessionId,
  path,
  line,
  onShowChanges,
}: {
  sessionId: string;
  path: string;
  line: number | null;
  onShowChanges: (path: string, line?: number) => void;
}) {
  const client = useQueryClient();
  const action = useAction();
  const { data: file } = useQuery({
    queryKey: ['file-link', sessionId, path, line],
    queryFn: () => findFile(client, sessionId, path, line),
    gcTime: 0,
  });
  if (file === undefined) return null;
  if (file === null) return <OpenExternally path={path} />;
  return (
    <div className={styles.actions}>
      {fileChoices(file, { sessionId, showChanges: onShowChanges }).map((choice) => (
        <Button
          key={choice.id}
          size="sm"
          variant={choice.id === 'browser' ? 'primary' : 'default'}
          aria-disabled={action.busy}
          onClick={() => void action.run(async () => choice.run())}
        >
          <Icon name={choice.icon} size={13} /> {choice.label}
        </Button>
      ))}
      <ErrorText error={action.error} />
    </div>
  );
}

function OpenExternally({ path }: { path: string }) {
  return (
    <Button size="sm" onClick={() => void bridge().openPath(path)}>
      Open externally
    </Button>
  );
}

export function FilePage({
  file,
  sessionId,
  onShowChanges,
  onClose,
}: {
  file: ReadableFile;
  sessionId: string;
  /** Opens the Changes tab at the file, in place of the reader. */
  onShowChanges: (path: string, line?: number) => void;
  onClose: () => void;
}) {
  const path = file.path!;
  const artifact = 'id' in file ? file : null;
  const line = 'line' in file ? file.line : null;
  const name = artifact?.savedCopy ? artifact.title : basename(path);
  const { data, error } = useQuery({
    queryKey: ['shared-file', sessionId, artifact?.id ?? null, path],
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
      line={line}
      showPath
      data={data}
      error={error}
      onClose={onClose}
      actions={
        <FileActions
          key={path}
          sessionId={sessionId}
          path={path}
          line={line}
          onShowChanges={onShowChanges}
        />
      }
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
  line,
  showPath = false,
  actions,
}: {
  section?: SectionId;
  name: string;
  path?: string;
  data: string | null | undefined;
  error: Error | null;
  onClose: () => void;
  children?: ReactNode;
  scrollRef?: RefObject<HTMLDivElement | null>;
  /** The line of the file to scroll to. */
  line?: number | null;
  /** Shows the path under the name, for a file that can be anywhere on the computer. */
  showPath?: boolean;
  /** Replaces the button that opens the file outside the app. */
  actions?: ReactNode;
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
  useLayoutEffect(() => {
    const target = article.current?.querySelector('[data-line-target]');
    if (!target) return;
    unfold(target);
    target.scrollIntoView?.({ block: 'center' });
    // The list of sections can move the text down.
  }, [data, line, sections]);
  return (
    <main data-section={section} className={styles.reader} aria-label="File reader">
      <header className={styles.bar}>
        <div title={path} className={styles.name}>
          {name}
          {showPath && <div className={styles.path}>{path}</div>}
        </div>
        {actions ?? (path && <OpenExternally path={path} />)}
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
            ) : isMarkdownFile(name) ? (
              <MarkdownPreview text={data} line={line ?? null} />
            ) : (
              <Source text={data} path={path ?? name} line={line ?? null} />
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
