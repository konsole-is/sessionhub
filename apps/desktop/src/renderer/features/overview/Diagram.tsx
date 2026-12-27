import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { token } from '../../styles/tokens.ts';
import { onThemeChange } from '../themes/ThemeStyles.tsx';
import { DiagramView } from './DiagramView.tsx';
import styles from './Overview.module.css';

/** The colors of a diagram in `element`, from the theme of the app. */
function diagramLook(element: Element) {
  const get = (name: `--${string}`) => token(name, element);
  return {
    background: get('--surface'),
    primaryColor: get('--surface-raised'),
    primaryTextColor: get('--text'),
    primaryBorderColor: get('--accent'),
    secondaryColor: get('--surface-hover'),
    tertiaryColor: get('--bg'),
    lineColor: get('--text-muted'),
    textColor: get('--text'),
    noteBkgColor: get('--surface-hover'),
    noteTextColor: get('--text'),
    noteBorderColor: get('--border-strong'),
    edgeLabelBackground: get('--surface'),
    titleColor: get('--text'),
    rowOdd: get('--surface'),
    rowEven: get('--surface-raised'),
    altSectionBkgColor: get('--surface'),
    gridColor: get('--border-strong'),
    activeTaskBkgColor: get('--surface-hover'),
    activeTaskBorderColor: get('--accent'),
    doneTaskBkgColor: get('--surface-hover'),
    doneTaskBorderColor: get('--done'),
    critBkgColor: get('--surface-raised'),
    critBorderColor: get('--danger'),
    todayLineColor: get('--danger'),
    vertLineColor: get('--text-muted'),
    taskTextClickableColor: get('--accent-text'),
    fontFamily: get('--font-sans'),
    useGradient: false,
    dropShadow: 'none',
  };
}

/**
 * A Mermaid diagram. When the source does not parse, the source is shown instead. `children`
 * replaces that view of the source, and also shows until the diagram is drawn.
 */
export function Diagram({ source, children }: { source: string; children?: ReactNode }) {
  const id = useId().replace(/:/g, '');
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [themes, setThemes] = useState(0);
  const place = useRef<HTMLDivElement>(null);
  const drawings = useRef(0);

  useEffect(() => onThemeChange(() => setThemes((count) => count + 1)), []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({
          startOnLoad: false,
          theme: 'base',
          securityLevel: 'strict',
          // Without this, a source that does not parse leaves an error picture on the page.
          suppressErrorRendering: true,
          themeVariables: diagramLook(place.current ?? document.documentElement),
        });
        // Mermaid first removes the element that has the id, which can be the diagram on the page.
        const result = await mermaid.render(`diagram-${id}-${drawings.current++}`, source);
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
  }, [id, source, themes]);

  return (
    <div ref={place}>
      {failed ? (
        (children ?? <pre className={styles.diagramSource}>{source}</pre>)
      ) : svg ? (
        // Mermaid sanitizes its own output under securityLevel "strict".
        <DiagramView svg={svg} />
      ) : (
        children
      )}
    </div>
  );
}
