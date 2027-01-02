import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { isReadyStep, openWaits, type ProjectStep } from '@sessionhub/protocol';
import { isDone } from '../../desktop/src/shared/session-state';
import { PhaseGroup, StateMark, type Progress } from './phases';
import type { ProjectView } from './project-detail';
import { repositoryRecord, type RepositoryRecord } from './git-items';
import { sessionWork } from './session-work';
import { repositoryLabel } from './repositories';
import type { SampleSession, PlanSelection } from './sessions';
import { Play, StartProjectWork } from './project-start';
import { createStyles } from './theme';

export type ArchivedStep = RepositoryRecord & {
  project: string;
  group: string;
  done: boolean;
  destination: SampleSession['destination'];
  plan?: PlanSelection;
};
type Session = SampleSession | ArchivedStep;
type Step = ProjectStep & { phase: string; owner?: SampleSession; archived?: boolean };
type Props = {
  project: ProjectView;
  sessions: SampleSession[];
  history: ArchivedStep[];
  update: (view: ProjectView) => void;
  openSession: (session: SampleSession) => void;
  startSession: (session: Omit<SampleSession, 'id'>) => void;
};

function groupTitle(s: SampleSession) {
  if (s.launch) return s.launch.plan?.phase ?? 'New work';
  if (s.id === 'icon') return 'App identity';
  if (s.id === 'search' || s.id === 'notifications') return 'Session discovery and alerts';
  return 'Checkout and recovery';
}

export function archivedSteps(rows: SampleSession[]): ArchivedStep[] {
  return rows.flatMap((s) =>
    s.project
      ? [
          {
            ...repositoryRecord(s, sessionWork(s)),
            project: s.project,
            group: groupTitle(s),
            done: isDone(s),
            destination: s.destination,
            plan: s.launch?.plan,
          },
        ]
      : [],
  );
}

function status(session: Session): Progress {
  if ('group' in session) return session.done ? 'done' : 'next';
  if (isDone(session)) return 'done';
  if (session.launch && !session.launch.plan && !session.replies?.length) return 'next';
  if (session.state === 'needs_you' || session.state === 'waiting') return 'waiting';
  return session.state === 'ended' ? 'next' : 'doing';
}

function readyWork(project: string): Step[] {
  const next = (phase: string, id: string, title: string): Step => ({
    phase,
    id,
    title,
    state: 'next',
    sessionId: null,
    links: [],
  });
  if (project === 'SessionHub') {
    const phase = 'Device testing';
    return [
      next(phase, 'iphone', 'Check the iPhone layout'),
      next(phase, 'foldable', 'Test the foldable layout'),
      {
        ...next(phase, 'publish', 'Publish the preview'),
        waits: ['iphone', 'foldable'].map((on) => ({
          on,
          by: null,
          reason: 'After both layout checks',
        })),
      },
    ];
  }
  if (project === 'Storefront')
    return [
      next('Checkout testing', 'guest', 'Test guest checkout'),
      next('Checkout testing', 'coupons', 'Verify discount codes'),
    ];
  return [];
}

function projectSteps(project: string, sessions: Session[]) {
  const steps = new Map(readyWork(project).map((step) => [step.id, step]));
  for (const s of sessions) {
    const archived = 'group' in s;
    const plan = archived ? s.plan : s.launch?.plan;
    const phase = archived ? s.group : groupTitle(s);
    for (const { id, title } of plan?.steps ?? [s]) {
      if (steps.get(id)?.owner) continue;
      steps.set(id, {
        ...steps.get(id),
        phase,
        id,
        title,
        links: [],
        state: status(s),
        sessionId: archived ? null : s.id,
        owner: archived ? undefined : s,
        archived,
      });
    }
  }
  return [...steps.values()];
}

export function Plan({ project, sessions, history, update, openSession, startSession }: Props) {
  const { colors, ui, styles } = useStyles();
  const [choice, setChoice] = useState<{ phase: string; step?: string }>();
  const rows = [...sessions, ...history];
  const steps = projectSteps(project.name, rows);
  const groups = new Map<string, Step[]>();
  for (const step of steps) {
    const members = groups.get(step.phase) ?? [];
    members.push(step);
    groups.set(step.phase, members);
  }
  const collapsed = project.collapsed ?? [];
  const ready = (step: Step) => rows.length > 0 && isReadyStep(step, steps);
  const choices = choice
    ? steps.filter(
        (s) => s.phase === choice.phase && (!choice.step || s.id === choice.step) && ready(s),
      )
    : [];
  return (
    <View>
      {Array.from(groups).map(([title, members]) => {
        const done = members.filter((s) => s.state === 'done').length;
        const open = !collapsed.includes(title);
        const state =
          done === members.length
            ? 'done'
            : members.some((s) => s.state === 'doing')
              ? 'doing'
              : members.some((s) => s.state === 'waiting')
                ? 'waiting'
                : 'next';
        return (
          <PhaseGroup
            key={title}
            title={title}
            done={done}
            total={members.length}
            state={state}
            open={open}
            action={
              members.some(ready) && (
                <Play title={title} onPress={() => setChoice({ phase: title })} />
              )
            }
            toggle={() =>
              update({
                ...project,
                collapsed: open ? [...collapsed, title] : collapsed.filter((t) => t !== title),
              })
            }
          >
            {members.map((step) => {
              const s = step.owner;
              if (s)
                return (
                  <Pressable
                    key={step.id}
                    accessibilityRole="button"
                    accessibilityLabel={'Open project step ' + step.title}
                    onPress={() => openSession(s)}
                    style={({ pressed }) => [styles.step, pressed && ui.pressed]}
                  >
                    <StateMark state={step.state} />
                    <View style={[ui.fill, styles.stepBody]}>
                      <Text style={ui.label}>{step.title}</Text>
                      <Text style={ui.detail}>
                        {repositoryLabel(s.destination)} · {s.agent}
                        {s.state === 'ended' ? ' · Stopped' : ''}
                      </Text>
                    </View>
                    <ChevronRight size={15} color={colors.icon} />
                  </Pressable>
                );
              const waiting = openWaits(step, steps)[0];
              return (
                <View key={step.id} style={styles.step}>
                  <StateMark state={waiting ? 'waiting' : step.state} />
                  <View style={[ui.fill, styles.stepBody]}>
                    <Text style={ui.label}>{step.title}</Text>
                    <Text style={ui.detail}>
                      {waiting?.reason ??
                        (step.archived
                          ? step.state === 'done'
                            ? 'Archived session'
                            : 'Unassigned'
                          : 'Ready')}
                    </Text>
                  </View>
                  {ready(step) && (
                    <Play
                      title={step.title}
                      onPress={() => setChoice({ phase: title, step: step.id })}
                    />
                  )}
                </View>
              );
            })}
          </PhaseGroup>
        );
      })}
      {choice && choices.length > 0 && (
        <StartProjectWork
          project={project.name}
          phase={choice.phase}
          steps={choices}
          single={!!choice.step}
          places={rows}
          cancel={() => setChoice(undefined)}
          start={(session) => {
            setChoice(undefined);
            startSession(session);
          }}
        />
      )}
    </View>
  );
}
const useStyles = createStyles(() =>
  StyleSheet.create({
    step: { flexDirection: 'row', alignItems: 'center', minHeight: 54, gap: 9 },
    stepBody: { gap: 3, paddingVertical: 8 },
  }),
);
