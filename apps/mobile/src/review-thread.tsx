import { useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import Check from 'lucide-react-native/icons/check';
import { MessageInput } from './message-input';
import { backFromGit } from './git-items';
import type { ReviewThread, ThreadState, ReviewSide, Discussion } from './review-threads';
import type { SessionView, UpdateView, Work } from './session-work';
import { TabBar } from './view-controls';
import { createStyles } from './theme';

type Props = {
  agent: string;
  work: Work;
  number: number;
  thread: ReviewThread | Discussion;
  view: SessionView;
  update: UpdateView;
  canFix: boolean;
  readOnly: boolean;
  canOpenFile: boolean;
};
const actions = {
  reply: ['Post this reply to GitHub?', 'Post to GitHub'],
  resolve: ['Resolve this thread on GitHub?', 'Confirm resolve'],
  reopen: ['Reopen this thread on GitHub?', 'Confirm reopen'],
  fix: ['Send this thread to the agent?', 'Confirm fix'],
} as const;
type Action = keyof typeof actions;

function ReviewConfirmation({
  action,
  location,
  body,
  close,
  confirm,
}: {
  action: Action;
  location: string;
  body: string;
  close: () => void;
  confirm: () => void;
}) {
  const { ui, styles } = useStyles();
  const [title, label] = actions[action];
  return (
    <Modal transparent onRequestClose={close}>
      <View style={styles.overlay}>
        <View
          style={styles.dialog}
          accessibilityLabel="Confirm GitHub action"
          accessibilityViewIsModal
          onAccessibilityEscape={close}
        >
          <ScrollView contentContainerStyle={styles.confirmText}>
            <Text accessibilityRole="header" style={ui.title}>
              {title}
            </Text>
            <Text style={ui.code}>{location}</Text>
            {action === 'fix' && (
              <Text style={ui.body}>
                The agent can push changes and post a fix report on GitHub.
              </Text>
            )}
            {action === 'reply' && (
              <Text style={ui.detail}>
                Everyone with repository access can read this reply. Posting does not resolve a
                review.
              </Text>
            )}
            {action === 'reopen' && (
              <Text style={ui.body}>This thread will return to Needs you.</Text>
            )}
            {action === 'resolve' && (
              <Text style={ui.body}>This marks the thread resolved without sending a reply.</Text>
            )}
            {!!body && (
              <Text selectable style={[ui.body, styles.quote]}>
                {body}
              </Text>
            )}
            <Text style={ui.detail}>Preview only. Nothing leaves this device.</Text>
          </ScrollView>
          <View style={[styles.actions, ui.divider]}>
            <Pressable accessibilityRole="button" style={styles.action} onPress={close}>
              <Text style={ui.label}>Cancel</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={styles.action} onPress={confirm}>
              <Text style={styles.link}>{label}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export function ThreadDetail({
  agent,
  work,
  number,
  thread,
  view,
  update,
  readOnly,
  canFix,
  canOpenFile,
}: Props) {
  const { colors, ui, styles } = useStyles();
  const { id, author, body, state } = thread;
  const review = 'path' in thread ? thread : undefined;
  const target = review ? review.path + ':' + review.line + ' · @' + author : 'General comment';
  const [height, setHeight] = useState(44);
  const [short, setShort] = useState(false);
  const { status, replies, messages, privateDraft, publicDraft, discussion } = state;
  const fixed = status === 'Auto-fixed';
  const resolved = fixed || status === 'Resolved';
  const side = view.git?.side ?? 'private';
  const personal = side === 'private';
  const draft = personal ? privateDraft : publicDraft;
  const [voice, setVoice] = useState(false);
  const [pending, setPending] = useState<Action>();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const reveal = useRef(false);
  const location = work.repo + ' · PR #' + number;
  const code =
    review && canOpenFile
      ? work.files
          .find((file) => file.path === review.path)
          ?.lines.find((row) => row.after === review.line)
      : undefined;
  const privateLabel = agent + ' · Private';
  const publicLabel = 'GitHub · Public';
  const save = (patch: Partial<ThreadState>, destination?: ReviewSide) => {
    update({
      threads: { ...view.threads, [id]: { ...state, ...patch } },
      ...(destination ? { git: { ...view.git, side: destination } } : {}),
    });
  };
  function choose(action: Action) {
    Keyboard.dismiss();
    setPending(action);
  }
  function confirm() {
    setPending(undefined);
    if (pending === 'resolve') save({ status: 'Resolved' });
    if (pending === 'reopen') save({ status: 'Needs you' });
    if (pending === 'reply') {
      reveal.current = true;
      save({
        publicDraft: '',
        replies: [...replies, { author: 'You', body: publicDraft.trim() }],
        status: resolved ? status : 'Open',
      });
    }
    if (pending === 'fix' && review) {
      reveal.current = true;
      save({
        status: 'Auto-fixed',
        discussion: false,
        privateDraft: '',
        replies: [...replies, { author: agent, body: review.fix }],
        messages: [
          ...messages,
          { author: 'You', body: privateDraft.trim() || 'Send to fix' },
          { author: agent, body: 'I pushed the change and posted the fix report.' },
        ],
      });
    }
  }
  function send() {
    if (!draft.trim() || voice) return;
    if (!personal) {
      choose('reply');
      return;
    }
    reveal.current = true;
    save({
      discussion: true,
      privateDraft: '',
      messages: [
        ...messages,
        { author: 'You', body: draft.trim() },
        { author: agent, body: thread.answer, suggestion: true },
      ],
    });
  }
  const canSend = !voice && !!draft.trim();
  const back = backFromGit(view);
  const backLabel = back.panel ?? 'Conversation';
  const header = (
    <View style={[ui.row, styles.header]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={'Back to ' + backLabel.toLowerCase()}
        style={styles.back}
        onPress={() => update(back)}
      >
        <ChevronLeft size={17} color={colors.icon} />
        <Text style={ui.label}>{backLabel}</Text>
      </Pressable>
      <Text style={[ui.detail, styles.location]} numberOfLines={1}>
        {location}
      </Text>
    </View>
  );
  return (
    <View style={ui.fill} onLayout={(e) => setShort(e.nativeEvent.layout.height < 336)}>
      {!short && header}
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.feed}
        onContentSizeChange={() => {
          if (reveal.current) {
            scroll.current?.scrollToEnd({ animated: false });
            reveal.current = false;
          }
        }}
      >
        {short && header}
        {review ? (
          <View style={ui.row}>
            <Text selectable style={[ui.code, ui.fill]}>
              {review.path}:{review.line}
            </Text>
            <Text
              style={[ui.detail, status === 'Needs you' && styles.waiting, fixed && styles.fixed]}
            >
              {status}
            </Text>
          </View>
        ) : (
          <Text style={ui.label}>Pull request discussion</Text>
        )}
        {code && review && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open in Changes"
            style={styles.code}
            onPress={() =>
              update({
                tab: 'Changes',
                file: review.path,
                reviewLine: { path: review.path, line: review.line },
              })
            }
          >
            <Text style={[ui.code, styles.codeLine]}>
              {code.sign} {code.code.trim()}
            </Text>
            <Text style={ui.detail}>Open in Changes ↗</Text>
          </Pressable>
        )}
        {review?.excerpt && !code && (
          <Text selectable style={[ui.code, styles.code, styles.codeLine]}>
            {review.excerpt}
          </Text>
        )}
        <View style={styles.comment}>
          <Text style={ui.label}>{review ? '@' + author : author}</Text>
          <Text selectable style={ui.body}>
            {body}
          </Text>
        </View>
        {replies.map((reply, i) => (
          <View key={i} style={styles.reply}>
            <Text style={ui.label}>
              {reply.author}
              <Text style={ui.detail}> · GitHub</Text>
            </Text>
            <Text selectable style={ui.body}>
              {reply.body}
            </Text>
          </View>
        ))}
        {review && (
          <View style={styles.actions}>
            <Text style={[ui.detail, ui.fill]}>
              {resolved ? 'Resolved' : 'Unresolved'} on GitHub
            </Text>
            {!readOnly && fixed && (
              <Pressable
                accessibilityRole="button"
                style={styles.action}
                onPress={() => save({ status: 'Resolved' })}
              >
                <Check size={14} color={colors.success} />
                <Text style={styles.link}>Accept fix</Text>
              </Pressable>
            )}
            {!readOnly && (
              <Pressable
                accessibilityRole="button"
                style={styles.action}
                disabled={voice}
                onPress={() => choose(resolved ? 'reopen' : 'resolve')}
              >
                <Text style={styles.link}>
                  {fixed ? 'Reopen' : resolved ? 'Unresolve on GitHub' : 'Resolve on GitHub'}
                </Text>
              </Pressable>
            )}
          </View>
        )}
        {personal ? (
          <View style={styles.private}>
            {messages.map((message, index) => (
              <View key={index} style={styles.comment}>
                <Text style={ui.label}>
                  {message.author}
                  <Text style={ui.detail}> · Private</Text>
                </Text>
                <Text selectable style={ui.body}>
                  {message.body}
                </Text>
                {!readOnly &&
                  message.suggestion &&
                  !publicDraft &&
                  index === messages.length - 1 && (
                    <Pressable
                      accessibilityRole="button"
                      style={styles.action}
                      disabled={voice}
                      onPress={() => save({ publicDraft: message.body }, 'public')}
                    >
                      <Text style={styles.link}>Use as GitHub draft</Text>
                    </Pressable>
                  )}
              </View>
            ))}
            {!messages.length && (
              <Text style={ui.body}>
                {review
                  ? 'Ask ' +
                    agent +
                    ' about this review. The comment and code location are included.'
                  : 'Ask ' + agent + ' about this pull request.'}
              </Text>
            )}
            {!!messages.length && !discussion && <Text style={ui.detail}>Discussion resolved</Text>}
            {!readOnly && (
              <View style={styles.actions}>
                {review && canFix && !resolved && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={voice}
                    style={styles.action}
                    onPress={() => choose('fix')}
                  >
                    <Text style={styles.link}>Send to fix</Text>
                  </Pressable>
                )}
                {discussion && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={voice}
                    style={styles.action}
                    onPress={() => save({ discussion: false })}
                  >
                    <Text style={ui.detail}>Resolve discussion</Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        ) : (
          <Text style={[ui.body, styles.public]}>
            {review
              ? 'Reply to @' + author + ' on this GitHub thread.'
              : 'Post a general comment on this pull request.'}{' '}
            Everyone with repository access can read your reply.
          </Text>
        )}
      </ScrollView>
      <View style={ui.divider}>
        <TabBar
          compact
          items={[privateLabel, publicLabel]}
          value={personal ? privateLabel : publicLabel}
          onSelect={(value) => {
            if ((value === privateLabel) === personal) return;
            Keyboard.dismiss();
            setVoice(false);
            update({ git: { ...view.git, side: value === privateLabel ? 'private' : 'public' } });
          }}
        />
      </View>
      {readOnly ? (
        <Text style={[ui.detail, styles.editor]}>Session ended · Read only</Text>
      ) : (
        <View style={styles.editor}>
          {!short && (
            <Text style={[ui.detail, !personal && styles.waiting]}>
              {personal
                ? 'Private · Only you and ' + agent
                : 'Public · GitHub PR #' + number + ' · Preview'}
            </Text>
          )}
          <MessageInput
            key={side}
            voice={voice}
            setVoice={setVoice}
            multiline
            accessibilityLabel={personal ? 'Message ' + agent : 'Reply on GitHub'}
            placeholder={personal ? 'Message ' + agent + '…' : 'Reply on GitHub…'}
            placeholderTextColor={colors.muted}
            onContentSizeChange={(e) =>
              setHeight(Math.min(112, Math.max(44, e.nativeEvent.contentSize.height)))
            }
            style={[styles.input, { height: short ? Math.min(64, height) : height }]}
            value={draft}
            onChangeText={(value) =>
              save(personal ? { privateDraft: value } : { publicDraft: value })
            }
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={personal ? 'Send privately' : 'Review reply'}
              style={({ pressed }) => [styles.send, pressed && ui.pressed]}
              disabled={!canSend}
              onPress={send}
            >
              {personal ? (
                <ArrowUp color={canSend ? colors.accent : colors.faint} size={19} />
              ) : (
                <Text style={[ui.label, { color: canSend ? colors.accent : colors.faint }]}>
                  Review
                </Text>
              )}
            </Pressable>
          </MessageInput>
        </View>
      )}
      {pending && (
        <ReviewConfirmation
          action={pending}
          location={location + ' · ' + target}
          body={
            pending === 'reply' ? publicDraft.trim() : pending === 'fix' ? privateDraft.trim() : ''
          }
          close={() => setPending(undefined)}
          confirm={confirm}
        />
      )}
    </View>
  );
}

const useStyles = createStyles(({ colors, ui }) =>
  StyleSheet.create({
    header: {
      justifyContent: 'space-between',
      paddingHorizontal: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    back: { ...ui.row, gap: 3, minHeight: 44 },
    location: { flexShrink: 1 },
    feed: { padding: 14, paddingBottom: 8, gap: 9 },
    code: {
      backgroundColor: colors.added,
      borderLeftColor: colors.success,
      borderLeftWidth: 2,
      paddingVertical: 8,
      paddingHorizontal: 10,
      gap: 4,
    },
    codeLine: { color: colors.success, fontSize: 12, lineHeight: 17 },
    comment: { gap: 4, paddingVertical: 4 },
    reply: { borderLeftColor: colors.line, borderLeftWidth: 2, paddingLeft: 12, gap: 4 },
    waiting: { color: colors.attention },
    fixed: { color: colors.success },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      flexWrap: 'wrap',
      minHeight: 44,
    },
    action: { ...ui.row, gap: 4, minHeight: 44, paddingHorizontal: 2, alignSelf: 'flex-start' },
    link: { ...ui.label, color: colors.accent },
    private: {
      gap: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
      paddingTop: 10,
    },
    public: { paddingVertical: 6 },
    editor: { padding: 10, gap: 6 },
    input: {
      ...ui.body,
      minHeight: 44,
      maxHeight: 112,
      paddingHorizontal: 10,
      paddingVertical: 11,
    },
    send: {
      minWidth: 44,
      minHeight: 44,
      paddingHorizontal: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    overlay: {
      flex: 1,
      padding: 16,
      backgroundColor: '#000a',
      alignItems: 'center',
      justifyContent: 'center',
    },
    dialog: {
      ...ui.card,
      width: '100%',
      maxWidth: 420,
      maxHeight: '95%',
      paddingHorizontal: 16,
      paddingBottom: 4,
    },
    confirmText: { gap: 12, paddingVertical: 6 },
    quote: { paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: colors.accent },
  }),
);
