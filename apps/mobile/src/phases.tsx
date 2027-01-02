import { Pressable, StyleSheet, Text, View } from 'react-native';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import CircleDot from 'lucide-react-native/icons/circle-dot';
import Circle from 'lucide-react-native/icons/circle';
import type { SampleSession } from './sessions';
import { gitNumbers } from './git-items';
import { isDone } from '../../desktop/src/shared/session-state';
import type { Work, SessionView, UpdateView } from './session-work';
import { createStyles } from './theme';
import type { ReactNode } from 'react';
import FileCode from 'lucide-react-native/icons/file-code-2';
import GitPullRequest from 'lucide-react-native/icons/git-pull-request';
import CirclePause from 'lucide-react-native/icons/circle-pause';

type Step = { title: string; children?: string[]; pull?: number; file?: string };
type Phase = { title: string; done: number; steps: Step[] };

function sessionPhases(work: Work, session: SampleSession): Phase[] {
  const plan = session.launch?.plan;
  if (plan)
    return [
      { title: plan.phase, done: isDone(session) ? plan.steps.length : 0, steps: plan.steps },
    ];
  if (work.branch === 'feat/app-icon')
    return [
      {
        title: 'Prepare the artwork',
        done: 2,
        steps: [
          {
            title: 'Set the icon safe area',
            children: [
              'Fit the octopus inside the Android mask',
              'Check the circle and squircle crops',
            ],
            pull: 82,
          },
          {
            title: work.steps[0]!,
            children: ['Remove the alpha channel', 'Export the Android foreground'],
            pull: 83,
          },
        ],
      },
      {
        title: 'Check the home screen previews',
        done: 1,
        steps: [
          {
            title: work.steps[1]!,
            children: ['Compare 40, 60 and 76 px', 'Verify the home screen label'],
          },
          {
            title: work.steps[2]!,
            children: ['Review the pink octopus', 'Approve the release candidate'],
            pull: 84,
            file: work.files[0]?.path,
          },
        ],
      },
      {
        title: 'Ship the preview',
        done: 0,
        steps: [
          {
            title: 'Build the device previews',
            children: ['Install on iPhone', 'Check the launcher on a foldable'],
          },
          {
            title: 'Publish the test build',
            children: ['Update release notes', 'Send the build to testers'],
          },
        ],
      },
    ];
  if (!work.steps.length) return [];
  return [
    {
      title: session.id === 'search' ? 'Verify the search results' : 'Implementation and review',
      done: isDone(session) ? work.steps.length : work.steps.length - 1,
      steps: work.steps.map((title, i) => ({
        title,
        ...(i === work.steps.length - 1
          ? { pull: gitNumbers(session).pull, file: work.files[0]?.path }
          : {}),
      })),
    },
  ];
}

export function completedStepTitles(work: Work, session: SampleSession) {
  return sessionPhases(work, session).flatMap(({ steps, done }) =>
    steps.slice(0, done).map((step) => step.title),
  );
}

export type Progress = 'done' | 'doing' | 'waiting' | 'next';
const marks = {
  done: [CircleCheck, 'success'],
  doing: [CircleDot, 'accent'],
  waiting: [CirclePause, 'attention'],
  next: [Circle, 'faint'],
} as const;
export function StateMark({ state }: { state: Progress }) {
  const { colors } = useStyles();
  const [Icon, color] = marks[state];
  return <Icon size={15} color={colors[color]} />;
}
export function PhaseGroup({
  title,
  state,
  done,
  total,
  open,
  toggle,
  action,
  children,
}: {
  title: string;
  state: Progress;
  done: number;
  total: number;
  open: boolean;
  toggle: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { colors, ui, styles } = useStyles();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <View>
      <View style={styles.heading}>
        <Pressable
          accessibilityRole="button"
          aria-expanded={open}
          style={({ pressed }) => [styles.header, pressed && styles.pressed]}
          onPress={toggle}
        >
          <Chevron size={15} color={colors.icon} />
          <StateMark state={state} />
          <Text style={[ui.fill, ui.label, styles.name]}>{title}</Text>
          <Text style={[ui.detail, styles.count, state === 'doing' && { color: colors.accent }]}>
            {done}/{total}
          </Text>
        </Pressable>
        {action}
      </View>
      {state === 'doing' && total > 0 && (
        <View style={styles.track}>
          <View style={[styles.bar, { width: `${(done / total) * 100}%` }]} />
        </View>
      )}
      {open && <View style={styles.steps}>{children}</View>}
    </View>
  );
}

