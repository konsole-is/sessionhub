import { useCallback, useEffect, useState, useId } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { defaultConfig, type Phase } from '@sessionhub/protocol';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Overview as SessionOverview } from '../overview/Overview.tsx';
import { session, artifact } from '../../stories/fixtures.ts';
import { Phases } from '../overview/Phases.tsx';
import { Sidebar } from '../sidebar/Sidebar.tsx';
import { groupSessions } from '../sidebar/grouping.ts';
import { ProjectRepositories } from './ProjectRepositories.tsx';
import { storyProject } from './storyData.ts';
import ui from './ProjectDiscussion.module.css';
import styles from './DesignWalkthrough.module.css';

import { ProjectFilePage, useFilePage } from './ProjectFilePage.tsx';
import { DesignMarkdown } from './DesignMarkdown.tsx';
import { operatorExample, exportExample, type DesignExample } from './designExamples.ts';

type Change = {
  id: number;
  section: string;
  before: string;
  after: string;
  title: string;
  reason: string;
  task: string;
  outcome: 'Proposed' | 'Accepted' | 'Rejected';
  rejection?: string;
};
const num = (n: number) => String(n).padStart(3, '0');
const originalPath = 'docs/Initial design.md';
function sourceSession(data: DesignExample) {
  return session({
    id: data.repository,
    title: data.sessionTitle,
    projectId: storyProject.project.id,
    cwd: '/work/' + data.repository,
    state: 'idle',
  });
}
const tabs = ['Overview', 'Design', 'Decisions'] as const;
type Tab = (typeof tabs)[number];
type Screen = 'Create' | 'Empty' | Tab;
type Start = Screen | 'Session' | 'Review' | 'Changed' | 'Agent';
type Panel = 'Agent' | 'Edit' | 'Reject';
const steps = [
  'Create project',
  'Project session',
  'Uploaded design and plan',
  'Review change',
  'Inspect result',
];

function Walkthrough({ start, operator = false }: { start: Start; operator?: boolean }) {
  const [run, replay] = useState(0);
  return (
    <Playback
      key={start + run + operator}
      data={operator ? operatorExample : exportExample}
      start={run ? (operator ? 'Design' : 'Create') : start}
      restart={() => replay(run + 1)}
    />
  );
}

