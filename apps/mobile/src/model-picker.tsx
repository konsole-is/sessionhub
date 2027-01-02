import type { ResultOf } from '@sessionhub/protocol';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Check from 'lucide-react-native/icons/check';
import { agentMarks } from '../../desktop/src/shared/agent-marks';
import type { SampleSession } from './sessions';
import { Path, Svg } from './svg';
import { createStyles } from './theme';

type SampleProvider = {
  mark: (typeof agentMarks)[keyof typeof agentMarks];
  models: ResultOf<'agents.models'>;
};

const sampleProviders = new Map<string, SampleProvider>([
  [
    'Codex',
    {
      mark: agentMarks.codex,
      models: [
        { value: 'gpt-5.4', label: 'GPT-5.4' },
        { value: 'gpt-5.4-mini', label: 'GPT-5.4 mini' },
        { value: 'gpt-5.3-codex', label: 'GPT-5.3-Codex' },
      ],
    },
  ],
  [
    'Claude',
    {
      mark: agentMarks.claude,
      models: [
        { value: 'sonnet', label: 'Sonnet' },
        { value: 'opus', label: 'Opus' },
        { value: 'haiku', label: 'Haiku' },
      ],
    },
  ],
  [
    'Antigravity',
    {
      mark: agentMarks.gemini,
      models: [
        { value: 'gemini-pro', label: 'Gemini Pro' },
        { value: 'gemini-flash', label: 'Gemini Flash' },
      ],
    },
  ],
]);

const menuWidth = 230;
const edge = 8;

type Props = {
  session: SampleSession;
  onChange: (model: string) => void;
};

export function ModelPicker({ session, onChange }: Props) {
  const { colors, ui, styles } = useStyles();
  const { width, height } = useWindowDimensions();
  const trigger = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; bottom: number }>();
  const provider = sampleProviders.get(session.agent);
  const models = provider?.models;
  const current = session.activeModel
    ? models?.find((model) => model.value === session.activeModel)
    : models?.[0];
  function dismiss() {
    setOpen(false);
    setPosition(undefined);
  }

  useEffect(() => {
    if (!open) return;
    let active = true;
    function align() {
      trigger.current?.measureInWindow((x, y) => {
        if (!active) return;
        setPosition({
          left: Math.max(edge, Math.min(x, width - menuWidth - edge)),
          bottom: Math.max(edge, Math.min(height - y + 2, height - 160)),
        });
      });
    }
    align();
    const keyboard = Keyboard.addListener('keyboardDidHide', align);
    return () => {
      active = false;
      keyboard.remove();
    };
  }, [open, width, height]);

  if (!provider || !current)
    return session.activeModel ? (
      <Text style={styles.name} numberOfLines={1}>
        {session.activeModel}
      </Text>
    ) : null;

  const title = session.agent + ' model';
  const { mark } = provider;
  return (
    <>
      <Pressable
        ref={trigger}
        accessibilityRole="button"
        accessibilityLabel={'Change model, ' + current.label}
        aria-expanded={open}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        style={styles.target}
      >
        {({ pressed }) => (
          <View style={[ui.row, styles.trigger, (open || pressed) && styles.active]}>
            <Svg width={16} height={16} viewBox="0 0 24 24" aria-hidden>
              <Path
                d={mark.path}
                fill={mark.color === 'currentColor' ? colors.text : mark.color}
                fillRule={mark.fillRule}
              />
            </Svg>
            <Text style={[ui.label, styles.model]} numberOfLines={1}>
              {current.label}
            </Text>
          </View>
        )}
      </Pressable>
      {open && position && (
        <Modal transparent onRequestClose={dismiss}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss model picker"
            style={StyleSheet.absoluteFill}
            onPress={dismiss}
          />
          <View
            style={[styles.menu, position, { maxHeight: height - position.bottom - edge }]}
            accessibilityViewIsModal
            onAccessibilityEscape={dismiss}
            accessibilityRole="radiogroup"
            accessibilityLabel={title}
          >
            <Text style={[ui.detail, styles.title]}>{title}</Text>
            <ScrollView keyboardShouldPersistTaps="handled">
              {provider.models.map(({ value, label }) => {
                const checked = value === current.value;
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityLabel={label}
                    aria-checked={checked}
                    onPress={() => {
                      dismiss();
                      if (!checked) onChange(value);
                    }}
                    style={({ pressed }) => [ui.row, styles.option, pressed && ui.pressed]}
                  >
                    <Text style={[ui.fill, checked ? ui.label : styles.name]}>{label}</Text>
                    {checked && <Check size={15} color={colors.text} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </Modal>
      )}
    </>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    target: { minHeight: 44, justifyContent: 'center', flexShrink: 1 },
    trigger: {
      minHeight: 30,
      paddingVertical: 5,
      paddingHorizontal: 10,
      gap: 7,
      backgroundColor: colors.raised,
      borderRadius: 9,
      borderWidth: 1,
      borderColor: colors.line,
    },
    active: { backgroundColor: colors.line, borderColor: colors.icon },
    model: { flexShrink: 1 },
    name: { fontSize: 13, color: colors.text, flexShrink: 1 },
    menu: {
      position: 'absolute',
      width: menuWidth,
      maxWidth: '95%',
      paddingHorizontal: 12,
      paddingBottom: 4,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
      boxShadow: '0 4px 20px #0003',
    },
    title: {
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    option: { minHeight: 44, paddingVertical: 8 },
  }),
);
