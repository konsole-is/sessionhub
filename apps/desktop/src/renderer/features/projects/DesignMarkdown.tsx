import {
  Component,
  Fragment,
  memo,
  isValidElement,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { useTokens } from '../changes/highlight.ts';
import { Markdown } from '../overview/Markdown.tsx';
import styles from './DesignWalkthrough.module.css';
import { markdownDiff } from './markdownDiff.ts';
import { diffLines, needsSource } from './reviewDiff.ts';
import review from './ProjectReview.module.css';

const extensions = new Map([
  ['typescript', 'ts'],
  ['javascript', 'js'],
  ['python', 'py'],
  ['rust', 'rs'],
  ['ruby', 'rb'],
  ['shell', 'sh'],
  ['markdown', 'md'],
]);

function CodeBlock({ source, language }: { source: string; language: string }) {
  const tokens = useTokens(source, 'example.' + (extensions.get(language) ?? language));
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(source);
      setFeedback('Copied');
    } catch {
      setFeedback('Copy failed');
    }
  }

  return (
    <div className={styles.snippet}>
      <div className={styles.snippetHeader}>
        <span>{language || 'Text'}</span>
        <button type="button" onClick={copy} aria-live="polite">
          {feedback || 'Copy'}
        </button>
      </div>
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
            : source}
        </code>
      </pre>
    </div>
  );
}

function DesignPre({ children }: { children?: ReactNode }) {
  if (
    !isValidElement<{ children?: ReactNode; className?: string }>(children) ||
    children.type !== 'code' ||
    typeof children.props.children !== 'string'
  ) {
    return <pre>{children}</pre>;
  }
  const language =
    children.props.className?.match(/\blanguage-([\w+-]+)/)?.[1]?.toLowerCase() ?? '';
  return <CodeBlock source={children.props.children.replace(/\n$/, '')} language={language} />;
}

class MarkdownBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function DesignMarkdown({ text }: { text: string }) {
  return (
    <MarkdownBoundary key={text} fallback={<pre className={styles.plainText}>{text}</pre>}>
      <Markdown className={styles.document} text={text} pre={DesignPre} />
    </MarkdownBoundary>
  );
}

type Comparison = { before: string; after: string };

function SourceDiff({ before, after }: Comparison) {
  return (
    <pre className={review.code}>
      {diffLines(before, after).map((text, i) => (
        <span key={i} data-sign={text[0]}>
          {text}
          {'\n'}
        </span>
      ))}
    </pre>
  );
}

function ComparisonView({ before, after }: Comparison) {
  const [source, setSource] = useState(
    () => before !== after && (needsSource(before) || needsSource(after)),
  );
  return (
    <>
      <button className={review.link} type="button" onClick={() => setSource(!source)}>
        {source ? 'Show rendered changes' : 'Show source diff'}
      </button>
      {source ? (
        <SourceDiff before={before} after={after} />
      ) : (
        <Markdown
          className={styles.document}
          text={after}
          pre={DesignPre}
          comparison={{ before, merge: markdownDiff }}
        />
      )}
    </>
  );
}

export const Diff = memo(function Diff({ before, after }: Comparison) {
  return (
    <div className={review.diff}>
      <MarkdownBoundary
        key={JSON.stringify([before, after])}
        fallback={
          <>
            <small>Preview unavailable. Showing the source diff.</small>
            <SourceDiff before={before} after={after} />
          </>
        }
      >
        <ComparisonView before={before} after={after} />
      </MarkdownBoundary>
    </div>
  );
});
