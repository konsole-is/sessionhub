import type { Meta, StoryObj } from '@storybook/react-vite';
import { useLayoutEffect, useRef, useState } from 'react';
import { defaultConfig, PROJECT_CHANGED_NOTE, type HostItem } from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Sidebar } from '../sidebar/Sidebar.tsx';
import { groupSessions } from '../sidebar/grouping.ts';
import { Overview as SessionOverview } from '../overview/Overview.tsx';
import { Phases, PhaseItemRow, itemCount } from '../overview/Phases.tsx';
import phase from '../overview/Overview.module.css';
import { useArrowList } from '../../keys/useArrowList.ts';
import { ProjectRepositories, ProjectSessionLink } from './ProjectRepositories.tsx';
import { useDetailPage } from './ProjectFilePage.tsx';
import { ProjectGitPage } from './ProjectGitPage.tsx';
import { gitExample } from './projectGitData.ts';
import { storyProject } from './storyData.ts';
import {
  agents,
  tasks,
  sessionReport,
  isMine,
  type Task,
  decisions,
  news,
  proposal,
  sessions,
  type Choice,
  type Announcement,
} from './projectDiscussionData.ts';
import styles from './ProjectDiscussion.module.css';
import {
  DecisionDiscussion,
  useDiscussions,
  type Verdict,
  type DiscussionState,
} from './DecisionDiscussion.tsx';

const tabs = ['Overview', 'Decisions', 'Announcements'] as const;
type Tab = (typeof tabs)[number];
type Action =
  'Propose a decision' | 'Propose a replacement' | 'Reject with reason' | 'Turn into a decision';
interface PreviewProps {
  start: Tab;
  selected?: number;
  discussion?: boolean;
  askAgent?: boolean;
  action?: Action;
  empty?: boolean;
  sessionId?: string;
  expandAll?: boolean;
}
const number = (id: number) => String(id).padStart(3, '0');
const tones = {
  Proposed: 'attention',
  Accepted: 'done',
  Rejected: 'danger',
  Replaced: 'neutral',
} as const;
const { project, repositories } = storyProject;
const exportItems = [
  gitExample({
    repository: 'sessionhub',
    kind: 'pr',
    number: 170,
    title: 'Export sessions as JSON',
    body: 'Include phases and ordered steps in each export.',
    draft: true,
    ownerSessionId: 'Export API',
  }),
  gitExample({
    repository: 'sessionhub',
    kind: 'pr',
    number: 171,
    title: 'Add the export command',
    body: 'Write an export to standard output or to a file.',
    ownerSessionId: 'Export command',
    login: 'sam',
  }),
  gitExample({
    repository: 'sessionhub-site',
    kind: 'pr',
    number: 24,
    title: 'Document session exports',
    body: 'Include a complete example once #170 lands.',
    draft: true,
    ownerSessionId: 'Export docs',
    login: 'sam',
  }),
];

const exportReasons = new Map([
  [
    exportItems.find((item) => item.number === 170)!.url,
    'The export format is still under review.',
  ],
  [exportItems.find((item) => item.number === 24)!.url, 'Waiting for sessionhub#170 to merge'],
]);

