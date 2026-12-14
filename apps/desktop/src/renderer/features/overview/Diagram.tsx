import { useEffect, useId, useState } from 'react';
import { token } from '../../styles/tokens.ts';
import styles from './Overview.module.css';

/** A Mermaid diagram. When the source does not parse, the source is shown instead. */
export function Diagram({ source }: { source: string }) {
  const id = useId().replace(/:/g, '');
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({
          startOnLoad: false,
          theme: 'dark',
          securityLevel: 'strict',
          fontFamily: token('--font-sans'),
        });
        const result = await mermaid.render(`diagram-${id}`, source);
        if (!cancelled) {
          setSvg(result.svg);
          setFailed(false);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, source]);

  if (failed) return <pre className={styles.diagramSource}>{source}</pre>;
  // Mermaid sanitizes its own output under securityLevel "strict".
  return svg ? <div className={styles.diagram} dangerouslySetInnerHTML={{ __html: svg }} /> : null;
}
