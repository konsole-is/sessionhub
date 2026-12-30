import { useLayoutEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import {
  emptyProjectDesign,
  type ProjectFile,
  type Project,
  type Session,
} from '@sessionhub/protocol';
import { useNavigationDetail } from '../../navigation.ts';
import { ProjectIndex } from './ProjectIndex.tsx';
import { ProjectSidebar, ProjectRepos, useProjectItems } from './ProjectSidebar.tsx';
import {
  RepositoryChoices,
  initialRepositories,
  type RepositorySelection,
} from '../terminal/Repositories.tsx';
import { PaneResizer } from '../terminal/PaneResizer.tsx';
import { moveHandle, useSavedSizes } from '../terminal/sizes.ts';
import { useProject } from '../../api/queries.ts';
import { AlphaBadge } from '../../components/AlphaBadge.tsx';
import { Button, IconButton } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ClampedMarkdown } from '../overview/ClampedMarkdown.tsx';
import overview from '../overview/Overview.module.css';
import { PendingChanges, PlanChangeAnswers } from './PendingChanges.tsx';
import { usePlanChange } from './planChange.ts';
import { MoreMenu } from '../session/MoreMenu.tsx';
import type { Starts } from '../launcher/starts.ts';
import { StartablePlan } from './PlanStart.tsx';
import { pageZone } from '../../keys/focus-map.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import { focusFirstPart, useParts } from '../../keys/useParts.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import { SharedFile } from './ProjectArtifacts.tsx';
import { useDetailPage } from './ProjectFilePage.tsx';
import { DesignSectionView, DesignReferences } from './DesignSections.tsx';
import { type ProjectContext, StepReferences, linksForStep } from './ProjectLinks.tsx';
import { DecisionList, Decisions, DecisionImpact } from './Decisions.tsx';
import ui from './ProjectReview.module.css';
import styles from './ProjectView.module.css';

const tabs = ['Overview', 'Design', 'Decisions'] as const;
type Tab = (typeof tabs)[number];

