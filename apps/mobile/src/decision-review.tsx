import { useImperativeHandle, useState, useRef, type ComponentRef, type RefObject } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import Check from 'lucide-react-native/icons/check';
import X from 'lucide-react-native/icons/x';
import MessageSquare from 'lucide-react-native/icons/message-square';
import { recordReview, type Decision, type Library, type Verdict } from './project-library';
import { MessageInput } from './message-input';
import { TabBar } from './view-controls';
import { createStyles } from './theme';

const parts = ['Proposal', 'Changes', 'Discussion'] as const;
export type DecisionPart = (typeof parts)[number];
type Props = {
  cancelConfirmation: RefObject<(() => boolean) | null>;
  library: Library;
  save: (value: Library) => void;
  decision: Decision;
  revision: number;
  part: DecisionPart;
  selectRevision: (value: number) => void;
  selectPart: (part: DecisionPart) => void;
  openSection: (title: string) => void;
};

function Action({
  name,
  onPress,
  variant,
  disabled,
}: {
  name: string;
  onPress: () => void;
  variant?: 'accept' | 'reject' | 'cancel';
  disabled?: boolean;
}) {
  const { colors, ui, styles } = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={onPress}
      style={({ pressed }) => [
        variant ? styles.target : styles.action,
        (disabled || pressed) && ui.pressed,
      ]}
    >
      {variant ? (
        <View style={[styles.button, variant === 'accept' && styles.accept]}>
          {variant === 'accept' && <Check size={15} color={colors.success} />}
          {variant === 'reject' && <X size={15} color={colors.danger} />}
          <Text
            style={[
              ui.label,
              styles.buttonLabel,
              variant === 'accept' && { color: colors.success },
            ]}
          >
            {name}
          </Text>
        </View>
      ) : (
        <Text style={ui.label}>{name}</Text>
      )}
    </Pressable>
  );
}

