import type { PaneSplit } from './pane-layout';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SampleSession } from './sessions';
import { repositoryLabel } from './repositories';
import { createStyles } from './theme';

export type ArchiveRequest = { rows: SampleSession[]; project?: string };

export function ClearSessions({
  rows,
  pane,
  project,
  cancel,
  confirm,
}: ArchiveRequest & { pane?: PaneSplit; cancel: () => void; confirm: () => void }) {
  const { colors, ui, styles } = useStyles();
  const title =
    'Clear ' +
    rows.length +
    (project ? ' stopped' : ' ended') +
    (rows.length === 1 ? ' session?' : ' sessions?');
  return (
    <Modal transparent onRequestClose={cancel}>
      <View style={styles.overlay}>
        <Pressable accessible={false} onPress={cancel} style={StyleSheet.absoluteFill} />
        <View
          style={[
            ui.card,
            styles.dialog,
            pane && {
              maxWidth: pane.width - 32,
              transform: [{ translateX: -(pane.width + pane.gap) / 2 }],
            },
          ]}
          accessibilityViewIsModal
          onAccessibilityEscape={cancel}
        >
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            <Text style={ui.body}>
              {project
                ? 'This archives the listed sessions in ' + project + '.'
                : 'This archives the listed sessions.'}{' '}
              You can’t undo this. Running sessions stay open and projects keep their finished
              steps.
            </Text>
            {rows.map((s) => (
              <View key={s.id} style={[ui.divider, styles.row]}>
                <Text style={ui.label}>{s.title}</Text>
                <Text style={ui.detail}>
                  {[!project && s.project, repositoryLabel(s.destination), s.computer]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
            ))}
            <Text style={ui.detail}>Reload the preview to reset the sample data.</Text>
          </ScrollView>
          <View style={ui.row}>
            <Pressable
              accessibilityRole="button"
              onPress={cancel}
              style={({ pressed }) => [ui.fill, styles.button, pressed && ui.pressed]}
            >
              <Text style={ui.label}>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={confirm}
              style={({ pressed }) => [
                ui.fill,
                styles.button,
                styles.danger,
                pressed && ui.pressed,
              ]}
            >
              <Text style={[ui.label, { color: colors.danger }]}>Clear</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
const useStyles = createStyles(({ colors, ui }) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      padding: 16,
      backgroundColor: '#0009',
      alignItems: 'center',
      justifyContent: 'center',
    },
    dialog: { width: '100%', maxWidth: 400, maxHeight: '90%', padding: 16 },
    content: { gap: 10, paddingBottom: 4 },
    title: { ...ui.title, fontSize: 17 },
    row: { gap: 3, paddingTop: 10 },
    button: {
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 10,
      backgroundColor: colors.raised,
    },
    danger: { backgroundColor: colors.removed },
  }),
);
