import type { Element, Root } from 'hast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { bridge } from '../../api/bridge.ts';
import styles from './Markdown.module.css';

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize);

export function parseMarkdown(text: string) {
  return parser.parse(text);
}

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}

const withBreaks = (node: MarkdownNode): MarkdownNode[] => {
  if (node.type !== 'text' || !node.value) {
    if (node.children) node.children = node.children.flatMap(withBreaks);
    return [node];
  }
  return node.value
    .split(/\r?\n/)
    .flatMap((value, index) => [
      ...(index > 0 ? [{ type: 'break' }] : []),
      { type: 'text', value },
    ]);
};

/** Makes each line break in a text a visible one, as GitHub does in comments but not in files. */
const hardBreaks = () => (tree: MarkdownNode) => void withBreaks(tree);

const blockTags = new Set(
  'p li h1 h2 h3 h4 h5 h6 pre tr blockquote summary details div hr'.split(' '),
);

/** Marks the smallest block that holds a line of the text, or the last block before the line. */
const markLine = (line: number) => (tree: Root) => {
  let found: { block: Element; start: number; end: number } | undefined;
  const visit = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type !== 'element') continue;
      const { start, end } = child.position ?? {};
      if (
        start &&
        end &&
        start.line <= line &&
        blockTags.has(child.tagName) &&
        (!found || start.line > found.start || (start.line === found.start && end.line < found.end))
      )
        found = { block: child, start: start.line, end: end.line };
      visit(child);
    }
  };
  visit(tree);
  if (found) found.block.properties.dataLineTarget = String(line);
};

const components: Components = {
  // A link opens in the browser, never in the app's window.
  a: ({ href, id, node, children }) => (
    <a
      href={href}
      id={id}
      {...(typeof node?.properties.name === 'string' && { name: node.properties.name })}
      onClick={(event) => {
        event.preventDefault();
        if (href) void bridge().openUrl(href);
      }}
    >
      {children}
    </a>
  ),
  img: ({ alt }) => <span>{alt}</span>,
};

/**
 * Text that an agent or a GitHub user wrote, as GitHub-flavored Markdown: headings, lists,
 * tables, code and links. HTML in the text renders after the same clean-up GitHub does, so
 * a `<details>` block folds and no script, style or event handler runs. Images show their
 * alt text, so the text never loads anything into the app. `breaks` keeps the single line breaks
 * of a comment. `line` puts `data-line-target` on the block of that line.
 */
export function Markdown({
  text,
  className,
  pre,
  comparison,
  breaks = false,
  line,
}: {
  text: string;
  className?: string;
  pre?: Components['pre'];
  breaks?: boolean;
  line?: number | null;
  comparison?: { before: string; merge: (before: Root, after: Root) => void } | undefined;
}) {
  return (
    <div className={`${styles.markdown} ${className ?? ''}`}>
      <ReactMarkdown
        remarkPlugins={breaks ? [remarkGfm, hardBreaks] : [remarkGfm]}
        rehypePlugins={[
          rehypeRaw,
          rehypeSanitize,
          ...(line ? [() => markLine(line)] : []),
          ...(comparison
            ? [
                () => (tree: Root) => {
                  const previous = parser.runSync(parseMarkdown(comparison.before));
                  comparison.merge(previous, tree);
                },
              ]
            : []),
        ]}
        components={pre ? { ...components, pre } : components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
