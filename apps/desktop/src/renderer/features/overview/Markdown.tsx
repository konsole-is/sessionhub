import ReactMarkdown, { type Components } from 'react-markdown';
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
 * Text that an agent wrote, as GitHub-flavored Markdown: headings, lists, tables, code
 * and links. Raw HTML shows as text, and images show their alt text, so an agent's text
 * never loads anything into the app.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`${styles.markdown} ${className ?? ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