export type PhaseProps = {
  work: Work;
  session: SampleSession;
  view: SessionView;
  update: UpdateView;
  openPull: (id: number) => void;
  openFile: (file: string) => void;
};
export function Phases({ work, session, view, update, openPull, openFile }: PhaseProps) {
  const { colors, ui, styles } = useStyles();
  const phases = sessionPhases(work, session);
  if (!phases.length) return <Text style={ui.detail}>No phases yet.</Text>;
  const active = session.state === 'ended' ? -1 : phases.findIndex((p) => p.done < p.steps.length);
  const expanded = view.expandedPhases ?? [phases[Math.max(active, 0)]!.title];
  return (
    <View>
      {phases.map(({ title, done, steps }, index) => {
        const open = expanded.includes(title);
        const state = done === steps.length ? 'done' : active === index ? 'doing' : 'next';
        return (
          <PhaseGroup
            key={title}
            title={title}
            state={state}
            done={done}
            total={steps.length}
            open={open}
            toggle={() =>
              update({
                expandedPhases: open
                  ? expanded.filter((name) => name !== title)
                  : [...expanded, title],
              })
            }
          >
            {steps.map(({ title, children, pull, file }, i) => {
              const waiting = session.state === 'needs_you' || session.state === 'waiting';
              const progress =
                i < done
                  ? 'done'
                  : index === active && i === done
                    ? waiting
                      ? 'waiting'
                      : 'doing'
                    : 'next';
              return (
                <View key={title} style={styles.step}>
                  <StateMark state={progress} />
                  <View style={[ui.fill, styles.body]}>
                    <Text
                      style={[
                        ui.label,
                        styles.itemTitle,
                        {
                          color:
                            progress === 'next'
                              ? colors.muted
                              : progress === 'done'
                                ? colors.text
                                : colors[marks[progress][1]],
                        },
                      ]}
                    >
                      {title}
                    </Text>
                    {children?.map((child) => (
                      <Text key={child} style={ui.detail}>
                        {child}
                      </Text>
                    ))}
                    {(pull || file) && (
                      <View style={styles.links}>
                        {pull && (
                          <Pressable
                            accessibilityRole="button"
                            style={styles.link}
                            onPress={() => openPull(pull)}
                          >
                            <GitPullRequest size={14} color={colors.success} />
                            <Text style={styles.linkText}>Pull request #{pull}</Text>
                          </Pressable>
                        )}
                        {file && (
                          <Pressable
                            accessibilityRole="button"
                            style={styles.link}
                            onPress={() => openFile(file)}
                          >
                            <FileCode size={14} color={colors.icon} />
                            <Text style={styles.linkText}>{file}</Text>
                          </Pressable>
                        )}
                      </View>
                    )}
                  </View>
                </View>
              );
            })}
          </PhaseGroup>
        );
      })}
    </View>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    heading: { flexDirection: 'row', alignItems: 'center' },
    header: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      gap: 8,
      paddingVertical: 6,
    },
    pressed: { backgroundColor: colors.raised },
    name: { fontWeight: '500', lineHeight: 18 },
    count: { fontVariant: ['tabular-nums'] },
    track: {
      height: 3,
      marginLeft: 46,
      marginBottom: 8,
      backgroundColor: colors.line,
      borderRadius: 2,
    },
    bar: { height: 3, backgroundColor: colors.accent, borderRadius: 2 },
    steps: {
      marginLeft: 30,
      paddingLeft: 14,
      borderLeftWidth: 1,
      borderColor: colors.line,
      marginBottom: 6,
    },
    step: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 6 },
    itemTitle: { fontWeight: '500', lineHeight: 16 },
    body: { gap: 4 },
    links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
    link: { flexDirection: 'row', minHeight: 40, alignItems: 'center', gap: 5 },
    linkText: { fontSize: 12, color: colors.accent },
  }),
);
