import { type ComponentRef, useRef } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import Expand from 'lucide-react-native/icons/expand';
import type { Choice, SampleSession } from './sessions';
import { QuestionOptions } from './question-options';
import { SessionState } from './session-row';
import { MessageInput } from './message-input';
import { ModelPicker } from './model-picker';
import { createStyles } from './theme';

export type ChatProps = {
  session: SampleSession;
  draft: string;
  onDraft: (text: string) => void;
  onModelChange: (model: string) => void;
  onSend: (text: string) => void;
  onChoose: (choice: Choice) => void;
  onActivate: () => void;
};
type Props = ChatProps & {
  wide: boolean;
  fullWidth: boolean;
  compact: boolean;
  openImage: () => void;
  voice: boolean;
  setVoice: (value: boolean) => void;
  showOptions: boolean;
};
export function Conversation({
  session,
  draft,
  onDraft,
  onSend,
  onChoose,
  onModelChange,
  onActivate,
  wide,
  fullWidth,
  compact,
  voice,
  setVoice,
  openImage,
  showOptions,
}: Props) {
  const { colors, ui, styles } = useStyles();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const lastReplyCount = useRef(0);
  const { attachment, replies } = session;
  const readingWidth = !fullWidth && styles.readingWidth;
  return (
    <>
      <ScrollView
        ref={scroll}
        contentContainerStyle={[styles.messages, readingWidth]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onContentSizeChange={() => {
          const count = replies?.length ?? 0;
          if (count > lastReplyCount.current) scroll.current?.scrollToEnd();
          lastReplyCount.current = count;
        }}
      >
        {session.launch && (
          <Text selectable style={[ui.body, styles.reply]}>
            {session.launch.prompt}
          </Text>
        )}
        <View style={ui.row}>
          <Text style={ui.label}>{session.agent}</Text>
          <SessionState session={session} />
        </View>
        <Text selectable style={[ui.body, !compact && styles.comfortable]}>
          {session.message}
        </Text>
        {attachment && (
          <Pressable
            accessibilityRole="button"
            onPress={openImage}
            style={({ pressed }) => [
              styles.attachment,
              wide && styles.wideAttachment,
              pressed && ui.pressed,
            ]}
          >
            <Image
              source={attachment.source}
              resizeMode="contain"
              style={wide ? (fullWidth ? styles.fullPreview : styles.previewImage) : styles.thumb}
            />
            <View style={[ui.row, wide ? styles.caption : ui.fill]}>
              <Text style={[ui.fill, ui.label]}>{attachment.name}</Text>
              <Expand size={18} color={colors.accent} />
            </View>
          </Pressable>
        )}
        {showOptions && <QuestionOptions session={session} onChoose={onChoose} disabled={voice} />}
        {session.updates?.map((message) => (
          <View key={message} style={styles.update}>
            <Text style={ui.label}>{session.agent}</Text>
            <Text selectable style={[ui.body, !compact && styles.comfortable]}>
              {message}
            </Text>
          </View>
        ))}
        {replies?.map((message, i) => (
          <Text key={i} selectable style={[ui.body, !compact && styles.comfortable, styles.reply]}>
            {message}
          </Text>
        ))}
      </ScrollView>
      <AgentComposer
        {...{
          session,
          draft,
          onDraft,
          onModelChange,
          onSend,
          onActivate,
          compact,
          voice,
          setVoice,
          fullWidth,
        }}
      />
    </>
  );
}

export type ComposerProps = Omit<ChatProps, 'onChoose'> & {
  compact: boolean;
  voice: boolean;
  setVoice: (value: boolean) => void;
  fullWidth: boolean;
  screenWidth?: number;
};

export function AgentComposer({
  session,
  draft,
  onDraft,
  onModelChange,
  onSend,
  onActivate,
  compact,
  voice,
  setVoice,
  fullWidth,
  screenWidth,
}: ComposerProps) {
  const { colors, ui, styles } = useStyles();
  const column = screenWidth ? { width: screenWidth - 20 } : undefined;
  if (session.state === 'ended')
    return (
      <View style={[ui.divider, styles.footer, column && { ...column, alignSelf: 'flex-end' }]}>
        <Text style={ui.detail}>Session ended · Read only</Text>
      </View>
    );
  const text = draft.trim();
  const canSend = !voice && text.length > 0;

  const readingWidth = !fullWidth && styles.readingWidth;
  return (
    <View style={[ui.divider, styles.footer, readingWidth, !!screenWidth && styles.spread]}>
      {!voice && (
        <View style={[ui.row, styles.modelRow, column]}>
          <ModelPicker session={session} onChange={onModelChange} />
          <Text style={[ui.detail, styles.local]}>Local preview</Text>
        </View>
      )}
      <View style={[{ alignSelf: 'stretch' }, column, !!screenWidth && { marginLeft: 'auto' }]}>
        <MessageInput
          voice={voice}
          setVoice={setVoice}
          containerStyle={styles.composer}
          value={draft}
          onFocus={onActivate}
          onChangeText={onDraft}
          accessibilityLabel="Reply to agent"
          placeholder={'Reply to ' + session.agent + '…'}
          placeholderTextColor={colors.muted}
          multiline
          numberOfLines={1}
          style={[ui.body, !compact && styles.comfortable, styles.input]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send reply"
            accessibilityState={{ disabled: !canSend }}
            disabled={!canSend}
            onPress={() => onSend(text)}
            style={({ pressed }) => [
              ui.iconButton,
              { backgroundColor: canSend ? colors.accentFill : colors.line },
              pressed && ui.pressed,
            ]}
          >
            <ArrowUp size={22} color={canSend ? colors.onAccent : colors.muted} />
          </Pressable>
        </MessageInput>
      </View>
    </View>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    spread: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    update: { gap: 5, paddingTop: 6 },
    comfortable: { fontSize: 16, lineHeight: 23 },
    readingWidth: { maxWidth: 760 },
    messages: { gap: 12, padding: 14, width: '100%', alignSelf: 'center' },
    attachment: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 12,
      backgroundColor: colors.raised,
      borderRadius: 16,
    },
    thumb: { width: 54, height: 54, borderRadius: 14 },
    wideAttachment: { flexDirection: 'column', padding: 12 },
    fullPreview: { width: '100%', aspectRatio: 2.5, maxHeight: 300 },
    previewImage: { width: '70%', maxWidth: 158, aspectRatio: 1, borderRadius: 28 },
    caption: { alignSelf: 'stretch' },
    reply: {
      alignSelf: 'flex-end',
      maxWidth: '90%',
      backgroundColor: colors.sent,
      padding: 11,
      borderRadius: 14,
    },
    footer: {
      paddingHorizontal: 10,
      paddingVertical: 7,
      alignItems: 'center',
      width: '100%',
      alignSelf: 'center',
    },
    modelRow: { alignSelf: 'stretch', minHeight: 36, marginTop: -7 },
    local: { marginLeft: 'auto', paddingRight: 9 },
    composer: {
      gap: 8,
      borderRadius: 26,
      padding: 3,
      paddingLeft: 13,
    },
    input: { paddingVertical: 10, maxHeight: 120 },
  }),
);
