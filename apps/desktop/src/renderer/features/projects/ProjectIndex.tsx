import { useLayoutEffect, useRef, useState } from 'react';
import { projectWideSectionIds } from '@sessionhub/protocol';
import { useArrowList } from '../../keys/useArrowList.ts';
import { useStoredWidth, WidthResizer } from '../../components/WidthResizer.tsx';
import git from '../git/Git.module.css';
import { DecisionTag, type ProjectContext } from './ProjectLinks.tsx';
import styles from './ProjectView.module.css';

const bounds = { min: 180, max: 480, default: 260 };

export function ProjectIndex({
  tab,
  context,
  selected,
}: {
  tab: 'Design' | 'Decisions';
  context: ProjectContext;
  selected: string | undefined;
}) {
  const [width, setWidth] = useStoredWidth('sessionhub.projectListWidth', bounds);
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const rows = useRef<HTMLDivElement>(null);
  useArrowList(rows, { items: 'button', onStep: (row) => row.click() });
  useLayoutEffect(() => {
    rows.current?.querySelector('[aria-current=true]')?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);
  const { design } = context;
  const shared = projectWideSectionIds(design.decisions);
  const entries =
    tab === 'Design'
      ? design.sections.map((s) => ({
          id: s.id,
          title: s.title,
          group: s.global || shared.has(s.id) ? 'Project-wide' : 'Sections',
          detail: 'v' + s.revision,
          tag: null,
          select: () => context.openSection(s.id),
        }))
      : design.decisions.toReversed().map((d) => ({
          id: d.id,
          title: d.proposal.title,
          group: { pending: 'Pending', accepted: 'Accepted', rejected: 'Rejected' }[d.status],
          detail: (d.kind === 'correction' ? 'Correction ' : '') + d.id,
          tag: <DecisionTag decision={d} context={context} />,
          select: () => context.openDecision(d),
        }));
  const groups = Map.groupBy(
    entries.filter((e) => (e.title + ' ' + e.detail).toLowerCase().includes(query)),
    (e) => e.group,
  );
  const order =
    tab === 'Design' ? ['Project-wide', 'Sections'] : ['Pending', 'Accepted', 'Rejected'];
  const label = tab === 'Design' ? 'Design sections' : 'Decisions';
  return (
    <>
      <nav
        data-list-scroller
        className={git.list + ' ' + styles.index}
        aria-label={label}
        data-part-column
        style={{ width }}
      >
        <input
          type="search"
          data-part
          aria-label={'Search ' + label.toLowerCase()}
          placeholder={'Search ' + label.toLowerCase()}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {groups.size === 0 && (
          <p className={git.muted}>{query ? 'No matches.' : 'No items yet.'}</p>
        )}
        <div ref={rows} className={git.groups} data-part>
          {order.map((group) => {
            const list = groups.get(group);
            if (!list) return null;
            return (
              <section key={group}>
                <div className={git.groupHead}>
                  <h2 className={git.groupTitle}>{group}</h2>
                  <span className={git.groupCount}>{list.length}</span>
                </div>
                <ul className={git.rows}>
                  {list.map((e) => (
                    <li key={e.id}>
                      <button
                        type="button"
                        className={git.row}
                        aria-current={e.id === selected}
                        onClick={e.select}
                      >
                        {tab === 'Decisions' && <span className={git.number}>{e.detail}</span>}
                        <span className={styles.indexTitle}>{e.title}</span>
                        {e.tag}
                        {tab === 'Design' && <span className={git.number}>{e.detail}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </nav>
      <WidthResizer
        label={label + ' list width'}
        width={width}
        bounds={bounds}
        onWidth={setWidth}
      />
    </>
  );
}
