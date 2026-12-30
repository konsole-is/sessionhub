import { useId, useRef, useState, type ReactNode } from 'react';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import terminal from '../terminal/Terminal.module.css';
import { claimMove } from '../../keys/FocusZones.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import { useParts } from '../../keys/useParts.ts';
import overview from '../overview/Overview.module.css';
import styles from './ProjectColumns.module.css';

export type ProjectTab = {
  label: string;
  count?: number;
  filters?: string[];
  /** The filter that the panel opens on. All when left out. */
  initialFilter?: string;
  content: ReactNode | ((filter: string) => ReactNode);
};

const moves = { ArrowRight: 'right', ArrowLeft: 'left', ArrowDown: 'down', ArrowUp: 'up' } as const;

function TabBody({ id, active, tab }: { id: string; active: boolean; tab: ProjectTab }) {
  const [filter, choose] = useState(tab.initialFilter ?? 'All');
  const ref = useRef<HTMLDivElement>(null);
  useArrowList(ref, { items: 'button:not([aria-pressed], [aria-label])' });
  return (
    <div
      ref={ref}
      role="tabpanel"
      id={id + '-body'}
      aria-labelledby={id}
      className={terminal.sideBody}
      hidden={!active}
      tabIndex={-1}
      data-part
    >
      {tab.filters && (
        <ChipRow>
          {['All', ...tab.filters].map((label) => (
            <Chip key={label} pressed={filter === label} onClick={() => choose(label)}>
              {label}
            </Chip>
          ))}
        </ChipRow>
      )}
      {typeof tab.content === 'function' ? tab.content(filter) : tab.content}
    </div>
  );
}

export function ProjectColumns({
  tabs,
  nav,
  children,
  initialTab,
  hidden,
}: {
  tabs: ProjectTab[];
  /** The page tabs. They stand above the content, in the row of the side panel tabs. */
  nav?: ReactNode;
  children: ReactNode;
  initialTab?: string | undefined;
  hidden?: boolean;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const id = useId();
  const [selected, select] = useState(() =>
    Math.max(
      0,
      tabs.findIndex((tab) => tab.label === initialTab),
    ),
  );
  useParts(grid);
  useArrowList(bar, {
    items: '[role="tab"]',
    orientation: 'horizontal',
    onStep: (button) => select(Number(button.dataset.index)),
  });
  return (
    <div
      ref={grid}
      hidden={hidden}
      className={styles.columns}
      onKeyDown={(event) => {
        if (
          !event.shiftKey ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.defaultPrevented
        )
          return;
        const target = event.target;
        if (
          !(target instanceof HTMLElement) ||
          target.closest('input, textarea, [contenteditable]')
        )
          return;
        const move = moves[event.key as keyof typeof moves];
        if (move && claimMove(target, move)) event.preventDefault();
      }}
    >
      <div className={styles.main}>
        {nav && <div className={styles.nav}>{nav}</div>}
        <div
          className={overview.main + ' ' + styles.content}
          tabIndex={-1}
          data-part-column
          data-part
          data-main-scroller
          data-part-self
        >
          {children}
        </div>
      </div>
      <aside
        className={terminal.side + ' ' + styles.side}
        aria-label="Project context"
        data-part-column
      >
        <header className={terminal.sideBar + ' ' + styles.bar}>
          <div
            ref={bar}
            className={terminal.sideTabs}
            role="tablist"
            aria-label="Project context"
            data-part
          >
            {tabs.map(({ label, count }, index) => (
              <button
                key={label}
                type="button"
                role="tab"
                id={id + index}
                data-index={index}
                aria-controls={id + index + '-body'}
                aria-selected={selected === index}
                onClick={() => select(index)}
              >
                {label}
                {!!count && <span className={terminal.count}>{count}</span>}
              </button>
            ))}
          </div>
        </header>
        {tabs.map((tab, index) => (
          <TabBody key={tab.label} id={id + index} active={selected === index} tab={tab} />
        ))}
      </aside>
    </div>
  );
}
