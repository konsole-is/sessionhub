import { useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { Path, Svg } from './svg';
import { agents, type PlanSelection, type SampleSession } from './sessions';
import { createStyles } from './theme';

export function Play({ title, onPress }: { title: string; onPress: () => void }) {
  const { colors, ui } = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={'Start work on "' + title + '"'}
      style={({ pressed }) => [ui.iconButton, pressed && ui.pressed]}
      onPress={onPress}
    >
      <Svg width={20} height={20} viewBox="0 0 16 16" aria-hidden>
        <Path d="M5 3l9 5-9 5z" fill={colors.muted} />
      </Svg>
    </Pressable>
  );
}

type Place = Pick<SampleSession, 'computer' | 'destination'>;
const placeLabel = ({ computer, destination }: Place) => computer + ' · ' + destination.path;
type Props = PlanSelection & {
  project: string;
  single: boolean;
  places: Place[];
  cancel: () => void;
  start: (session: Omit<SampleSession, 'id'>) => void;
};

export function StartProjectWork({ project, phase, steps, single, places, cancel, start }: Props) {
  const { colors, ui, styles } = useStyles();
  const [selected, setSelected] = useState(() => steps.map((s) => s.id));
  const [place, setPlace] = useState(() => placeLabel(places[0]!));
  const [agent, setAgent] = useState(agents[0]!);
  const [picker, setPicker] = useState<'Repository' | 'Agent'>();
  const started = useRef(false);
  const repositories = new Map(places.map((row) => [placeLabel(row), row]));
  const chosen = steps
    .filter((s) => selected.includes(s.id))
    .map(({ id, title }) => ({ id, title }));
  const target = repositories.get(place);
  const enabled = chosen.length > 0 && !!target;
  const label = single ? steps[0]!.title : phase;
  const close = () => (picker ? setPicker(undefined) : cancel());
  function begin() {
    if (!chosen.length || !target || started.current) return;
    started.current = true;
    start({
      title: chosen.length > 1 ? phase : chosen[0]!.title,
      project,
      computer: target.computer,
      destination: target.destination,
      agent,
      state: 'working',
      updated: 'Now',
      message: 'Preview created. No agent is connected.',
      launch: {
        plan: { phase, steps: chosen },
        prompt:
          'Work on ' +
          phase +
          ' in ' +
          project +
          '.\n' +
          chosen.map((s) => '• ' + s.title).join('\n'),
      },
    });
  }
  const options = picker === 'Repository' ? [...repositories.keys()] : agents;
  return (
    <Modal transparent onRequestClose={close}>
      <View style={styles.overlay}>
        <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill} />
        <View style={styles.sheet} accessibilityViewIsModal onAccessibilityEscape={close}>
          <View style={[ui.row, styles.header]}>
            <Text style={[ui.title, ui.fill]} accessibilityRole="header">
              {picker ?? label}
            </Text>
            <Pressable accessibilityRole="button" style={styles.cancel} onPress={close}>
              <Text style={ui.label}>{picker ? 'Back' : 'Cancel'}</Text>
            </Pressable>
          </View>
          <ScrollView key={picker ?? 'steps'} contentContainerStyle={styles.content}>
            {picker ? (
              options.map((option) => {
                const checked = (picker === 'Repository' ? place : agent) === option;
                return (
                  <Pressable
                    key={option}
                    accessibilityRole="radio"
                    aria-checked={checked}
                    accessibilityLabel={option}
                    onPress={() => {
                      if (picker === 'Repository') setPlace(option);
                      else setAgent(option);
                      setPicker(undefined);
                    }}
                    style={[ui.row, styles.row]}
                  >
                    <Text style={[ui.fill, ui.body]}>{option}</Text>
                    {checked && <Check size={18} color={colors.text} />}
                  </Pressable>
                );
              })
            ) : (
              <>
                <Text style={ui.detail}>
                  {project} · {single ? phase : 'Choose steps for one session'}
                </Text>
                {!single &&
                  steps.map((s) => {
                    const checked = selected.includes(s.id);
                    return (
                      <Pressable
                        key={s.id}
                        accessibilityRole="checkbox"
                        aria-checked={checked}
                        accessibilityLabel={s.title}
                        style={[ui.row, styles.row]}
                        onPress={() =>
                          setSelected(
                            checked ? selected.filter((id) => id !== s.id) : [...selected, s.id],
                          )
                        }
                      >
                        <View style={[styles.box, checked && styles.checked]}>
                          {checked && <Check size={15} strokeWidth={2.5} color={colors.onAccent} />}
                        </View>
                        <Text style={[ui.fill, ui.body]}>{s.title}</Text>
                      </Pressable>
                    );
                  })}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Choose project repository"
                  onPress={() => setPicker('Repository')}
                  style={[ui.row, styles.row, ui.divider]}
                >
                  <View style={ui.fill}>
                    <Text style={ui.detail}>Repository</Text>
                    <Text style={ui.label}>{place}</Text>
                  </View>
                  <ChevronRight size={16} color={colors.icon} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Choose project agent"
                  onPress={() => setPicker('Agent')}
                  style={[ui.row, styles.row, ui.divider]}
                >
                  <Text style={[ui.detail, ui.fill]}>Agent</Text>
                  <Text style={ui.label}>{agent}</Text>
                  <ChevronRight size={16} color={colors.icon} />
                </Pressable>
              </>
            )}
          </ScrollView>
          {!picker && (
            <View style={styles.footer}>
              <Pressable
                accessibilityRole="button"
                disabled={!enabled}
                accessibilityState={{ disabled: !enabled }}
                onPress={begin}
                style={({ pressed }) => [
                  styles.start,
                  !enabled && styles.disabled,
                  pressed && ui.pressed,
                ]}
              >
                <Text style={[ui.label, { color: colors.onAccent }]}>
                  {chosen.length > 1 ? 'Start ' + chosen.length + ' steps' : 'Start'}
                </Text>
              </Pressable>
              <Text style={ui.detail}>Preview only. No agent is connected.</Text>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: '#0009',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 16,
    },
    sheet: {
      backgroundColor: colors.panel,
      width: '100%',
      maxWidth: 440,
      maxHeight: '92%',
      borderRadius: 14,
      borderColor: colors.line,
      borderWidth: 1,
    },
    header: {
      paddingLeft: 16,
      paddingRight: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
      minHeight: 52,
    },
    cancel: { minHeight: 44, paddingHorizontal: 4, justifyContent: 'center' },
    content: { padding: 16, paddingBottom: 8, gap: 5 },
    footer: { paddingHorizontal: 16, paddingBottom: 16, paddingTop: 6, gap: 4 },
    disabled: { opacity: 0.4 },
    row: { minHeight: 44, paddingVertical: 8 },
    box: {
      width: 18,
      height: 18,
      borderWidth: 1,
      borderRadius: 4,
      borderColor: colors.icon,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checked: { backgroundColor: colors.accentFill, borderColor: colors.accent },
    start: {
      minHeight: 44,
      backgroundColor: colors.accentFill,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 5,
    },
  }),
);
