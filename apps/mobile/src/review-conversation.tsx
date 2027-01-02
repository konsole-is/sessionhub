import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import MessageSquare from 'lucide-react-native/icons/message-square';
import { Disclosure } from './control-icon';
import type { SampleSession } from './sessions';
import {
  reviewFilters,
  type ReviewThread,
  type ReviewFilter,
  type Discussion,
} from './review-threads';
import { createStyles } from './theme';

export type ReviewAlert = { session: SampleSession; number: number; thread: ReviewThread };
export function ReviewAlerts({
  alerts,
  compact,
  open,
}: {
  alerts: ReviewAlert[];
  compact: boolean;
  open: (alert: ReviewAlert) => void;
}) {
  const { colors, ui, styles } = useStyles();
  const [expanded, setExpanded] = useState(false);
  const show = !compact || expanded;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Review threads"
        aria-expanded={show}
        disabled={!compact}
        style={styles.heading}
        onPress={() => setExpanded(!expanded)}
      >
        {compact && <Disclosure open={show} />}
        <Text style={[ui.label, styles.attention]}>Review threads</Text>
        <Text style={ui.detail}>{alerts.length}</Text>
      </Pressable>
      {(show ? alerts : alerts.slice(0, 1)).map((alert) => {
        const { session, thread, number } = alert;
        return (
          <Pressable
            key={session.id + thread.id}
            accessibilityRole="button"
            accessibilityLabel={
              'Review PR #' + number + ', ' + thread.path + ' line ' + thread.line
            }
            style={({ pressed }) => [ui.row, styles.alert, pressed && ui.pressed]}
            onPress={() => open(alert)}
          >
            <MessageSquare color={colors.attention} size={15} />
            <View style={ui.fill}>
              <Text style={ui.detail} numberOfLines={1}>
                {session.destination.name} #{number} · {thread.path}:{thread.line}
              </Text>
              <Text style={styles.body} numberOfLines={2}>
                {thread.body}
              </Text>
            </View>
            <ChevronRight color={colors.icon} size={16} />
          </Pressable>
        );
      })}
    </View>
  );
}

type Props = {
  general: Discussion;
  threads: ReviewThread[];
  filter: ReviewFilter;
  changeFilter: (filter: ReviewFilter) => void;
  open: (id: string) => void;
};
export function ReviewConversation({ threads, filter, changeFilter, open, general }: Props) {
  const { colors, ui, styles } = useStyles();
  const visible = threads.filter((t) => filter === 'All' || t.state.status === filter);
  return (
    <View>
      {!!threads.length && (
        <View style={styles.filters}>
          {reviewFilters.map((name) => {
            const count = threads.filter((t) => name === 'All' || t.state.status === name).length;
            return (
              <Pressable
                key={name}
                accessibilityRole="button"
                accessibilityLabel={name}
                aria-pressed={name === filter}
                onPress={() => changeFilter(name)}
                style={styles.filter}
              >
                <Text style={[styles.chip, name === filter && styles.current]}>
                  {name} · {count}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {filter === 'All' && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Pull request discussion"
          style={({ pressed }) => [styles.entry, ui.row, pressed && ui.pressed]}
          onPress={() => open(general.id)}
        >
          <MessageSquare size={16} color={colors.icon} />
          <View style={ui.fill}>
            <Text style={ui.label}>Pull request discussion</Text>
            <Text style={ui.detail}>
              {general.state.replies.at(-1)?.body ?? 'Ask the agent or comment on the PR'}
              {general.state.privateDraft || general.state.publicDraft ? ' · Draft' : ''}
            </Text>
          </View>
          <ChevronRight size={16} color={colors.icon} />
        </Pressable>
      )}
      {!visible.length && filter !== 'All' && (
        <Text style={[ui.detail, styles.empty]}>
          {filter === 'Needs you' ? 'No threads need you.' : 'No automatic fixes to review.'}
        </Text>
      )}
      {visible.map(({ id, author, path, line, body, state }) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityLabel={'Open review on ' + path + ' line ' + line}
          onPress={() => open(id)}
          style={({ pressed }) => [styles.entry, ui.divider, pressed && ui.pressed]}
        >
          <View style={ui.row}>
            <Text style={[ui.code, ui.fill]} numberOfLines={1}>
              {path}:{line}
            </Text>
            <Text
              style={[
                ui.detail,
                state.status === 'Needs you' && styles.attention,
                state.status === 'Auto-fixed' && styles.fixed,
              ]}
            >
              {state.status}
            </Text>
            <ChevronRight size={15} color={colors.icon} />
          </View>
          <Text style={styles.body} numberOfLines={2}>
            {body}
          </Text>
          <Text style={ui.detail}>
            @{author} · {state.replies.length === 1 ? '1 reply' : state.replies.length + ' replies'}
            {state.privateDraft || state.publicDraft ? ' · Draft' : ''}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
const useStyles = createStyles(({ colors, ui }) =>
  StyleSheet.create({
    heading: { ...ui.row, gap: 7, minHeight: 40 },
    attention: { color: colors.attention },
    fixed: { color: colors.success },
    alert: {
      minHeight: 54,
      paddingVertical: 8,
      paddingHorizontal: 4,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    filters: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4, paddingBottom: 6 },
    filter: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 1 },
    chip: {
      fontSize: 12,
      color: colors.muted,
      paddingVertical: 6,
      paddingHorizontal: 7,
      borderRadius: 6,
    },
    current: { backgroundColor: colors.raised, color: colors.text },
    empty: { paddingVertical: 12 },
    entry: { gap: 6, paddingVertical: 12 },
    body: { color: colors.text, fontSize: 13, lineHeight: 18 },
  }),
);
