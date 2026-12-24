import { useId, useMemo } from 'react';
import type { SessionState } from '@sessionhub/protocol';
import { sectionIds, type Place, type SectionId, type Theme } from '@sessionhub/protocol/themes';
import { Badge } from '../../components/Badge.tsx';
import { StateDot } from '../../components/StateDot.tsx';
import { themeCss } from './css.ts';
import { useDrawings } from './drawings.ts';
import styles from './ThemeSample.module.css';

const rows: Array<{ title: string; meta: string; state: SessionState; done?: boolean }> = [
  { title: 'Retry failed restores', meta: 'Working', state: 'working' },
  { title: 'Write the restore tests', meta: 'Approve the test plan?', state: 'needs_you' },
  { title: 'Fix the cache warmup', meta: 'Waiting: CI on #118', state: 'waiting' },
  { title: 'Update the README', meta: 'Idle', state: 'idle' },
  { title: 'Speed up the sync', meta: 'Done', state: 'idle', done: true },
  { title: 'Rename the keys', meta: 'Ended', state: 'ended' },
];

/** The sections that the sample shows only while they are picked, each with a title and a card. */
const pages: Partial<Record<Place, [title: string, card: string, text: string]>> = {
  git: ['Pull request #120', 'Retry failed restores', 'One check failed.'],
  reviews: ['Reviews', 'Speed up the sync', 'Two comments wait for you.'],
  projects: ['Backup service', 'Retry failed restores', 'Three of five steps are done.'],
  settings: ['Settings', 'Worktrees', 'Start each session in a worktree of its own.'],
};

const session = (row: (typeof rows)[number], index: number) => (
  <div key={row.title} className={styles.session} data-current={index === 0 || undefined}>
    <StateDot state={row.state} done={row.done} />
    <span>
      <b>{row.title}</b>
      <small>{row.meta}</small>
    </span>
  </div>
);

/** The colors of xterm.js, which a theme without terminal colors keeps. */
const xtermColors = [
  ...['#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf'],
  ...['#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec'],
];
const terminalColors = xtermColors.map((color, index) => `var(--terminal-${index}, ${color})`);
const inColor = (index: number) => ({ color: terminalColors[index] });

/**
 * A small picture of the app in a theme, whatever the theme of the page is. With `onPick`, a click
 * on a section calls it. The section `picked` always shows, with an outline.
 */
