import { Pressable, StyleSheet, Text, View } from 'react-native';
import ArrowRight from 'lucide-react-native/icons/arrow-right';
import { Disclosure, ProjectMark } from './control-icon';
import { groupSessions, type Choice, type SampleSession } from './sessions';
import { SessionRow } from './session-row';
import { QuestionOptions } from './question-options';
import { createStyles } from './theme';

type Props = {
  sessions: SampleSession[];
  selected?: string;
  project?: string;
  attention?: boolean;
  searching: boolean;
  expanded: Record<string, boolean>;
  toggle: (key: string, open: boolean) => void;
  compact: boolean;
  openSession: (id: string) => void;
  openProject: (name: string) => void;
  choose: (choice: Choice) => void;
  clearDone: (rows: SampleSession[], now: number) => void;
  requestArchive: (rows: SampleSession[], project?: string) => void;
};
const kinds = ['Active', 'Done', 'Ended'] as const;
export function SessionList({
  sessions,
  selected,
  project,
  attention,
  compact,
  searching,
  expanded,
  toggle,
  openSession,
  openProject,
  choose,
  clearDone,
  requestArchive,
}: Props) {
  const { colors, ui, styles } = useStyles();
  const showRequests = !!attention || !!project;
  function list(rows: SampleSession[]) {
    return (
      <View style={attention ? styles.requests : styles.list}>
        {rows.map((session, i) => (
          <View
            key={session.id}
            style={[
              attention ? [styles.list, styles.request] : i ? ui.divider : undefined,
              selected === session.id && styles.selected,
            ]}
          >
            <SessionRow
              session={session}
              compact={compact}
              showProject={!project}
              showRequest={showRequests && session.state === 'needs_you'}
              selected={selected === session.id}
              onOpen={() => openSession(session.id)}
            />
            {showRequests && selected !== session.id && (
              <QuestionOptions session={session} onChoose={choose} inCard />
            )}
          </View>
        ))}
      </View>
    );
  }
  if (attention)
    return (
      <View style={styles.group}>
        <View style={[ui.row, { gap: 7 }]}>
          <Text accessibilityRole="header" style={[ui.label, { color: colors.attention }]}>
            Agent requests
          </Text>
          <Text style={ui.detail}>{sessions.length}</Text>
        </View>
        {list(sessions)}
      </View>
    );
  const groups = groupSessions(sessions);
  const projectKey = project + '/sessions';
  const showSessions = !project || searching || (expanded[projectKey] ?? true);
  const canFold = !searching && sessions.length > 0;
  return (
    <View>
      {project && (
        <View style={[ui.row, styles.project]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={project + ' sessions'}
            aria-expanded={canFold ? showSessions : undefined}
            disabled={!canFold}
            onPress={() => toggle(projectKey, !showSessions)}
            style={({ pressed }) => [ui.fill, styles.projectToggle, pressed && ui.pressed]}
          >
            <View style={[ui.row, styles.project]}>
              <ProjectMark />
              <Text style={[styles.heading, styles.projectName]} numberOfLines={1}>
                {project}
              </Text>
            </View>
            <View style={[ui.row, styles.project]}>
              <View style={styles.projectArrow}>
                {canFold && <Disclosure open={showSessions} />}
              </View>
              <Text style={ui.detail}>
                {sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}
              </Text>
            </View>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={'Open project ' + project}
            onPress={() => openProject(project)}
            style={({ pressed }) => [ui.row, styles.overview, pressed && ui.pressed]}
          >
            <Text style={ui.detail}>Overview</Text>
            <ArrowRight size={14} color={colors.muted} />
          </Pressable>
        </View>
      )}
      {showSessions && (
        <View
          role={project ? 'group' : undefined}
          accessibilityLabel={project ? project + ' sessions' : undefined}
          style={project && styles.projectSessions}
        >
          {kinds.map((name) => {
            const rows = groups[name];
            if (!rows.length) return null;
            const label = project && name === 'Ended' ? 'Stopped' : name;
            const key = (project ?? '') + '/' + name;
            const show = searching || (expanded[key] ?? name === 'Active');
            return (
              <View key={name}>
                <View style={[ui.row, name !== 'Active' && ui.divider]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      (project ? project + ' ' + label.toLowerCase() : label) + ' sessions'
                    }
                    aria-expanded={show}
                    disabled={searching}
                    onPress={() => toggle(key, !show)}
                    style={({ pressed }) => [
                      ui.row,
                      ui.fill,
                      styles.section,
                      pressed && ui.pressed,
                    ]}
                  >
                    {!searching && <Disclosure open={show} />}
                    <Text style={styles.sectionLabel}>{label}</Text>
                    <Text style={styles.sectionCount}>{rows.length}</Text>
                  </Pressable>
                  {name !== 'Active' && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        'Clear ' +
                        label.toLowerCase() +
                        ' sessions' +
                        (project ? ' in ' + project : '')
                      }
                      accessibilityHint={
                        name === 'Done'
                          ? 'Stop these sessions and move them to ' +
                            (project ? 'Stopped' : 'Ended')
                          : 'Review these sessions before archiving them'
                      }
                      onPress={() =>
                        name === 'Done'
                          ? clearDone(rows, Date.now())
                          : requestArchive(rows, project)
                      }
                      style={({ pressed }) => [styles.clear, pressed && ui.pressed]}
                    >
                      <Text style={styles.sectionLabel}>Clear</Text>
                    </Pressable>
                  )}
                </View>
                {show && list(rows)}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    selected: { backgroundColor: colors.sent, borderColor: colors.accent },
    group: { gap: 7 },
    projectName: { flex: 1, minWidth: 0 },
    project: { gap: 6 },
    projectToggle: { minHeight: 44, gap: 2, justifyContent: 'center' },
    projectArrow: { width: 22, alignItems: 'center' },
    overview: { gap: 4, paddingHorizontal: 4, minHeight: 44 },
    projectSessions: {
      marginLeft: 10,
      borderLeftWidth: 1,
      borderLeftColor: colors.line,
      paddingLeft: 15,
    },
    clear: {
      minWidth: 52,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 6,
    },
    section: { minHeight: 44, gap: 6, paddingHorizontal: 4 },
    sectionLabel: { color: colors.muted, fontSize: 13 },
    sectionCount: { fontSize: 12, color: colors.muted, fontVariant: ['tabular-nums'] },
    heading: { fontSize: 16, letterSpacing: -0.3, fontWeight: '600', color: colors.text },
    list: {
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: 12,
      overflow: 'hidden',
      marginBottom: 6,
    },
    requests: { gap: 6 },
    request: {
      backgroundColor: colors.prompt,
      borderColor: colors.attention + '55',
      marginBottom: 0,
    },
  }),
);
