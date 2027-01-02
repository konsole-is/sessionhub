import { useEffect, useRef, type ComponentRef, type ReactNode, type RefObject } from 'react';
import {
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { ControlIcon } from './control-icon';
import { VoicePreview } from './voice-preview';
import { createStyles } from './theme';

type Props = TextInputProps & {
  voice: boolean;
  setVoice: (value: boolean) => void;
  editorRef?: RefObject<ComponentRef<typeof TextInput> | null>;
  containerStyle?: StyleProp<ViewStyle>;
  children?: ReactNode;
};

export function MessageInput({
  voice,
  setVoice,
  editorRef,
  containerStyle,
  style,
  children,
  onLayout,
  ...input
}: Props) {
  const { ui, styles } = useStyles();
  const local = useRef<ComponentRef<typeof TextInput>>(null);
  const editor = editorRef ?? local;
  const previous = useRef('');
  const web = Platform.OS === 'web';
  useEffect(() => {
    if (!voice) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setVoice(false);
    });
    return () => subscription?.remove();
  }, [voice, setVoice]);
  useEffect(() => () => setVoice(false), [setVoice]);

  function finish(cancel: boolean) {
    editor.current?.blur();
    if (cancel) input.onChangeText?.(previous.current);
    setVoice(false);
  }

  return (
    <View style={styles.box} onLayout={onLayout}>
      {voice && (
        <View style={styles.tools}>
          <Text style={ui.detail} accessibilityLiveRegion="polite">
            {web
              ? 'Voice preview · No audio recorded'
              : 'Use the keyboard mic to dictate. Tap Done to review.'}
          </Text>
          <View style={ui.row}>
            <VoicePreview />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel dictation"
              style={styles.cancel}
              onPress={() => finish(true)}
            >
              <Text style={ui.label}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      )}
      <View style={[styles.row, containerStyle]}>
        <TextInput {...input} ref={editor} style={[ui.fill, style]} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            web
              ? voice
                ? 'Stop voice preview'
                : 'Start voice preview'
              : voice
                ? 'Finish dictation'
                : 'Dictate message'
          }
          accessibilityState={{ selected: voice }}
          onPress={() => {
            if (voice) {
              finish(false);
              return;
            }
            previous.current = input.value ?? '';
            setVoice(true);
            editor.current?.focus();
          }}
          style={({ pressed }) => [ui.iconButton, voice && styles.active, pressed && ui.pressed]}
        >
          {voice && !web ? (
            <Text style={ui.label}>Done</Text>
          ) : (
            <ControlIcon name="mic" active={voice} />
          )}
        </Pressable>
        {children}
      </View>
    </View>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    box: { alignSelf: 'stretch' },
    row: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      backgroundColor: colors.raised,
      borderRadius: 10,
    },
    tools: { paddingHorizontal: 6, paddingTop: 4 },
    cancel: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
    active: { backgroundColor: colors.line },
  }),
);