function Playback({
  start,
  restart,
  data,
}: {
  start: Start;
  restart: () => void;
  data: DesignExample;
}) {
  const { baseline, summary, proposal } = data;
  const sections = Object.keys(baseline);
  const projectSession = sourceSession(data);
  const example: Change = {
    ...proposal,
    id: 1,
    before: baseline[proposal.section]!,
    outcome: 'Proposed',
  };
  const [name, rename] = useState(data.name);
  const [screen, show] = useState<Screen>(
    start === 'Session'
      ? 'Empty'
      : start === 'Review'
        ? 'Decisions'
        : start === 'Changed' || start === 'Agent'
          ? 'Design'
          : start,
  );
  const [panel, setPanel] = useState<Panel | undefined>(start === 'Agent' ? 'Agent' : undefined);
  const [inSession, showSession] = useState(start === 'Session');
  const published = tabs.some((tab) => tab === screen);
  const { reading, readFile, closeFile } = useFilePage();
  const openOriginal = useCallback(
    () =>
      readFile({
        title: name,
        path: originalPath,
        note: published
          ? 'Shared by you · 19 Dec · Original file · Read only'
          : 'Saved in this session · Read only',
        summary,
        body: baseline,
      }),
    [baseline, name, published, readFile, summary],
  );
  useEffect(() => {
    const bridge = window.sessionhub;
    if (!inSession || !bridge) return;
    const previous = bridge.openPath;
    bridge.openPath = async (path) => {
      if (path === originalPath) openOriginal();
      else await previous(path);
    };
    return () => {
      bridge.openPath = previous;
    };
  }, [inSession, openOriginal]);
  const [history, record] = useState<Change[]>(
    start === 'Review'
      ? [example]
      : start === 'Changed' || start === 'Agent'
        ? [{ ...example, outcome: 'Accepted' }]
        : [],
  );
  const [selected, select] = useState(1);
  const [editing, edit] = useState(proposal.section);
  const [error, setError] = useState('');
  const pending = history.find((c) => c.outcome === 'Proposed');
  const accepted = history.filter((c) => c.outcome === 'Accepted');
  const current = history.find((c) => c.id === selected);
  const latest = (section: string) => accepted.find((c) => c.section === section);
  const design = { ...baseline };
  for (const section of sections) design[section] = latest(section)?.after ?? baseline[section]!;
  const plan: Phase[] = [
    {
      title: 'Agree on the design',
      state: published ? 'done' : 'doing',
      items: [
        { title: 'Agree on scope and API', state: 'done' },
        { title: 'Publish the design and plan', state: published ? 'done' : 'doing' },
      ],
    },
    {
      title: data.build,
      state: published ? 'doing' : 'next',
      items: [
        ...data.tasks.map((title, i) => ({
          title,
          state: i === 0 && published ? ('doing' as const) : ('next' as const),
        })),
        ...accepted
          .filter((c) => c.task)
          .reverse()
          .map((c) => ({ title: c.task, state: 'next' as const, note: 'Decision ' + num(c.id) })),
      ],
    },
    {
      title: 'Ship it',
      state: 'next',
      items: [{ title: data.finish, state: 'next' }],
    },
  ];
  const stage =
    screen === 'Create' ? 0 : screen === 'Empty' ? 1 : pending ? 3 : history.length ? 4 : 2;
  const close = () => {
    setPanel(undefined);
    setError('');
  };
  const go = (next: Screen) => {
    closeFile();
    close();
    showSession(false);
    show(next);
  };
  function review(id: number) {
    select(id);
    go('Decisions');
  }
  function openChange(section: string) {
    edit(section);
    setPanel('Edit');
  }
  function propose(change: Change) {
    record([change, ...history]);
    review(change.id);
  }
  function decide(rejection?: string) {
    if (!pending) return;
    record(
      history.map((c) =>
        c === pending ? { ...c, outcome: rejection ? 'Rejected' : 'Accepted', rejection } : c,
      ),
    );
    go(rejection ? 'Decisions' : 'Design');
  }
  const openSession = () => {
    closeFile();
    showSession(true);
  };
  const originalLink = (
    <button className={ui.link} onClick={openOriginal}>
      Initial design.md
    </button>
  );
  const showChange = () =>
    propose({ ...example, id: history.length + 1, before: design[proposal.section]! });
  const nextChange = pending ? (
    <Button onClick={() => review(pending.id)}>Review decision {num(pending.id)}</Button>
  ) : design[proposal.section] === baseline[proposal.section] ? (
    <Button className={ui.primary} onClick={showChange}>
      {proposal.action}
    </Button>
  ) : (
    <Button onClick={() => openChange(proposal.section)}>Propose another change</Button>
  );
  const sessions = inSession || published ? [projectSession] : [];
  const project = { ...storyProject.project, name, summary: published ? summary : '' };
  return (
    <div className={ui.workspace}>
      <div className={ui.sidebar}>
        <Sidebar
          width={244}
          grouped={groupSessions(sessions, screen === 'Create' ? [] : [project])}
          selectedId={inSession ? projectSession.id : null}
          selectedProjectId={screen === 'Create' || inSession ? null : project.id}
          onSelect={openSession}
          onOpenProject={() => go(published ? 'Overview' : 'Empty')}
          onOpenLauncher={() => {}}
          onOpenRestart={() => {}}
          onOpenSettings={() => {}}
        />
      </div>
      {reading && (
        <ProjectFilePage project={name} file={reading} onClose={closeFile}>
          {published && (
            <div className={ui.line}>
              <small>This snapshot stays at version 1.</small>
              <Button size="sm" onClick={() => go('Design')}>
                Open current design
              </Button>
            </div>
          )}
        </ProjectFilePage>
      )}
      <main className={ui.page} hidden={!!reading}>
        <div className={styles.tools}>
          <div className={ui.line}>
            <Badge tone="accent">Storybook</Badge>
            <small>
              {stage + 1} / {steps.length} · {steps[stage]}
            </small>
          </div>
          <div className={ui.line}>
            <small>Simulated MCP · No live calls</small>
            {inSession && !published && (
              <Button size="sm" className={ui.primary} onClick={() => go('Overview')}>
                Simulate session upload
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={restart}>
              Start over
            </Button>
          </div>
        </div>
        <header className={styles.header}>
          <div>
            {inSession ? (
              <button className={ui.link} onClick={() => showSession(false)}>
                ← {name}
              </button>
            ) : (
              <small>{screen === 'Create' ? 'Projects' : 'Project'}</small>
            )}
            <h1>{inSession ? projectSession.title : screen === 'Create' ? 'New project' : name}</h1>
          </div>
          {published && !inSession && (
            <Button onClick={() => setPanel('Agent')}>What a new agent reads</Button>
          )}
        </header>
        {inSession ? (
          <div className={ui.sessionView}>
            <SessionOverview
              sessionId={projectSession.id}
              onShowSession={() => {}}
              onOpenThreads={() => {}}
            />
          </div>
        ) : (
          <>
            {published && (
              <nav className={ui.tabs}>
                {tabs.map((tab) => (
                  <button
                    key={tab}
                    aria-current={tab === screen ? 'page' : undefined}
                    onClick={() => go(tab)}
                  >
                    {tab}
                    {tab === 'Decisions' && pending && <b>1</b>}
                  </button>
                ))}
              </nav>
            )}
            <div className={styles.content} key={screen}>
              {screen === 'Create' && (
                <form
                  className={styles.create}
                  onSubmit={(e) => {
                    e.preventDefault();
                    rename(name.trim());
                    go('Empty');
                  }}
                >
                  <p>
                    Try a project that lets people share a coding session as a JSON file. Start with
                    one session and work out the design together.
                  </p>
                  <label>
                    Project name
                    <input value={name} onChange={(e) => rename(e.target.value)} maxLength={100} />
                  </label>
                  <Button type="submit" className={ui.primary} disabled={!name.trim()}>
                    Create project
                  </Button>
                </form>
              )}
              {screen === 'Empty' && (
                <div className={styles.create}>
                  <h2>Project overview</h2>
                  <p>
                    This project has no design or plan yet. Work in a regular session and ask the
                    agent to add the results to the project when you’re ready.
                  </p>
                  <Button className={ui.primary} onClick={openSession}>
                    Open session
                  </Button>
                </div>
              )}
              {published && (
                <>
                  <div className={styles.guide}>
                    <div>
                      {pending ? (
                        <>
                          <strong>Decision {num(pending.id)} awaits review</strong>
                          <p>The published design and plan stay as they are until you accept.</p>
                        </>
                      ) : !history.length ? (
                        <>
                          <strong>Three weeks later</strong>
                          <p>{data.question}</p>
                        </>
                      ) : history[0]?.outcome === 'Rejected' ? (
                        <>
                          <strong>Change rejected</strong>
                          <p>
                            The design and plan are unchanged. The decision record keeps the reason.
                          </p>
                        </>
                      ) : (
                        <>
                          <strong>Decision {num(history[0]!.id)} accepted</strong>
                          <p>
                            {history[0]?.task
                              ? 'The design and plan changed together.'
                              : 'Only the design changed.'}{' '}
                            The original file is still available.
                          </p>
                        </>
                      )}
                    </div>
                    {screen !== 'Decisions' || !pending ? (
                      nextChange
                    ) : (
                      <Button onClick={() => go('Design')}>Inspect current design</Button>
                    )}
                  </div>
                  {screen === 'Overview' && (
                    <div className={styles.columns}>
                      <div>
                        <h3>Summary</h3>
                        <p className={ui.summary}>{summary}</p>
                        <div className={styles.heading}>
                          <h2>Plan</h2>
                          <button className={ui.link} onClick={() => go('Design')}>
                            Open current design →
                          </button>
                        </div>
                        <Phases phases={plan.slice(0, 1)} />
                        <div className={styles.attached}>
                          {originalLink}
                          <small>·</small>
                          <button className={ui.link} onClick={openSession}>
                            {projectSession.title}
                          </button>
                        </div>
                        <Phases phases={plan.slice(1)} />
                      </div>
                      <ProjectRepositories
                        repositories={[
                          { name: data.repository, path: projectSession.cwd, base: 'main' },
                        ]}
                        sessions={[{ ...projectSession, owner: 'You' }]}
                        onSelect={openSession}
                      />
                    </div>
                  )}
                  {screen === 'Design' && (
                    <div className={styles.columns}>
                      <div>
                        <div className={styles.heading}>
                          <h2>Current design</h2>
                          <Badge tone="done">Published · v{accepted.length + 1}</Badge>
                        </div>
                        {sections.map((s) => {
                          const last = latest(s);
                          return (
                            <section key={s} className={styles.section}>
                              <div className={styles.heading}>
                                <strong>{s}</strong>
                                {!pending && (
                                  <button className={ui.link} onClick={() => openChange(s)}>
                                    Propose change
                                  </button>
                                )}
                              </div>
                              <DesignPoint
                                text={design[s]!}
                                initialOpen={
                                  data === operatorExample
                                    ? s === proposal.section
                                    : s === 'File format'
                                }
                              />
                              {last ? (
                                <button className={ui.link} onClick={() => review(last.id)}>
                                  Updated by decision {num(last.id)} · {last.title}
                                </button>
                              ) : (
                                <small>From the initial design</small>
                              )}
                              {pending?.section === s && (
                                <div>
                                  <button className={ui.link} onClick={() => review(pending.id)}>
                                    Compare proposed wording →
                                  </button>
                                </div>
                              )}
                            </section>
                          );
                        })}
                      </div>
                      <aside>
                        <h3>Original artifacts</h3>
                        {originalLink}
                        <p>
                          <small>Shared by you · 19 Dec · {projectSession.title}</small>
                        </p>
                        <p>Saved at publication. This file stays as it was written.</p>
                        <h3>Design history</h3>
                        {accepted.map((c, i) => (
                          <button
                            key={c.id}
                            className={styles.version}
                            onClick={() => review(c.id)}
                          >
                            <code>v{accepted.length + 1 - i}</code>
                            <span>
                              {c.title}
                              <small>
                                {c.section} · Decision {num(c.id)}
                              </small>
                            </span>
                          </button>
                        ))}
                        <button className={styles.version} onClick={openOriginal}>
                          <code>v1</code>
                          <span>
                            Initial design<small>19 Dec · Original file</small>
                          </span>
                        </button>
                      </aside>
                    </div>
                  )}
                  {screen === 'Decisions' && (
                    <div className={styles.review}>
                      <aside className={ui.stickyPanel}>
                        <h3>Decisions</h3>
                        {history.map((c) => (
                          <button
                            className={ui.row}
                            key={c.id}
                            aria-current={c === current}
                            onClick={() => select(c.id)}
                          >
                            <span className={ui.line}>
                              <code>{num(c.id)}</code>
                              <Badge
                                tone={
                                  c.outcome === 'Accepted'
                                    ? 'done'
                                    : c.outcome === 'Rejected'
                                      ? 'danger'
                                      : 'attention'
                                }
                              >
                                {c.outcome}
                              </Badge>
                            </span>
                            {c.title}
                          </button>
                        ))}
                        {!history.length && <small>No decisions yet.</small>}
                      </aside>
                      {current ? (
                        <article key={current.id}>
                          <small>
                            Decision {num(current.id)} · {current.outcome}
                          </small>
                          <h2>{current.title}</h2>
                          <h3>Why</h3>
                          <p>{current.reason}</p>
                          <h3>Design · {current.section}</h3>
                          <PointDiff change={current} />
                          <h3>Plan · {data.build}</h3>
                          {current.task ? (
                            <div className={ui.diff}>
                              <div data-sign="+">+ {current.task}</div>
                            </div>
                          ) : (
                            <p>No change to the plan.</p>
                          )}
                          {current.outcome === 'Proposed' ? (
                            <div className={ui.actions}>
                              <small>One approval applies all changes shown.</small>
                              <Button onClick={() => setPanel('Reject')}>Reject with reason</Button>
                              <Button className={ui.primary} onClick={() => decide()}>
                                Accept decision
                              </Button>
                            </div>
                          ) : (
                            <>
                              {current.rejection && (
                                <>
                                  <h3>Reason for rejection</h3>
                                  <p>{current.rejection}</p>
                                </>
                              )}
                              <div className={ui.actions}>
                                <Button onClick={() => go('Overview')}>Open plan</Button>
                                <Button onClick={() => go('Design')}>Open current design</Button>
                              </div>
                            </>
                          )}
                        </article>
                      ) : (
                        <p>
                          A proposed decision will show exactly what it changes in the design and
                          plan.
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
        {panel && (
          <Dialog width={710} label={panel} onClose={close}>
            <div className={styles.panel}>
              {panel === 'Agent' && (
                <>
                  <Badge tone="accent">Simulated MCP responses</Badge>
                  <h2>What a new agent reads</h2>
                  <p>
                    The plan assigns “{data.tasks[0]}” to this session. The agent reads the linked
                    design sections in full and checks the decisions behind them.
                  </p>
                  <h3>
                    <code>read_project</code>
                  </h3>
                  <p>{summary}</p>
                  <Phases phases={plan} />
                  <h3>Linked design sections · v{accepted.length + 1}</h3>
                  {data.firstStepSections.map((s) => (
                    <section className={styles.agentSection} key={s}>
                      <strong>{s}</strong>
                      <DesignMarkdown text={design[s]!} />
                      {latest(s) && (
                        <button className={ui.link} onClick={() => review(latest(s)!.id)}>
                          Decision {num(latest(s)!.id)} · Read rationale
                        </button>
                      )}
                    </section>
                  ))}
                  <small>
                    The original artifact and unapproved wording are excluded from this design
                    response.
                  </small>
                  <div className={ui.actions}>
                    <Button onClick={close}>Back to project</Button>
                  </div>
                </>
              )}
              {panel === 'Reject' && pending && (
                <form
                  className={styles.editor}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const reason = String(new FormData(e.currentTarget).get('reason')).trim();
                    if (reason) decide(reason);
                    else setError('Give a reason for rejecting this change.');
                  }}
                >
                  <h2>Reject decision {num(pending.id)}</h2>
                  <p>{pending.title}</p>
                  <label>
                    Reason
                    <textarea name="reason" rows={3} required />
                  </label>
                  {error && <p role="alert">{error}</p>}
                  <div className={ui.actions}>
                    <Button onClick={close}>Cancel</Button>
                    <Button type="submit" variant="danger">
                      Reject decision
                    </Button>
                  </div>
                </form>
              )}
              {panel === 'Edit' && (
                <form
                  className={styles.editor}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fields = new FormData(e.currentTarget);
                    const text = (key: string) => String(fields.get(key)).trim();
                    const body = text('after') + '\n\n' + text('detail');
                    if (body === design[editing] || !text('after') || !text('detail'))
                      return setError('Change the wording before proposing this decision.');
                    if (!text('title') || !text('reason'))
                      return setError('Give the change a title and a reason.');
                    propose({
                      id: history.length + 1,
                      section: editing,
                      before: design[editing]!,
                      after: body,
                      title: text('title'),
                      reason: text('reason'),
                      task: text('task'),
                      outcome: 'Proposed',
                    });
                  }}
                >
                  <h2>Propose a change to {editing}</h2>
                  <p>
                    Explain the choice once. Put the current rules in Design and any new work in the
                    plan. One approval applies the changes together.
                  </p>
                  <label>
                    Decision title
                    <input name="title" required placeholder="What choice are we making?" />
                  </label>
                  <label>
                    Why this choice
                    <textarea
                      name="reason"
                      required
                      rows={2}
                      placeholder="What alternative did we consider? What trade-off are we accepting?"
                    />
                  </label>
                  <label>
                    Design summary
                    <textarea
                      name="after"
                      rows={2}
                      defaultValue={splitPoint(design[editing]!).intro}
                      required
                    />
                  </label>
                  <label>
                    Required behavior, constraints and examples (Markdown)
                    <textarea
                      className={styles.code}
                      name="detail"
                      rows={9}
                      defaultValue={splitPoint(design[editing]!).details}
                      required
                    />
                  </label>
                  <label>
                    Add a step to {data.build} (optional)
                    <input name="task" placeholder="What result must a session deliver?" />
                  </label>
                  {error && <p role="alert">{error}</p>}
                  <div className={ui.actions}>
                    <Button onClick={close}>Cancel</Button>
                    <Button type="submit" className={ui.primary}>
                      Review changes
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </Dialog>
        )}
      </main>
    </div>
  );
}

function preview(data: DesignExample) {
  const projectSession = sourceSession(data);
  return {
    bridge: {
      handlers: {
        'config.get': () => defaultConfig(),
        'install.status': () => [],
        'projects.list': () => [],
        'projects.get': () => ({ ...storyProject, sessionIds: [projectSession.id], steps: [] }),
        'overview.get': () => ({
          session: projectSession,
          status: {
            at: Date.now(),
            summary:
              data.summary + ' I saved the initial design and outlined the work in three phases.',
            diagram: null,
            phases: [
              { title: 'Agree on scope and API', state: 'done' },
              { title: 'Write the initial design', state: 'done' },
              { title: 'Plan the implementation', state: 'done' },
            ],
          },
          lastMessage: null,
          children: [],
          activity: [],
          artifacts: [
            artifact({
              id: 1,
              sessionId: projectSession.id,
              kind: 'file',
              title: 'Initial design.md',
              path: originalPath,
            }),
          ],
        }),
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
  };
}
const meta = {
  title: 'Projects/Design walkthrough',
  component: Walkthrough,
  parameters: preview(exportExample),
} satisfies Meta<typeof Walkthrough>;
export default meta;
type Story = StoryObj<typeof meta>;
export const StartHere: Story = { args: { start: 'Create' } };
export const ProjectSession: Story = { args: { start: 'Session' } };
export const AfterUpload: Story = { args: { start: 'Overview' } };
export const InitialDesign: Story = { args: { start: 'Design' } };
export const ReviewChange: Story = { args: { start: 'Review' } };
export const AfterApproval: Story = { args: { start: 'Changed' } };
export const NewAgent: Story = { args: { start: 'Agent' } };

export const OperatorDesign: Story = {
  args: { start: 'Design', operator: true },
  parameters: preview(operatorExample),
};
export const OperatorDecision: Story = {
  args: { start: 'Review', operator: true },
  parameters: preview(operatorExample),
};
export const OperatorAgent: Story = {
  args: { start: 'Agent', operator: true },
  parameters: preview(operatorExample),
};

function splitPoint(text: string) {
  const [intro = '', ...rest] = text.split('\n\n');
  return { intro, details: rest.join('\n\n') };
}

function DesignPoint({ text, initialOpen }: { text: string; initialOpen: boolean }) {
  const [open, toggle] = useState(initialOpen);
  const id = useId();
  const { intro, details } = splitPoint(text);
  return (
    <>
      <DesignMarkdown text={intro} />
      <button
        className={ui.link}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => toggle(!open)}
      >
        {open ? 'Show less' : 'Show more'}
      </button>
      <div id={id} hidden={!open}>
        {open && <DesignMarkdown text={details} />}
      </div>
    </>
  );
}

function PointDiff({ change }: { change: Change }) {
  const before = change.before.split('\n');
  const after = change.after.split('\n');
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before.at(-end - 1) === after.at(-end - 1)
  )
    end++;
  const deleted = before.slice(start, before.length - end);
  const added = after.slice(start, after.length - end);
  const tableHeader = before.slice(0, start).findLast((line) => line.startsWith('| Field '));
  return (
    <>
      <div className={ui.diff}>
        {tableHeader && [...deleted, ...added].some((line) => line.startsWith('|')) && (
          <div className={styles.code}>{tableHeader}</div>
        )}
        {deleted.map((line, i) => (
          <div className={styles.code} data-sign="−" key={'del' + i}>
            − {line}
          </div>
        ))}
        {added.map((line, i) => (
          <div className={styles.code} data-sign="+" key={'add' + i}>
            + {line}
          </div>
        ))}
      </div>
      <details className={styles.compare}>
        <summary>Full section after this change</summary>
        <DesignMarkdown text={change.after} />
      </details>
    </>
  );
}