export function DecisionReview({
  cancelConfirmation,
  library,
  save,
  decision,
  revision,
  part,
  selectRevision,
  selectPart,
  openSection,
}: Props) {
  const { colors, ui, styles } = useStyles();
  const [voice, setVoice] = useState(false);
  const [short, setShort] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const lastCommentCount = useRef(0);
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState<Verdict>();
  const [targets, setTargets] = useState(false);
  function cancel() {
    if (!confirm) return false;
    setConfirm(undefined);
    return true;
  }
  useImperativeHandle(cancelConfirmation, () => cancel);
  const { id, title, author, status, revisions, comments } = decision;
  const proposal = revisions[revision - 1]!;
  const current = revision === revisions.length;
  const thread = comments.filter((c) => c.revision <= revision);
  const pending = status === 'Pending' && current;
  const draft = library.drafts[id] ?? { text: '' };
  const hasText = !!draft.text.trim();
  const color =
    status === 'Accepted'
      ? colors.success
      : status === 'Rejected'
        ? colors.danger
        : colors.attention;
  const stale = proposal.edits.some(
    (edit) => library.sections.find((s) => s.title === edit.section)?.versions.length !== edit.base,
  );
  function edit(text: string, target?: string) {
    save({ ...library, drafts: { ...library.drafts, [id]: { text, target } } });
  }
  function send(verdict?: Verdict, ask = false) {
    save(recordReview(library, id, revision, verdict, ask));
    setConfirm(undefined);
    setTargets(false);
  }
  if (confirm) {
    const accept = confirm === 'Accepted';
    return (
      <ScrollView contentContainerStyle={ui.page}>
        <Text style={styles.title}>
          {accept ? 'Accept' : 'Reject'} decision {id} · Revision {revision}?
        </Text>
        <Text style={ui.body}>{title}</Text>
        <Text style={ui.detail}>
          {accept
            ? 'The preview will update these design sections.'
            : 'These design sections will stay unchanged.'}
        </Text>
        {proposal.edits.map((change) => (
          <Text key={change.section} style={ui.label}>
            {change.section} · v{change.base}
            {accept ? ' → v' + (change.base + 1) : ''}
          </Text>
        ))}
        {hasText && (
          <View style={ui.card}>
            <Text style={ui.detail}>{draft.target ?? 'Entire proposal'}</Text>
            <Text style={ui.body}>{draft.text}</Text>
          </View>
        )}
        <Text style={ui.detail}>This decision stays in the preview until you reload.</Text>
        <View style={styles.reviewActions}>
          <Action variant="cancel" name="Cancel" onPress={cancel} />
          <Action
            name={accept ? 'Confirm acceptance' : 'Confirm rejection'}
            variant={accept ? 'accept' : 'reject'}
            disabled={accept && stale}
            onPress={() => send(confirm)}
          />
        </View>
      </ScrollView>
    );
  }
  const heading = (
    <>
      <View style={styles.header}>
        <View style={ui.row}>
          <Text style={[ui.detail, ui.fill]}>Decision {id}</Text>
          <Text style={[ui.detail, { color: current ? color : colors.muted }]}>
            {current ? status : 'Superseded revision'}
          </Text>
        </View>
        <Text style={styles.title}>{title}</Text>
        <View style={ui.row}>
          <Text style={[ui.detail, ui.fill]}>
            {author} · {proposal.date}
          </Text>
          {revisions.length === 1 ? (
            <Text style={ui.detail}>Revision {revision}</Text>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Proposal revision"
              aria-expanded={picking}
              style={styles.picker}
              onPress={() => setPicking(!picking)}
            >
              <Text style={ui.label}>Revision {revision}</Text>
              <ChevronDown size={14} color={colors.icon} />
            </Pressable>
          )}
        </View>
        {picking && (
          <View style={styles.revisions}>
            {revisions.map((item, i) => (
              <Pressable
                key={i}
                accessibilityRole="button"
                accessibilityLabel={'Revision ' + (i + 1)}
                style={styles.choice}
                onPress={() => {
                  setPicking(false);
                  selectRevision(i + 1);
                }}
              >
                <Text style={[ui.fill, ui.label]}>Revision {i + 1}</Text>
                <Text style={ui.detail}>{item.date}</Text>
                {revision === i + 1 && <Check size={16} color={colors.text} />}
              </Pressable>
            ))}
          </View>
        )}
      </View>
      <TabBar
        compact
        items={parts}
        value={part}
        onSelect={(next) => {
          setTargets(false);
          setPicking(false);
          selectPart(next);
        }}
      />
    </>
  );
  const actions = pending && (
    <View style={[styles.verdict, ui.divider]}>
      <Text style={ui.detail}>
        Preview only · Decision {id} · Revision {revision}
      </Text>
      <View style={styles.reviewActions}>
        <Action
          variant="reject"
          disabled={voice}
          name={hasText ? 'Reject with comment' : 'Reject'}
          onPress={() => setConfirm('Rejected')}
        />
        <Action
          variant="accept"
          disabled={voice || stale}
          name={hasText ? 'Accept with comment' : 'Accept'}
          onPress={() => setConfirm('Accepted')}
        />
      </View>
    </View>
  );
  return (
    <View style={ui.fill} onLayout={(event) => setShort(event.nativeEvent.layout.height < 460)}>
      {!short && heading}
      <ScrollView
        ref={scroll}
        key={part + revision}
        keyboardShouldPersistTaps="handled"
        style={ui.fill}
        keyboardDismissMode="on-drag"
        onContentSizeChange={() => {
          const count = part === 'Discussion' && current ? thread.length : 0;
          if (count > lastCommentCount.current) scroll.current?.scrollToEnd({ animated: false });
          lastCommentCount.current = count;
        }}
      >
        {short && heading}
        <View style={ui.page}>
          {!current && (
            <Action
              name={'Review revision ' + revisions.length}
              onPress={() => selectRevision(revisions.length)}
            />
          )}
          {part === 'Proposal' && (
            <>
              <Text selectable style={ui.body}>
                {proposal.reason}
              </Text>
              <Text style={ui.section}>Alternatives</Text>
              <Text selectable style={ui.body}>
                {proposal.alternatives}
              </Text>
              <Text style={ui.section}>Consequences</Text>
              <Text selectable style={ui.body}>
                {proposal.consequences}
              </Text>
              <View style={styles.actions}>
                <Action
                  name={
                    proposal.edits.length + ' ' + (proposal.edits.length === 1 ? 'edit' : 'edits')
                  }
                  onPress={() => selectPart('Changes')}
                />
                <Action
                  name={thread.length + ' ' + (thread.length === 1 ? 'comment' : 'comments')}
                  onPress={() => selectPart('Discussion')}
                />
              </View>
            </>
          )}
          {part === 'Changes' &&
            proposal.edits.map(({ section, base, body }, i) => {
              const original = library.sections.find((s) => s.title === section)?.versions[
                base - 1
              ];
              return (
                <View key={section} style={styles.diff}>
                  <View style={ui.row}>
                    <Text style={[ui.label, ui.fill]}>{section}</Text>
                    <Text style={ui.detail}>
                      v{base} → v{base + 1}
                    </Text>
                  </View>
                  <View>
                    {original && (
                      <View style={[styles.line, styles.before]}>
                        <Text style={{ color: colors.danger }}>−</Text>
                        <Text selectable style={[ui.body, ui.fill]}>
                          {original.body}
                        </Text>
                      </View>
                    )}
                    <View style={[styles.line, styles.after]}>
                      <Text style={{ color: colors.success }}>+</Text>
                      <Text selectable style={[ui.body, ui.fill]}>
                        {body}
                      </Text>
                    </View>
                  </View>
                  <View style={ui.row}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        i ? 'Open current design for ' + section : 'Open current design'
                      }
                      style={[ui.fill, styles.picker]}
                      onPress={() => openSection(section)}
                    >
                      <Text style={styles.link}>Open current design</Text>
                    </Pressable>
                    {current && (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={'Comment on ' + section}
                        style={styles.picker}
                        onPress={() => {
                          edit(draft.text, section);
                          selectPart('Discussion');
                        }}
                      >
                        <MessageSquare size={15} color={colors.icon} />
                        <Text style={ui.detail}>Comment</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })}
          {part === 'Discussion' && (
            <>
              {!thread.length && <Text style={ui.detail}>No comments yet.</Text>}
              {thread.map((comment, i) => (
                <View key={i} style={styles.comment}>
                  <View style={ui.row}>
                    <Text style={[ui.fill, ui.label]}>{comment.author}</Text>
                    <Text style={ui.detail}>
                      {comment.date} · Revision {comment.revision}
                    </Text>
                  </View>
                  {comment.target && <Text style={ui.detail}>{comment.target}</Text>}
                  <Text selectable style={ui.body}>
                    {comment.text}
                  </Text>
                </View>
              ))}
            </>
          )}
          {pending && stale && (
            <Text style={ui.body}>
              The design changed. This revision needs an update before you can accept it.
            </Text>
          )}
        </View>
        {short && actions}
      </ScrollView>
      {part === 'Discussion' && current && targets && (
        <ScrollView keyboardShouldPersistTaps="handled" style={[styles.revisions, styles.targets]}>
          {[undefined, ...proposal.edits.map((e) => e.section)].map((target) => (
            <Pressable
              accessibilityRole="button"
              key={target ?? 'all'}
              style={styles.choice}
              onPress={() => {
                edit(draft.text, target);
                setTargets(false);
              }}
            >
              <Text style={[ui.label, ui.fill]}>{target ?? 'Entire proposal'}</Text>
              {target === draft.target && <Check size={15} color={colors.text} />}
            </Pressable>
          ))}
        </ScrollView>
      )}
      {part === 'Discussion' && current && (
        <View style={[ui.page, ui.divider, styles.composer]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Comment on"
            aria-expanded={targets}
            onPress={() => setTargets(!targets)}
            style={styles.picker}
          >
            <Text style={ui.detail}>On</Text>
            <Text style={[ui.label, ui.fill]}>{draft.target ?? 'Entire proposal'}</Text>
            <ChevronDown size={16} color={colors.icon} />
          </Pressable>
          <MessageInput
            voice={voice}
            setVoice={setVoice}
            multiline
            accessibilityLabel="Discussion comment"
            value={draft.text}
            onChangeText={(value) => edit(value, draft.target)}
            placeholder="Comment or ask your agent…"
            placeholderTextColor={colors.muted}
            style={[ui.body, styles.input, short && styles.smallInput]}
          />
          <View style={styles.actions}>
            <Action
              name="Ask my agent"
              disabled={!hasText || voice}
              onPress={() => send(undefined, true)}
            />
            <Action name="Comment" disabled={!hasText || voice} onPress={() => send()} />
          </View>
        </View>
      )}
      {!short && actions}
    </View>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    header: { paddingTop: 10, paddingHorizontal: 14, gap: 5 },
    title: { fontSize: 18, fontWeight: '600', lineHeight: 23, color: colors.text },
    picker: { flexDirection: 'row', gap: 6, minHeight: 44, alignItems: 'center' },
    revisions: { backgroundColor: colors.raised, borderRadius: 10, paddingHorizontal: 12 },
    choice: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 44 },
    line: { flexDirection: 'row', gap: 9, padding: 10 },
    before: { backgroundColor: colors.removed },
    after: { backgroundColor: colors.added },
    link: { color: colors.accent, fontSize: 13, fontWeight: '500' },
    diff: { gap: 7, paddingTop: 4 },
    comment: { gap: 6, paddingVertical: 7 },
    composer: { gap: 6, paddingTop: 0, paddingBottom: 10 },
    targets: {
      flexGrow: 0,
      flexShrink: 1,
      marginHorizontal: 14,
      maxHeight: 144,
      borderWidth: 1,
      borderColor: colors.line,
    },
    smallInput: { height: 44, minHeight: 44 },
    input: {
      minHeight: 52,
      maxHeight: 104,
      padding: 12,
      backgroundColor: colors.raised,
      borderRadius: 10,
      textAlignVertical: 'top',
    },
    verdict: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      columnGap: 12,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    reviewActions: { flexDirection: 'row', gap: 8, marginLeft: 'auto', maxWidth: '100%' },
    target: { minHeight: 44, minWidth: 44, flexShrink: 1, justifyContent: 'center' },
    button: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      minHeight: 32,
      paddingHorizontal: 10,
      paddingVertical: 6,
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: 6,
    },
    buttonLabel: { flexShrink: 1, textAlign: 'center', fontSize: 12, lineHeight: 16 },
    accept: { backgroundColor: colors.success + '15', borderColor: colors.success + '66' },
    actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    action: {
      minHeight: 44,
      flexGrow: 1,
      flexShrink: 1,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.raised,
      padding: 9,
      borderRadius: 10,
    },
  }),
);
