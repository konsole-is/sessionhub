import { repositoryLabel } from './repositories';
import FolderGit from 'lucide-react-native/icons/folder-git-2';
import Folder from 'lucide-react-native/icons/folder';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  AppState,
  Platform,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { isDone } from '../../desktop/src/shared/session-state';
import { questionOptions, sessionGroup, type SampleSession } from './sessions';
import { createStyles } from './theme';

const states = {
  needs_you: 'Needs you',
  working: 'Working',
  waiting: 'Waiting',
  idle: 'Idle',
  ended: 'Ended',
  done: 'Done',
} as const;

function WorkingDot() {
  const { colors, styles } = useStyles();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    let active = AppState.currentState === 'active';
    let reduced = true;
    const options = { duration: 800, useNativeDriver: Platform.OS !== 'web', isInteraction: false };
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { ...options, toValue: 0.35 }),
        Animated.timing(opacity, { ...options, toValue: 1 }),
      ]),
    );
    function sync() {
      if (active && !reduced) {
        pulse.reset();
        pulse.start();
      } else {
        pulse.stop();
        opacity.setValue(1);
      }
    }
    function motion(value: boolean) {
      reduced = value;
      sync();
    }
    const state = AppState.addEventListener('change', (value) => {
      active = value === 'active';
      sync();
    });
    const preference = AccessibilityInfo.addEventListener('reduceMotionChanged', motion);
    void AccessibilityInfo.isReduceMotionEnabled().then(motion);
    return () => {
      active = false;
      state?.remove();
      preference?.remove();
      pulse.stop();
    };
  }, [opacity]);
  return (
    <Animated.View style={[styles.dot, { opacity, backgroundColor: colors.states.working }]} />
  );
}
function StateDot({ session }: { session: SampleSession }) {
  const { colors, styles } = useStyles();
  const done = isDone(session);
  if (session.state === 'working') return <WorkingDot />;
  if (session.state === 'waiting')
    return <View style={[styles.dot, { borderWidth: 2, borderColor: colors.states.waiting }]} />;
  if (session.state === 'ended')
    return (
      <View
        style={[
          styles.dot,
          { borderWidth: 1, borderColor: done ? colors.states.done : colors.states.ended },
        ]}
      />
    );
  return (
    <View
      style={[
        styles.dot,
        {
          backgroundColor:
            session.state === 'needs_you' ? colors.states['needs-you'] : colors.states.idle,
        },
      ]}
    >
      {done && <View style={styles.ring} />}
    </View>
  );
}

export function SessionState({
  session,
  inProject = false,
}: {
  session: SampleSession;
  inProject?: boolean;
}) {
  const { colors, ui, styles } = useStyles();
  const state = sessionGroup(session) === 'Done' ? 'done' : session.state;
  const label = states[state];
  const color =
    state === 'ended'
      ? colors.muted
      : state === 'needs_you'
        ? colors.attention
        : colors.states[state];
  return (
    <View style={styles.state}>
      <StateDot session={session} />
      <Text style={[ui.detail, { color }]}>
        {inProject && label === 'Ended' ? 'Stopped' : label}
      </Text>
    </View>
  );
}

type RowProps = {
  session: SampleSession;
  showProject: boolean;
  showRequest: boolean;
  selected: boolean;
  compact: boolean;
  onOpen: () => void;
};

export function SessionRow({
  session,
  showProject,
  showRequest,
  selected,
  onOpen,
  compact,
}: RowProps) {
  const { colors, ui, styles } = useStyles();
  const RepoIcon = session.destination.kind === 'folder' ? Folder : FolderGit;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onOpen}
      style={({ pressed }) => [
        styles.row,
        compact && styles.compact,
        showRequest && !selected && questionOptions(session).length > 0 && styles.withOptions,
        pressed && ui.pressed,
      ]}
    >
      <View style={[styles.body, compact && { gap: 3 }]}>
        <View style={ui.row}>
          {showProject && session.project && showRequest ? (
            <View style={[ui.fill, styles.state]}>
              <StateDot session={session} />
              <Text style={[ui.label, ui.fill, { color: colors.attention }]}>
                {session.project}
              </Text>
            </View>
          ) : (
            <SessionState session={session} inProject={!showProject} />
          )}
          {showProject && session.project && !showRequest && (
            <Text style={[ui.detail, ui.fill]} numberOfLines={1}>
              {session.project}
            </Text>
          )}
          <Text style={styles.time}>{session.updated}</Text>
        </View>
        <Text style={[ui.title, !compact && { fontSize: 17 }]}>{session.title}</Text>
        {showRequest && (
          <Text style={[styles.question, compact && { fontSize: 13, lineHeight: 18 }]}>
            {session.message}
          </Text>
        )}
        <View style={styles.meta}>
          <RepoIcon size={13} color={colors.icon} />
          <Text style={ui.detail}>{repositoryLabel(session.destination)}</Text>
          <Text style={ui.detail}>
            · {session.agent} · {session.computer}
          </Text>
        </View>
      </View>
      {showRequest && session.attachment ? (
        <Image
          source={session.attachment.source}
          style={[styles.thumb, compact && { width: 42, height: 42 }]}
        />
      ) : (
        <ChevronRight color={colors.faint} size={18} />
      )}
    </Pressable>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4, rowGap: 2 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 14,
      gap: 12,
    },
    body: { flex: 1, gap: 5 },
    compact: { paddingVertical: 9, paddingHorizontal: 12, gap: 9 },
    withOptions: { paddingBottom: 2 },
    time: { marginLeft: 'auto', fontSize: 12, color: colors.muted },
    question: { fontSize: 15, lineHeight: 20, color: colors.text },
    thumb: { width: 54, height: 54, borderRadius: 13 },
    state: { flexDirection: 'row', gap: 6, alignItems: 'center' },
    dot: { width: 8, height: 8, borderRadius: 4 },
    ring: {
      position: 'absolute',
      top: -2,
      left: -2,
      width: 12,
      height: 12,
      borderWidth: 2,
      borderRadius: 6,
      borderColor: colors.states.done,
      opacity: 0.4,
    },
  }),
);
