import { useMemo, useState } from 'react';
import type { Phase, Session } from '@sessionhub/protocol';
import { useProject, useSessions } from '../../api/queries.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Phases, type PhaseLinkContext } from '../overview/Phases.tsx';
import overview from '../overview/Overview.module.css';
import { ProjectTrack, StepNumber, trackStops } from './ProjectTrack.tsx';
import styles from './SessionPhases.module.css';

interface SessionPhasesProps {
  session: Session;
  phases: Phase[];
  links?: PhaseLinkContext;
  onOpenProject?: ((projectId: string) => void) | undefined;
}

/**
 * The Phases side of a session: the phases that it reported. For a session in a project, the
 * track of the project plan shows above them, and says which steps the session does.
 */
export function SessionPhases(props: SessionPhasesProps) {
  const { session, phases, links } = props;
  // An older daemon leaves `projectId` out. That counts as no project, as null does.
  if (!session.projectId) return <Phases compact phases={phases} links={links} />;
  return <PhasesInProject key={session.id} {...props} projectId={session.projectId} />;
}

function PhasesInProject({
  session,
  projectId,
  phases,
  links,
  onOpenProject,
}: SessionPhasesProps & { projectId: string }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const project = useProject(projectId);
  const sessions = useSessions().data;
  const view = project.data;
  const sessionTitles = useMemo(
    () => new Map((sessions ?? []).map((item) => [item.id, item.title])),
    [sessions],
  );
  const stops = view ? trackStops(view, session.id, phases) : [];
  const mine = new Map(stops.filter((stop) => stop.mine).map((stop) => [stop.step.id, stop]));
  // The session can lose the chosen step while the panel is open.
  const lit = chosen !== null && mine.has(chosen) ? chosen : null;
  const stepTag = (stepId: string) => {
    const stop = mine.get(stepId);
    return stop && <StepNumber stop={stop} lit={lit === stepId} />;
  };
  return (
    <div className={styles.column}>
      {view ? (
        <ProjectTrack
          view={view}
          stops={stops}
          lit={lit}
          onLight={setChosen}
          sessionTitles={sessionTitles}
          onOpenProject={onOpenProject}
        />
      ) : project.error ? (
        <ErrorText error={project.error.message} />
      ) : (
        <p className={overview.muted}>Loading the project plan…</p>
      )}
      {phases.length > 0 ? (
        <Phases
          compact
          phases={phases}
          links={links}
          litStep={lit}
          // With one step, each number would be the same.
          stepTag={mine.size > 1 ? stepTag : undefined}
        />
      ) : (
        <p className={overview.muted}>This session reported no phases yet.</p>
      )}
    </div>
  );
}
