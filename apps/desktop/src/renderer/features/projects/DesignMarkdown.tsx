import { Fragment, isValidElement, useEffect, useState, type ReactNode } from 'react';
import { useTokens } from '../changes/highlight.ts';
import { Markdown } from '../overview/Markdown.tsx';
import styles from './DesignWalkthrough.module.css';
import { markdownDiff } from './markdownDiff.ts';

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

export function DesignMarkdown({ text, before }: { text: string; before?: string }) {
  return (
    <Markdown
      className={styles.document}
      text={text}
      pre={DesignPre}
      comparison={before === undefined ? undefined : { before, merge: markdownDiff }}
    />
  );
}
