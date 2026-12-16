import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { bridge } from '../../api/bridge.ts';
import styles from './Markdown.module.css';

const components: Components = {
  // A link opens in the browser, never in the app's window.
  a: ({ href, children }) => (
    <a
      href={href}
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
export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`${styles.markdown} ${className ?? ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
