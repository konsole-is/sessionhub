import { useLayoutEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  emptyProjectDesign,
  type ProjectFile,
  type Project,
  type Session,
} from '@sessionhub/protocol';
import { useProject } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { ClampedMarkdown } from '../overview/ClampedMarkdown.tsx';
import overview from '../overview/Overview.module.css';
import { PendingChanges, PlanChangeAnswers } from './PendingChanges.tsx';
import { usePlanChange } from './planChange.ts';
import { MoreMenu } from '../session/MoreMenu.tsx';
import { ProjectPlan } from './ProjectPlan.tsx';
import { pageZone } from '../../keys/focus-map.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import { focusFirstPart, useParts } from '../../keys/useParts.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import { ProjectArtifacts, SharedFile } from './ProjectArtifacts.tsx';
import { useDetailPage } from './ProjectFilePage.tsx';
import { DesignSections } from './DesignSections.tsx';
import { type ProjectContext, StepReferences, linksForStep, PlanPhase } from './ProjectLinks.tsx';
import { DecisionList, Decisions } from './Decisions.tsx';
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
  onDeleteProject,
}: ProjectViewProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { data: view, error } = useProject(projectId);
  const flow = usePlanChange(projectId);
  const planRef = useRef<HTMLElement>(null);
  const page = useRef<HTMLElement>(null);
  useFocusZone(pageZone, page, () => !!page.current && focusFirstPart(page.current));
  useParts(page);
  const tabId = useId();
  const [tab, setTab] = useState<Tab>('Overview');
  const [section, setSection] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [review, setReview] = useState<{ id: string; revision: number } | null>(null);
  const { detail: file, show: openFile, close } = useDetailPage<ProjectFile>();
  const bar = useRef<HTMLDivElement>(null);
  useArrowList(bar, {
    items: '[role="tab"]',
    orientation: 'horizontal',
    onStep: (el) => setTab(el.textContent as Tab),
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
  const sessionName = (id: string) => members.find((s) => s.id === id)?.title ?? id;
  const context: ProjectContext = {
    projectId,
    design,
    sessionName,
    openFile,
    author: ({ memberId, sessionId }) => {
      const who = memberId === project.ownerId ? 'You' : memberId;
      return sessionId ? who + ' · ' + sessionName(sessionId) : who;
    },
    openSection: (id) => {
      setSection(id);
      setTab('Design');
    },
    openDecision: ({ id, revision }) => {
      setReview({ id, revision });
      setTab('Decisions');
    },
    openStep: (id) => {
      setStep(id);
      setTab('Overview');
    },
  };
  const waiting = design.decisions.filter((d) => d.status === 'pending');
  return (
    <section ref={page} className={styles.view} aria-label={project.name}>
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
          <span className={styles.kicker}>Project</span>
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
        <div ref={bar} className={styles.tabs} role="tablist" aria-label="Project views">
          {tabs.map((name) => (
            <button
              type="button"
              key={name}
              id={tabId + name}
              role="tab"
              aria-selected={tab === name}
              aria-controls={tabId + 'panel'}
              onClick={() => setTab(name)}
            >
              {name}
            </button>
          ))}
        </div>
        <div
          id={tabId + 'panel'}
          className={ui.content}
          role="tabpanel"
          aria-labelledby={tabId + tab}
        >
          <div hidden={tab !== 'Overview'} className={styles.grid + ' ' + ui.panel}>
            <div
              className={overview.main}
              tabIndex={-1}
              data-main-scroller={tab === 'Overview' || undefined}
              data-part-column
            >
              {waiting.length > 0 && (
                <section data-part aria-label="Pending reviews" className={overview.attention}>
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
              <section className={overview.card} aria-label="Summary" data-part>
                <Summary projectId={projectId} text={project.summary} reserve={planRef} />
              </section>
              <section
                ref={planRef}
                className={overview.card + ' ' + ui.plan}
                aria-label="Plan"
                data-part
              >
                <h2 className={overview.heading}>Plan</h2>
                <ProjectPlan
                  steps={steps}
                  renderPhase={(step) => <PlanPhase step={step} design={design} />}
                  renderLinks={(step) => (
                    <StepReferences context={context} links={linksForStep(step.id, design)} />
                  )}
                  sessions={members}
                  onChange={flow.change}
                  busy={flow.editing.busy}
                  onOpenSession={onOpenSession}
                />
                <ErrorText error={flow.editing.error} />
              </section>
            </div>
            <aside className={styles.side} data-part-column>
              <section aria-label="Repositories" data-part tabIndex={-1}>
                <h2 className={overview.heading}>Repositories</h2>
                {repositories.length === 0 ? (
                  <p className={overview.empty}>
                    A repository shows here when a session of the project works in it.
                  </p>
                ) : (
                  <ul className={styles.repositories}>
                    {repositories.map((repository) => (
                      <li key={repository.path} title={repository.path}>
                        <span className={styles.repository}>{repository.name}</span>
                        <span className={overview.muted}>{repository.path}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <ProjectArtifacts context={context} />
            </aside>
          </div>
          {tab === 'Design' && (
            <div className={styles.grid + ' ' + ui.panel}>
              <DesignSections context={context} steps={steps} selected={section} />
            </div>
          )}
          <div hidden={tab !== 'Decisions'} className={styles.grid + ' ' + ui.panel}>
            <Decisions
              context={context}
              selected={review}
              onBack={() => setReview(null)}
              onOpenSession={onOpenSession}
            />
          </div>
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