export function ThemeSample({
  theme,
  picked,
  onPick,
}: {
  theme: Theme;
  picked?: Place;
  onPick?: (section: SectionId) => void;
}) {
  const scope = useId();
  const drawings = useDrawings(theme);
  const css = useMemo(() => {
    // The attribute counts twice, so these values win over those of the page.
    const selector = `[data-theme-scope='${scope}'][data-theme-scope]`;
    // The first rule keeps the drawings of the page out.
    return `${selector} [data-section]{background:var(--ground)}\n${themeCss(theme, selector, drawings)}`;
  }, [theme, scope, drawings]);
  const mark = (id: SectionId) => ({
    'data-section': id,
    'data-picked': picked === id || undefined,
  });
  const text = picked && pages[picked];
  const page = text && (
    <div {...mark(picked as SectionId)} className={styles.page}>
      <h4>{text[0]}</h4>
      <div className={styles.card}>
        <b>{text[1]}</b>
        <p>{text[2]}</p>
        <span className={styles.badges}>
          <Badge tone="done">2 done</Badge>
          <Badge tone="attention">1 waits</Badge>
          <Badge tone="danger">1 failed</Badge>
          <Badge tone="accent">#120</Badge>
        </span>
      </div>
      <pre className={styles.code}>
        <span>git switch retry-restores</span>
      </pre>
      <span className={styles.buttons}>
        <span className={styles.button}>Cancel</span>
        <span className={`${styles.button} ${styles.primary}`}>Save</span>
      </span>
    </div>
  );
  return (
    <div
      aria-hidden="true"
      data-theme-scope={scope}
      className={`${styles.sample} ${onPick ? styles.pickable : ''}`}
      onClick={(event) => {
        const section = (event.target as Element).closest<HTMLElement>('[data-section]')?.dataset
          .section as SectionId | undefined;
        if (section && sectionIds.includes(section)) onPick?.(section);
      }}
    >
      <style>{css}</style>
      <div {...mark('title-bar')} className={styles.titleBar}>
        sessionhub
      </div>
      <div className={styles.body}>
        <div {...mark('sidebar')} className={styles.sidebar}>
          <div className={styles.launch}>
            New session <kbd>Ctrl Space</kbd>
          </div>
          <div className={styles.group}>Sessions</div>
          {rows.map(session)}
        </div>
        {page && picked !== 'git' ? (
          page
        ) : (
          <div {...mark('session')} className={styles.session0}>
            <div className={styles.head}>Retry failed restores</div>
            <div className={styles.tabs}>
              <span data-on={!page || undefined}>Terminal</span>
              <span>Overview</span>
              <span>Changes</span>
              <span data-on={page ? true : undefined}>Git</span>
            </div>
            {page ?? (
              <div className={styles.split}>
                <div {...mark('terminals')} className={styles.terminal}>
                  <div>
                    <i style={inColor(10)}>$</i> make test
                  </div>
                  <div>
                    <i style={inColor(2)}>✓</i> retries after a timeout
                  </div>
                  <div>
                    <i style={inColor(2)}>✓</i>{' '}
                    <span className={styles.selected}>stops on a full disk</span>
                  </div>
                  <div>
                    <i style={inColor(1)}>✗</i> cancels a retry
                  </div>
                  <div>
                    <i style={inColor(3)}>1 failed</i>, <i style={inColor(2)}>41 passed</i>
                  </div>
                  <div>
                    <i style={inColor(5)}>●</i> I will fix the <i style={inColor(6)}>cancel</i>{' '}
                    case.
                  </div>
                  <div className={styles.cursor} />
                  <div className={styles.palette}>
                    {terminalColors.map((background) => (
                      <span key={background} style={{ background }} />
                    ))}
                  </div>
                </div>
                <div className={styles.side}>
                  <div {...mark('overview')} className={styles.pane}>
                    <div className={styles.card}>
                      <b>Retry failed restores</b>
                      <p>A restore now tries again after a timeout.</p>
                      <span className={styles.badges}>
                        <Badge tone="done">2 done</Badge>
                        <Badge tone="attention">1 waits</Badge>
                        <Badge tone="accent">#120</Badge>
                      </span>
                    </div>
                  </div>
                  <div {...mark('changes')} className={styles.pane}>
                    <pre className={styles.code}>
                      <span>
                        <i data-k="comment">// Try again, but not forever.</i>
                      </span>
                      <span data-line="del">
                        <i data-k="keyword">return</i> <i data-k="function">restore</i>
                        <i data-k="punctuation">(</i>
                        <i data-k="variable">job</i>
                        <i data-k="punctuation">)</i>
                      </span>
                      <span data-line="add">
                        <i data-k="keyword">return</i> <i data-k="function">retry</i>
                        <i data-k="punctuation">(</i>
                        <i data-k="variable">job</i>
                        <i data-k="punctuation">, </i>
                        <i data-k="number">3</i>
                        <i data-k="punctuation">, </i>
                        <i data-k="string">'timeout'</i>
                        <i data-k="punctuation">)</i>
                      </span>
                    </pre>
                  </div>
                  {picked === 'floating-panel' ? (
                    <div {...mark('floating-panel')} className={styles.panel}>
                      {rows.slice(0, 3).map(session)}
                    </div>
                  ) : (
                    <div {...mark('dialogs')} className={styles.dialog}>
                      <b>Merge #120?</b>
                      <span className={styles.buttons}>
                        <span className={styles.button}>Cancel</span>
                        <span className={`${styles.button} ${styles.primary}`}>Merge</span>
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
