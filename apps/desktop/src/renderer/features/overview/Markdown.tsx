import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { bridge } from '../../api/bridge.ts';
import styles from './Markdown.module.css';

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
 * alt text, so the text never loads anything into the app.
 */
export function Markdown({
  text,
  className,
  pre,
}: {
  text: string;
  className?: string;
  pre?: Components['pre'];
}) {
  return (
    <div className={`${styles.markdown} ${className ?? ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={pre ? { ...components, pre } : components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