interface ProjectViewProps {
  projectId: string;
  /** Every session that the app knows. The view shows those of the project. */
  sessions: Session[];
  onDeleteProject?: (project: Project) => void;
  onOpenSession: (sessionId: string) => void;
  onOpenGitItem?: (sessionId: string, url: string) => void;
  /** Starts sessions from the plan. The page stays open while they start. */
  starts?: Starts;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The owner reviews a particular proposal revision even if the daemon publishes a newer one.
 * Ordinary plan edits still stop for confirmation when another session holds the step.
 */
export function ProjectView({
  projectId,
  sessions,
  onOpenSession,
  onOpenGitItem,
  onDeleteProject,
  starts,
}: ProjectViewProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const { data: view, error } = useProject(projectId);
  const flow = usePlanChange(projectId);
  const planRef = useRef<HTMLElement>(null);
  const page = useRef<HTMLElement>(null);
  useFocusZone(pageZone, page, () => !!page.current && focusFirstPart(page.current));
  useParts(page);
  const tabId = useId();
  const [tab, setTab] = useState<Tab>('Overview');
  const [section, setSection] = useState<string | null>(null);
  const [phaseChoices, setPhaseChoices] = useState(new Map<string, boolean>());
  const repositoryChoices = useState<RepositorySelection>(initialRepositories);
  const [step, setStep] = useState<string | null>(null);
  const [review, setReview] = useState<{ id: string; revision: number } | null>(null);
  const { detail: file, show: openFile, close } = useDetailPage<ProjectFile>();
  const git = useProjectItems(view?.sessionIds ?? [], onOpenGitItem);
  const layout = useRef<HTMLDivElement>(null);
  const defaults = [0.7, 0.3];
  const [widths, setWidths] = useSavedSizes('sessionhub.projectWidths', 2, defaults);
  const [side, setSide] = useState<'artifacts' | 'activity' | null>(null);
  const primary = tab === 'Overview' ? 'repositories' : tab === 'Design' ? 'references' : 'impact';
  const remember = useNavigationDetail(
    {
      kind: 'project',
      tab,
      section,
      review,
      side,
      file,
      phases: [...phaseChoices],
      repositories: repositoryChoices[0],
    },
    (saved) => {
      setTab(saved.tab);
      setPhaseChoices(new Map(saved.phases));
      repositoryChoices[1](saved.repositories);
      setSection(saved.section);
      setReview(saved.review);
      setSide(saved.side);
      if (saved.file) openFile(saved.file);
      else close();
    },
  );
  const switchTab = (next: Tab) => {
    if (next === tab) return;
    remember?.();
    setTab(next);
    setSide(null);
  };
  const bar = useRef<HTMLDivElement>(null);
  useArrowList(bar, {
    items: '[role="tab"]',
    orientation: 'horizontal',
    onStep: (el) => switchTab(el.textContent as Tab),
  });
  useLayoutEffect(() => {
    if (tab === 'Overview' && step) {
      const row = [
        ...(planRef.current?.querySelectorAll<HTMLElement>('[data-step-id]') ?? []),
      ].find((el) => el.dataset.stepId === step);
      row?.focus();
      row?.scrollIntoView?.({ block: 'center' });
    }
  }, [tab, step]);
  if (error) return <p className={styles.failed}>{error.message}</p>;
  if (!view) return null;
  const { project, steps, repositories, pending } = view;
  const members = view.sessionIds.flatMap(
    (id) => sessions.find((session) => session.id === id) ?? [],
  );

  const design = view.design ?? emptyProjectDesign();
  const current =
    design.sections.find((s) => s.id === section) ??
    design.sections.find((s) => s.global) ??
    design.sections[0];
  const decisions = design.decisions;
  const decision = decisions.find((d) => d.id === review?.id);
  if (tab === 'Decisions' && !decision && decisions.length) {
    const first =
      decisions.findLast((d) => d.status === 'pending') ??
      decisions.findLast((d) => d.status === 'accepted') ??
      decisions.at(-1)!;
    setReview({ id: first.id, revision: first.revision });
  }
  const revision =
    decision?.revision === review?.revision
      ? decision
      : decision?.history.find((r) => r.revision === review?.revision);
  const sessionName = (id: string) => {
    const title = members.find((s) => s.id === id)?.title;
    if (!title) return id;
    const peers = members.filter((s) => s.id !== id && s.title === title);
    if (!peers.length) return title;
    const short = id.slice(0, 8);
    return title + ' · ' + (peers.some((s) => s.id.startsWith(short)) ? id : short);
  };
  const keepPhaseOpen = (id: string) => {
    const phase = design.phases.find((p) => p.stepIds.includes(id));
    if (phase) setPhaseChoices((prev) => new Map(prev).set(phase.id, true));
  };
  const context: ProjectContext = {
    projectId,
    design,
    sessionName,
    openFile: (value) => {
      if (!file) remember?.();
      openFile(value);
    },
    author: ({ memberId, sessionId }) => {
      const who = memberId === project.ownerId ? 'You' : memberId;
      return sessionId ? who + ' · ' + sessionName(sessionId) : who;
    },
    openSection: (id) => {
      if (side || tab !== 'Design' || section !== id) remember?.();
      setSide(null);
      setSection(id);
      setTab('Design');
    },
    openDecision: ({ id, revision }) => {
      if (side || tab !== 'Decisions' || review?.id !== id || review.revision !== revision)
        remember?.();
      setSide(null);
      setReview({ id, revision });
      setTab('Decisions');
    },
    openStep: (id) => {
      remember?.();
      setSide(null);
      keepPhaseOpen(id);
      setStep(id);
      setTab('Overview');
    },
  };
  const waiting = design.decisions.filter((d) => d.status === 'pending');
  return (
    <section ref={page} data-section="projects" className={styles.view} aria-label={project.name}>
      {file && (
        <SharedFile
          key={file.id + ':' + file.version}
          context={context}
          file={file}
          project={project.name}
          onClose={close}
        />
      )}
      <div hidden={!!file} className={ui.content}>
        <header className={styles.header}>
          <span className={styles.kicker}>
            Project <AlphaBadge />
          </span>
          <div className={styles.headingRow}>
            <h1 className={styles.name}>{project.name}</h1>
            {onDeleteProject && (
              <MoreMenu
                open={menuOpen}
                onOpenChange={setMenuOpen}
                items={[
                  {
                    id: 'delete',
                    label: 'Delete project',
                    keys: '',
                    onSelect: () => onDeleteProject(project),
                  },
                ]}
              />
            )}
          </div>
          <span className={styles.meta}>
            {count(repositories.length, 'repository', 'repositories')} ·{' '}
            {count(view.sessionIds.length, 'session', 'sessions')}
          </span>
        </header>
        <div ref={layout} className={styles.grid}>
          <div className={styles.main} style={{ flexGrow: minimized ? 1 : widths[0] }}>
            <div className={styles.tabBar}>
              <div ref={bar} className={styles.tabs} role="tablist" aria-label="Project views">
                {tabs.map((name) => (
                  <button
                    type="button"
                    key={name}
                    id={tabId + name}
                    role="tab"
                    aria-selected={tab === name}
                    aria-controls={tabId + 'panel'}
                    onClick={() => switchTab(name)}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <IconButton
                label={minimized ? 'Show project panel' : 'Minimize project panel'}
                aria-expanded={!minimized}
                onClick={() => setMinimized(!minimized)}
              >
                <Icon name={minimized ? 'panel' : 'panelOpen'} />
              </IconButton>
            </div>
            <div
              id={tabId + 'panel'}
              className={ui.content}
              role="tabpanel"
              aria-labelledby={tabId + tab}
            >
              <div className={styles.reader}>
                <div className={styles.workspace}>
                  {tab !== 'Overview' && (
                    <ProjectIndex
                      key={tab}
                      tab={tab}
                      context={context}
                      selected={tab === 'Design' ? current?.id : decision?.id}
                    />
                  )}
                  <div hidden={tab !== 'Overview'} className={ui.panel}>
                    <div
                      className={overview.sessionMain}
                      tabIndex={-1}
                      data-main-scroller={tab === 'Overview' || undefined}
                      data-part-column
                    >
                      {waiting.length > 0 && (
                        <section data-part aria-label="Pending reviews" className={ui.pending}>
                          <h2 className={overview.heading}>Waiting for review</h2>
                          <DecisionList decisions={waiting} context={context} />
                        </section>
                      )}
                      <PendingChanges
                        pending={pending}
                        steps={steps}
                        sessions={sessions}
                        busy={flow.answering.busy}
                        error={flow.stop ? null : flow.answering.error}
                        onConfirm={flow.review}
                        onDrop={flow.drop}
                        part
                      />
                      <section aria-label="Summary" data-part>
                        <Summary projectId={projectId} text={project.summary} reserve={planRef} />
                      </section>
                      <section ref={planRef} className={ui.plan} aria-label="Plan" data-part>
                        <StartablePlan
                          view={view}
                          starts={starts}
                          git={git.links}
                          phaseChoices={[phaseChoices, setPhaseChoices]}
                          renderEmptyPhase={(phase) => (
                            <StepReferences
                              context={context}
                              links={phase.links}
                              onNavigate={() => {}}
                            />
                          )}
                          renderLinks={(step) => (
                            <StepReferences
                              context={context}
                              links={linksForStep(step.id, design)}
                              onNavigate={() => flushSync(() => keepPhaseOpen(step.id))}
                            />
                          )}
                          sessions={members}
                          onChange={flow.change}
                          busy={flow.editing.busy}
                          onOpenSession={onOpenSession}
                        />
                        <ErrorText error={flow.editing.error} />
                      </section>
                    </div>
                  </div>
                  {tab === 'Design' && (
                    <div
                      key={current?.id}
                      className={overview.sessionMain + ' ' + ui.panel}
                      data-main-scroller
                      data-part-column
                      tabIndex={-1}
                    >
                      {current ? (
                        <DesignSectionView context={context} section={current} />
                      ) : (
                        <p className={overview.empty}>No design has been published yet.</p>
                      )}
                    </div>
                  )}
                  <div hidden={tab !== 'Decisions'} className={ui.panel}>
                    {decision && revision ? (
                      <Decisions
                        context={context}
                        decision={decision}
                        revision={revision}
                        onRevision={(n) => setReview({ id: decision.id, revision: n })}
                      />
                    ) : decision ? (
                      <button onClick={() => context.openDecision(decision)}>
                        Revision unavailable. Open revision {decision.revision}
                      </button>
                    ) : (
                      <p className={overview.empty}>No changes proposed yet.</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
          {!minimized && (
            <PaneResizer
              orientation="vertical"
              label="Project content width"
              handle="side"
              sizes={widths}
              value={widths[0]! * 100}
              onMove={(start, delta) => {
                const total = layout.current?.clientWidth;
                if (total) setWidths(moveHandle(start, 0, delta, total, 200));
              }}
              onReset={() => setWidths(defaults)}
            />
          )}
          <ProjectSidebar
            minimized={minimized}
            width={widths[1]!}
            context={context}
            side={side ?? primary}
            primary={primary}
            onSide={(next) => {
              if (next === (side ?? primary)) return;
              remember?.();
              setSide(next === 'activity' || next === 'artifacts' ? next : null);
            }}
          >
            {tab === 'Overview' ? (
              <RepositoryChoices.Provider value={repositoryChoices}>
                <ProjectRepos
                  repositories={repositories}
                  sessions={members}
                  git={git}
                  onOpenSession={onOpenSession}
                />
              </RepositoryChoices.Provider>
            ) : tab === 'Design' ? (
              current && <DesignReferences context={context} section={current} steps={steps} />
            ) : (
              decision &&
              revision && (
                <DecisionImpact
                  key={decision.id}
                  context={context}
                  decision={decision}
                  revision={revision}
                  onOpenSession={onOpenSession}
                />
              )
            )}
          </ProjectSidebar>
        </div>
      </div>
      <PlanChangeAnswers flow={flow} steps={steps} sessions={sessions} />
    </section>
  );
}

/**
 * The summary of the project, clamped to the room above the plan, and its editor. A summary
 * change never touches a step, so it never stops.
 */
function Summary({
  projectId,
  text,
  reserve,
}: {
  projectId: string;
  text: string;
  reserve: RefObject<HTMLElement | null>;
}) {
  const flow = usePlanChange(projectId);
  const [draft, setDraft] = useState<string | null>(null);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (draft === null || flow.editing.busy) return;
    if (draft === text) return setDraft(null);
    const sent = draft;
    // The editor stays open during the request: text typed since then is not saved yet.
    void flow
      .change([{ kind: 'summary', text: sent }])
      .then((ok) => ok && setDraft((current) => (current === sent ? null : current)));
  };
  if (draft !== null)
    return (
      <form className={styles.editor} onSubmit={save}>
        <h2 className={overview.heading}>Summary</h2>
        <textarea
          aria-label="Summary"
          value={draft}
          rows={6}
          maxLength={20000}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className={styles.editorActions}>
          <Button type="submit" variant="primary" size="sm" aria-disabled={flow.editing.busy}>
            Save
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </div>
        <ErrorText error={flow.editing.error} />
      </form>
    );
  return (
    <>
      <div className={styles.cardHeading}>
        <h2 className={overview.heading}>Summary</h2>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Edit the summary"
          onClick={() => setDraft(text)}
        >
          Edit
        </Button>
      </div>
      {text ? (
        // A new summary, also one from an agent, starts clamped again.
        <ClampedMarkdown key={text} className={overview.summary} text={text} reserve={reserve} />
      ) : (
        <p className={overview.empty}>The project has no summary yet.</p>
      )}
    </>
  );
}
