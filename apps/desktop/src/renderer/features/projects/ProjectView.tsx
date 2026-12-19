import { useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import type { Project, Session } from '@sessionhub/protocol';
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
import styles from './ProjectView.module.css';

interface ProjectViewProps {
  projectId: string;
  /** Every session that the app knows. The view shows those of the project. */
  sessions: Session[];
  onDeleteProject?: (project: Project) => void;
  onOpenSession: (sessionId: string) => void;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * A project: its summary, its plan and its repositories, and the plan changes that wait for the
 * owner. The owner edits the plan here. A change that touches a step of another session opens
 * the stop dialog before it lands.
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
  if (error) return <p className={styles.failed}>{error.message}</p>;
  if (!view) return null;
  const { project, steps, repositories, pending } = view;
  const members = view.sessionIds.flatMap(
    (id) => sessions.find((session) => session.id === id) ?? [],
  );

  return (
    <section ref={page} className={styles.view} aria-label={project.name}>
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
      <div className={styles.tabs} role="tablist" aria-label="Project views">
        <button
          id={`${tabId}-overview`}
          type="button"
          role="tab"
          aria-selected="true"
          aria-controls={`${tabId}-panel`}
        >
          Overview
        </button>
      </div>
      <div
        id={`${tabId}-panel`}
        className={styles.grid}
        role="tabpanel"
        aria-labelledby={`${tabId}-overview`}
      >
        <div className={overview.main} tabIndex={-1} data-main-scroller data-part-column>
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
          <section ref={planRef} className={overview.card} aria-label="Plan" data-part>
            <h2 className={overview.heading}>Plan</h2>
            <ProjectPlan
              steps={steps}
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
        </aside>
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