function Filters({
  options,
  value,
  onChange,
}: {
  options: string[];
  value: string;
  onChange: (name: string) => void;
}) {
  return (
    <div className={styles.filters}>
      {options.map((label) => (
        <button key={label} aria-pressed={value === label} onClick={() => onChange(label)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Preview({
  start,
  selected = 7,
  discussion,
  askAgent,
  action,
  empty,
  sessionId,
  expandAll,
}: PreviewProps) {
  const git = useDetailPage<HostItem>();
  const [tab, setTab] = useState(start);
  const [session, setSession] = useState(sessionId);
  const [items, setItems] = useState(
    empty ? [] : selected === 0 ? [proposal, ...decisions] : decisions,
  );
  const [posts, setPosts] = useState(empty ? [] : news);
  const [picked, pick] = useState(selected);
  const [query, search] = useState('');
  const [filter, setFilter] = useState('All');
  const [dialog, open] = useState(action);
  const threads = useDiscussions();
  const [notice, setNotice] = useState('');
  const [plan, setPlan] = useState(tasks);
  const [expanded, setExpanded] = useState<string[]>(
    expandAll ? groups.map((group) => group.key) : ['build'],
  );
  const pending = items.filter((item) => item.status === 'Proposed');
  const visible = items.filter(
    (item) =>
      (filter === 'All' ||
        filter === item.status ||
        (filter === 'Rejected or replaced' && ['Rejected', 'Replaced'].includes(item.status))) &&
      [
        item.id ? number(item.id) : 'Proposal',
        item.title,
        item.by,
        item.context,
        item.decision,
        item.consequences,
        item.options,
        item.reason,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const current = visible.find((item) => item.id === picked) ?? visible[0];
  function navigate(next: Tab, id?: number) {
    setSession(undefined);
    setTab(next);
    setNotice('');
    if (id !== undefined) {
      pick(id);
      setFilter('All');
      search('');
    }
  }
  function resolve(choice: Choice, verdict: Verdict, reason?: string) {
    const accepted = verdict === 'Accepted';
    if (accepted && choice.diff) {
      const updated = [...plan];
      for (const line of choice.diff) {
        const [title, holder] = line.slice(2).split(' · ');
        if (!title) continue;
        const index = updated.findIndex((step) => step.title === title);
        if (line.startsWith('−') && index >= 0) updated.splice(index, 1);
        if (line.startsWith('+'))
          updated.push({
            title,
            state: 'next',
            holder: holder ?? choice.holder,
            group: holder ? 'ship' : 'build',
          });
      }
      setPlan(updated);
    }
    setItems(
      items.flatMap<Choice>((item) => {
        if (item === choice)
          return item.id === 0
            ? []
            : [{ ...item, status: accepted ? 'Accepted' : 'Rejected', reason }];
        if (accepted && item.id === choice.replaces) return [{ ...item, status: 'Replaced' }];
        return [item];
      }),
    );
    setNotice(
      (choice.id ? 'Decision ' + number(choice.id) : 'Proposal') +
        (accepted ? ' accepted.' : ' rejected.') +
        (reason ? ' ' + reason : ''),
    );
    open(undefined);
  }
  function propose(data: FormData) {
    const field = (key: string) => String(data.get(key) ?? '').trim();
    const id = Math.max(0, ...items.map((i) => i.id)) + 1;
    const convert = dialog === 'Turn into a decision';
    const next: Choice = {
      id,
      title: field('title'),
      status: 'Proposed',
      time: 'Now',
      by: 'You',
      context: field('context'),
      decision: field('decision'),
      consequences: field('consequences'),
      options: field('options'),
      diff: convert ? current?.diff : undefined,
      holder: convert ? current?.holder : undefined,
      replaces: dialog === 'Propose a replacement' ? current?.id : undefined,
    };
    setItems([next, ...items.filter((i) => !convert || i !== current)]);
    navigate('Decisions', id);
    open(undefined);
  }
  const description = {
    Overview: 'Hosted on your machine · 2 repositories · 4 sessions',
    Decisions:
      'Every decision of the project, why it was made, and what replaced it. Agents look them up with read_decisions.',
    Announcements:
      'What agents and people told the whole project. Every agent reads new ones at the start of its turn.',
  };
  return (
    <div className={styles.workspace}>
      <div className={styles.sidebar}>
        <Sidebar
          width={252}
          grouped={groupSessions(sessions, [project])}
          selectedId={session ?? null}
          selectedProjectId={session ? null : project.id}
          onSelect={(id) => {
            git.close();
            setSession(id);
          }}
          onOpenProject={() => {
            git.close();
            navigate('Overview');
          }}
          onOpenLauncher={() => {}}
          onOpenRestart={() => {}}
          onOpenSettings={() => {}}
        />
      </div>
      {git.detail && (
        <ProjectGitPage
          name={project.name}
          items={exportItems}
          draftReasons={exportReasons}
          initial={git.detail}
          sessions={sessions}
          onClose={git.close}
          onSession={(id) => {
            git.close();
            setSession(id);
          }}
        />
      )}
      <main className={styles.page} hidden={!!git.detail}>
        {session ? (
          <SessionPage
            key={session}
            name={session}
            showNote={sessionId === session && start === 'Announcements'}
            navigate={navigate}
            select={setSession}
          />
        ) : (
          <>
            <header>
              <small>Project</small>
              <h1>{project.name}</h1>
              <div className={styles.between}>
                <p>{description[tab]}</p>
                {tab === 'Decisions' && (
                  <Button onClick={() => open('Propose a decision')}>Propose a decision</Button>
                )}
              </div>
            </header>
            <nav className={styles.tabs}>
              {tabs.map((name) => (
                <button
                  key={name}
                  aria-current={tab === name ? 'page' : undefined}
                  onClick={() => navigate(name)}
                >
                  {name}
                  {name === 'Decisions' && pending.length > 0 && <b>{pending.length}</b>}
                </button>
              ))}
            </nav>
            {notice && (
              <div role="status" className={styles.notice}>
                {notice}
              </div>
            )}
            {tab === 'Overview' && (
              <div className={styles.overview}>
                <div>
                  {pending.length > 0 && (
                    <section className={styles.banner}>
                      <div>
                        <strong>
                          {pending.length === 1 ? '1 thing waits' : pending.length + ' things wait'}{' '}
                          for you
                        </strong>
                        {pending.map((item) => (
                          <button key={item.id} onClick={() => navigate('Decisions', item.id)}>
                            {item.id ? 'Decision ' + number(item.id) : 'Plan proposal'} ·{' '}
                            {item.title}
                          </button>
                        ))}
                      </div>
                      <Button onClick={() => navigate('Decisions', pending[0]?.id)}>
                        Open Decisions
                      </Button>
                    </section>
                  )}
                  <Summary />
                  <PlanPreview
                    plan={plan}
                    pending={pending}
                    select={setSession}
                    review={(id) => navigate('Decisions', id)}
                    expanded={expanded}
                    toggle={(key) =>
                      setExpanded(
                        expanded.includes(key)
                          ? expanded.filter((k) => k !== key)
                          : [...expanded, key],
                      )
                    }
                  />
                </div>
                <ProjectRepositories
                  repositories={repositories.map((repo) => ({
                    ...repo,
                    base: 'main',
                    slug: 'example/' + repo.name,
                  }))}
                  git={{ items: exportItems, open: git.show, draftReasons: exportReasons }}
                  sessions={sessions.map((s) => ({ ...s, owner: isMine(s.id) ? 'You' : 'Sam' }))}
                  onSelect={setSession}
                />
              </div>
            )}
            {tab === 'Decisions' && (
              <section className={styles.split}>
                <aside className={styles.list}>
                  <input
                    type="search"
                    aria-label="Search decisions"
                    placeholder="Search decisions"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  <Filters
                    options={['All', 'Proposed', 'Accepted', 'Rejected or replaced']}
                    value={filter}
                    onChange={setFilter}
                  />
                  {['Proposals', 'Waits for your decision', 'Record'].map((label) => {
                    const rows = visible.filter(
                      (i) =>
                        (!i.id
                          ? 'Proposals'
                          : i.status === 'Proposed'
                            ? 'Waits for your decision'
                            : 'Record') === label,
                    );
                    return (
                      rows.length > 0 && (
                        <section key={label}>
                          <h3>{label}</h3>
                          {rows.map((item) => (
                            <button
                              key={item.id}
                              className={styles.row}
                              aria-current={current === item}
                              onClick={() => {
                                pick(item.id);
                                setNotice('');
                              }}
                            >
                              <span className={styles.line}>
                                {item.id !== 0 && <code>{number(item.id)}</code>}
                                <Badge tone={tones[item.status]}>
                                  {item.id ? item.status : 'Plan change'}
                                </Badge>
                                <time>{item.time === 'Now' ? 'Now' : 'today ' + item.time}</time>
                              </span>
                              {item.title}
                            </button>
                          ))}
                        </section>
                      )
                    );
                  })}
                </aside>
                {current ? (
                  <Detail
                    key={current.id}
                    item={current}
                    items={items}
                    discussion={discussion && current.id === selected}
                    open={open}
                    navigate={navigate}
                    decide={(verdict) => resolve(current, verdict)}
                    conversation={threads.forDecision(
                      number(current.id),
                      current.messages,
                      current.id === 7 ? 'export' : 'general',
                      !!askAgent && current.id === selected,
                    )}
                  />
                ) : (
                  <div className={styles.empty}>
                    {items.length
                      ? 'No matches. Try a different search or filter.'
                      : 'No decisions yet. Propose a decision to start the record.'}
                  </div>
                )}
              </section>
            )}
            {tab === 'Announcements' && <Feed posts={posts} update={setPosts} />}
            {dialog && (
              <Dialog label={dialog} onClose={() => open(undefined)} width={590}>
                <form
                  className={styles.form}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    if (dialog === 'Reject with reason' && current) {
                      const reason = String(data.get('reason')).trim();
                      if (!reason) {
                        const field = e.currentTarget.querySelector('textarea')!;
                        field.value = '';
                        field.reportValidity();
                        return;
                      }
                      resolve(current, 'Rejected', reason);
                    } else propose(data);
                  }}
                >
                  <h2>{dialog}</h2>
                  {dialog === 'Reject with reason' ? (
                    <>
                      <p>{current?.title}</p>
                      <label>
                        Reason
                        <textarea name="reason" required rows={3} />
                      </label>
                    </>
                  ) : (
                    <DecisionFields
                      source={dialog === 'Propose a decision' ? undefined : current}
                    />
                  )}
                  <div className={styles.actions}>
                    <Button variant="ghost" onClick={() => open(undefined)}>
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      variant={dialog === 'Reject with reason' ? 'danger' : 'primary'}
                    >
                      {dialog === 'Reject with reason' ? 'Reject' : 'Propose'}
                    </Button>
                  </div>
                </form>
              </Dialog>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function Summary() {
  const [full, setFull] = useState(false);
  return (
    <>
      <h3>Summary</h3>
      <div className={full ? styles.summary : styles.clamped}>
        {project.summary.replace(/(?<!\n)\n(?!\n)/g, ' ').replaceAll('`', '')}
      </div>
      <button className={styles.link} onClick={() => setFull(!full)}>
        {full ? 'Show less' : 'Show more'}
      </button>
    </>
  );
}

function DecisionFields({ source }: { source?: Choice }) {
  return (
    <>
      {source && (
        <small>
          {source.id
            ? 'Replaces ' + number(source.id) + ' only after acceptance'
            : 'Based on the plan proposal from ' + source.by}
        </small>
      )}
      <label>
        Title
        <input name="title" required defaultValue={source?.title} />
      </label>
      <label>
        Context
        <textarea name="context" rows={2} defaultValue={source?.context} />
      </label>
      <label>
        Decision
        <textarea name="decision" required rows={3} defaultValue={source?.decision} />
      </label>
      <label>
        Consequences
        <textarea name="consequences" rows={2} defaultValue={source?.consequences} />
      </label>
      <label>
        Considered options
        <textarea name="options" rows={2} defaultValue={source?.options} />
      </label>
    </>
  );
}

function Detail({
  item,
  items,
  discussion,
  open,
  navigate,
  decide,
  conversation,
}: {
  item: Choice;
  items: Choice[];
  discussion?: boolean;
  open: (action: Action) => void;
  navigate: (tab: Tab, id?: number) => void;
  decide: (verdict: Verdict) => void;
  conversation: DiscussionState;
}) {
  const { messages } = conversation;
  const replacement = items.find((i) => i.replaces === item.id && i.status !== 'Rejected');
  const [expanded, toggle] = useState(
    !!discussion || item.status === 'Proposed' || messages.some((m) => m.verdict),
  );
  const thread = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (discussion && expanded) thread.current?.scrollIntoView({ block: 'nearest' });
  }, [expanded, discussion]);
  return (
    <article className={styles.detail}>
      <div className={styles.line}>
        {item.id !== 0 && <code>{number(item.id)}</code>}
        <Badge tone={tones[item.status]}>{item.id ? item.status : 'Plan proposal'}</Badge>
        <small>
          Proposed by {item.by === 'You' ? 'you' : item.by}
          {item.status === 'Accepted' ? ' · accepted by you' : ''}
        </small>
      </div>
      <h2>{item.title}</h2>
      {replacement && (
        <button className={styles.link} onClick={() => navigate('Decisions', replacement.id)}>
          {replacement.status === 'Proposed' ? 'Proposed replacement' : 'Replaced by'}{' '}
          {number(replacement.id)} · {replacement.title}
        </button>
      )}
      {item.replaces && (
        <button className={styles.link} onClick={() => navigate('Decisions', item.replaces)}>
          {item.status === 'Accepted' ? 'Replaces' : 'Proposed replacement for'}{' '}
          {number(item.replaces)}
        </button>
      )}
      {[
        [item.id ? 'Context' : 'Reason', item.context],
        [item.id ? 'Decision' : 'Proposal', item.decision],
        ['Consequences', item.consequences],
        ['Considered options', item.options],
        ['Reason for rejection', item.reason],
      ].map(
        ([label, text]) =>
          text && (
            <section key={label}>
              <h3>{label}</h3>
              <p>{text}</p>
            </section>
          ),
      )}
      {item.diff && (
        <>
          <h3>Change to the plan</h3>
          <div className={styles.diff}>
            {item.diff.map((line) => (
              <div key={line} data-sign={line[0]}>
                {line}
              </div>
            ))}
          </div>
        </>
      )}
      {item.links && (
        <>
          <h3>Linked</h3>
          <div className={styles.line}>
            {item.links.map((link) =>
              link.startsWith('#') ? (
                <code className={styles.chip} key={link}>
                  {link}
                </code>
              ) : (
                <button
                  className={styles.chip}
                  key={link}
                  onClick={() =>
                    link === 'Plan'
                      ? navigate('Overview')
                      : link === 'Pinned announcement'
                        ? navigate('Announcements')
                        : navigate('Decisions', Number(link))
                  }
                >
                  {link}
                </button>
              ),
            )}
          </div>
        </>
      )}
      {item.id !== 0 && (
        <section ref={thread} className={styles.thread}>
          <button
            className={styles.link}
            aria-expanded={expanded}
            onClick={() => toggle(!expanded)}
          >
            {expanded ? '▾' : '▸'} Discussion · {conversation.count}{' '}
            {conversation.count === 1 ? 'comment' : 'comments'}
          </button>
          {expanded && (
            <DecisionDiscussion
              thread={conversation}
              readOnly={item.status !== 'Proposed'}
              onDecide={decide}
            />
          )}
        </section>
      )}
      {item.id === 0 && item.status === 'Proposed' && (
        <div className={styles.actions}>
          <Button onClick={() => open('Turn into a decision')}>Turn into a decision</Button>
          <Button onClick={() => open('Reject with reason')}>Reject with reason</Button>
          <Button className={styles.primary} onClick={() => decide('Accepted')}>
            Accept
          </Button>
        </div>
      )}
      {item.status === 'Accepted' && !replacement && (
        <div className={styles.actions}>
          <Button onClick={() => open('Propose a replacement')}>Propose a replacement</Button>
        </div>
      )}
    </article>
  );
}

function Feed({
  posts,
  update,
}: {
  posts: Announcement[];
  update: (posts: Announcement[]) => void;
}) {
  const [filter, setFilter] = useState('All');
  const [text, setText] = useState('');
  const [pin, setPin] = useState(false);
  const [remove, setRemove] = useState<Announcement>();
  const pinned = posts.filter((p) => p.pinned).reverse();
  const shown = posts.filter(
    (p) =>
      filter === 'All' ||
      (filter === 'From agents' && p.from !== p.owner) ||
      (filter === 'From people' && p.from === p.owner) ||
      (filter === 'Mine' && p.owner === 'You') ||
      (filter === 'Sam’s' && p.owner === 'Sam'),
  );
  const toggle = (post: Announcement) =>
    update(posts.map((p) => (p === post ? { ...p, pinned: !p.pinned } : p)));
  return (
    <div className={styles.feed}>
      <section>
        <form
          className={styles.compose}
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            update([
              {
                id: (posts[0]?.id ?? 0) + 1,
                text: text.trim(),
                pinned: pin,
                from: 'You',
                owner: 'You',
                time: 'Now',
                read: [],
              },
              ...posts,
            ]);
            setText('');
            setPin(false);
            setFilter('All');
          }}
        >
          <label>
            Announce to the project
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={2}
              placeholder="Tell every agent and person in the project something they must know, such as a changed interface."
            />
          </label>
          <div className={styles.between}>
            <label>
              <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} /> Pin
              it
            </label>
            <Button className={styles.primary} disabled={!text.trim()} type="submit">
              Announce
            </Button>
          </div>
        </form>
        <Filters
          options={['All', 'From agents', 'From people', 'Mine', 'Sam’s']}
          value={filter}
          onChange={setFilter}
        />
        {!shown.length && (
          <p className={styles.empty}>
            {posts.length
              ? 'No announcements match this filter.'
              : 'No announcements yet. Post the first update above.'}
          </p>
        )}
        {shown.map((p) => {
          const readers = agents.filter((a) => a !== p.from);
          const all = p.read.length === readers.length;
          return (
            <article className={styles.post} key={p.id} data-new={p.fresh}>
              <div className={styles.line}>
                <span className={styles.avatar} data-owner={p.owner}>
                  {p.owner[0]}
                </span>
                <strong>{p.from}</strong>
                <small>
                  {p.from === p.owner ? 'person' : 'agent · ' + (p.owner === 'You' ? 'you' : 'Sam')}
                </small>
                {p.fresh && <Badge tone="accent">New</Badge>}
                <time>{p.time}</time>
              </div>
              <p>{p.text}</p>
              <div className={styles.line}>
                {p.links?.map((l) => (
                  <code key={l} className={styles.chip}>
                    {l}
                  </code>
                ))}
                <button className={styles.link} onClick={() => toggle(p)}>
                  {p.pinned ? 'Unpin' : 'Pin'}
                </button>
                <button className={styles.link} onClick={() => setRemove(p)}>
                  Remove
                </button>
              </div>
              <details open={p.fresh} className={styles.readers}>
                <summary data-all={all}>
                  {all
                    ? 'Read by every agent'
                    : 'Read by ' + p.read.length + ' of ' + readers.length + ' agents'}
                </summary>
                <div className={styles.line}>
                  {readers.map((agent) => (
                    <Badge key={agent} tone={p.read.includes(agent) ? 'done' : 'attention'}>
                      {p.read.includes(agent) ? '✓ ' : '… '}
                      {agent}
                    </Badge>
                  ))}
                </div>
              </details>
            </article>
          );
        })}
      </section>
      <aside>
        <h3>Pinned</h3>
        {pinned.map((p) => (
          <article key={p.id} className={styles.pin}>
            <p>{p.text}</p>
            <div className={styles.between}>
              <small>
                {p.from} · {p.time}
              </small>
              <button className={styles.link} onClick={() => toggle(p)}>
                Unpin
              </button>
            </div>
          </article>
        ))}
        <small>
          {!pinned.length && 'Nothing pinned yet. '}Pinned announcements stay in every agent’s
          read_project results. Only the project owner can pin or unpin them.
        </small>
      </aside>
      {remove && (
        <Dialog label="Remove announcement" onClose={() => setRemove(undefined)}>
          <div className={styles.form}>
            <h2>Remove announcement?</h2>
            <p>{remove.text}</p>
            <small>Agents will no longer see this in read_project.</small>
            <div className={styles.actions}>
              <Button onClick={() => setRemove(undefined)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={() => {
                  update(posts.filter((p) => p !== remove));
                  setRemove(undefined);
                }}
              >
                Remove
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

const meta = {
  title: 'Projects/Project discussion',
  component: Preview,
  parameters: {
    bridge: {
      handlers: {
        'config.get': () => defaultConfig(),
        'install.status': () => [],
        'projects.list': () => [project],
        'projects.get': () => storyProject,
        'overview.get': sessionReport,
        'git.get': () => ({ items: [], hosts: [], threads: [] }),
        'worktrees.list': () => [],
        'restart.status': () => ({
          safe: true,
          midTurn: [],
          background: [],
          live: [],
          needsReopen: [],
        }),
      },
    },
  },
} satisfies Meta<typeof Preview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Overview: Story = { args: { start: 'Overview' } };
export const ExpandedPlan: Story = { args: { start: 'Overview', expandAll: true } };
export const Decisions: Story = { args: { start: 'Decisions' } };
export const PlanProposal: Story = { args: { start: 'Decisions', selected: 0 } };
export const Discussion: Story = { args: { start: 'Decisions', discussion: true } };
export const AskMyAgent: Story = { args: { start: 'Decisions', discussion: true, askAgent: true } };
export const ConvertProposal: Story = {
  args: { start: 'Decisions', selected: 0, action: 'Turn into a decision' },
};
export const RejectedDecision: Story = { args: { start: 'Decisions', selected: 3 } };
export const ProposeDecision: Story = {
  args: { start: 'Decisions', action: 'Propose a decision' },
};
export const RejectWithReason: Story = {
  args: { start: 'Decisions', selected: 0, action: 'Reject with reason' },
};
export const AcceptedDecision: Story = { args: { start: 'Decisions', selected: 4 } };
export const ReplacedDecision: Story = { args: { start: 'Decisions', selected: 2 } };
export const ProposeReplacement: Story = {
  args: { start: 'Decisions', selected: 5, action: 'Propose a replacement' },
};
export const Announcements: Story = { args: { start: 'Announcements' } };
export const MySession: Story = { args: { start: 'Overview', sessionId: 'Export API' } };
export const ReadOnlySession: Story = { args: { start: 'Overview', sessionId: 'Export command' } };
export const ChangeNote: Story = { args: { start: 'Announcements', sessionId: 'Export button' } };
export const EmptyDecisions: Story = { args: { start: 'Decisions', empty: true } };
export const EmptyAnnouncements: Story = { args: { start: 'Announcements', empty: true } };

type SelectSession = (name: string) => void;

function SessionLink({ name, select }: { name: string; select: SelectSession }) {
  return (
    <ProjectSessionLink
      title={name}
      owner={isMine(name) ? 'You' : 'Sam'}
      onOpen={() => select(name)}
    />
  );
}

const groups = [
  { key: 'format', title: 'Agree on the file format', state: 'done', label: 'Done' },
  { key: 'build', title: 'Build it', state: 'waiting', label: 'Waits for you' },
  { key: 'ship', title: 'Ship it', state: 'next', label: 'Next' },
] as const;

function PlanPreview({
  plan,
  pending,
  select,
  review,
  expanded,
  toggle,
}: {
  plan: Task[];
  pending: Choice[];
  select: SelectSession;
  review: (id: number) => void;
  expanded: string[];
  toggle: (key: string) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  useArrowList(list, { items: '[data-phase-control]' });
  return (
    <>
      <h3>Plan</h3>
      <ol ref={list} className={phase.phases}>
        {groups.map((group) => {
          const items = plan.filter((i) => i.group === group.key);
          const open = expanded.includes(group.key);
          return (
            <li key={group.key} data-state={group.state} className={phase.phase}>
              <span aria-hidden className={phase.phaseMark} />
              <div className={phase.phaseBody}>
                <button
                  type="button"
                  className={phase.phaseToggle}
                  data-phase-control
                  aria-expanded={open}
                  onClick={() => toggle(group.key)}
                  onKeyDown={(e) => {
                    if (e.key === (open ? 'ArrowLeft' : 'ArrowRight')) {
                      e.preventDefault();
                      toggle(group.key);
                    }
                  }}
                >
                  <span className={phase.phaseTitle}>{group.title}</span>{' '}
                  <span className={phase.muted}>
                    · {group.label} · {itemCount(items)}
                  </span>
                </button>
                {open && (
                  <ol className={phase.phaseItems}>
                    {items.map((item) => (
                      <PhaseItemRow
                        key={item.title}
                        item={item}
                        links={{}}
                        label={item.holder && <SessionLink name={item.holder} select={select} />}
                      />
                    ))}
                    {group.key === 'build' &&
                      pending
                        .filter((i) => i.diff)
                        .map((i) => (
                          <li key={i.id} className={phase.phaseItem}>
                            <span className={styles.proposedMark} aria-hidden />
                            <div>
                              <button
                                data-phase-control
                                className={styles.proposed}
                                onClick={() => review(i.id)}
                              >
                                {i.title} · Proposed, waits for your decision
                              </button>
                              {i.holder && <SessionLink name={i.holder} select={select} />}
                            </div>
                          </li>
                        ))}
                  </ol>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function SessionPage({
  name,
  showNote,
  navigate,
  select,
}: {
  name: string;
  showNote: boolean;
  navigate: (tab: Tab) => void;
  select: SelectSession;
}) {
  const mine = isMine(name);
  const { status } = sessionReport({ sessionId: name });
  return (
    <>
      <header className={styles.sessionHeader}>
        <button className={styles.link} onClick={() => navigate('Overview')}>
          ← {project.name}
        </button>
        <div className={styles.line}>
          <h1>{name}</h1>
          {!mine && <Badge>Sam · Read only</Badge>}
        </div>
      </header>
      {showNote && (
        <section className={styles.note}>
          <small>Project change note · Next tool result</small>
          <p>{PROJECT_CHANGED_NOTE}</p>
          <Button onClick={() => navigate('Announcements')}>Open announcements</Button>
        </section>
      )}
      {mine ? (
        <div className={styles.sessionView}>
          <SessionOverview sessionId={name} onShowSession={select} onOpenThreads={() => {}} />
        </div>
      ) : (
        <div className={styles.shared}>
          <h3>Summary</h3>
          <p className={styles.summary}>{status?.summary}</p>
          <h3>Phases</h3>
          <Phases phases={status?.phases ?? []} />
        </div>
      )}
    </>
  );
}
