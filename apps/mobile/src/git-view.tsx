import { useCallback, useState, useRef, type ComponentRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import { GitMark, gitColor } from './control-icon';
import GitBranch from 'lucide-react-native/icons/git-branch';
import GitCommit from 'lucide-react-native/icons/git-commit-horizontal';
import ListFilter from 'lucide-react-native/icons/list-filter';
import Search from 'lucide-react-native/icons/search';
import X from 'lucide-react-native/icons/x';
import type { SampleSession } from './sessions';
import type { SessionTab, SessionView, UpdateView, Work } from './session-work';
import {
  backFromGit,
  gitFilters,
  gitItems,
  gitNumbers,
  type GitState,
  type GitItem,
} from './git-items';
import { LinkRow, TabBar } from './view-controls';
import { ThreadDetail } from './review-thread';
import { ReviewConversation } from './review-conversation';
import { reviewFlags, reviewThreads, pullDiscussion } from './review-threads';
import type { PaneSplit } from './pane-layout';
import { createStyles } from './theme';

type Props = {
  session: SampleSession;
  work: Work;
  view: SessionView;
  update: UpdateView;
  go: (tab: SessionTab, file?: string) => void;
  showActivity: () => void;
  split: boolean;
  panes?: PaneSplit;
};

function matches(item: GitItem, filter: GitState['filter']) {
  switch (filter) {
    case 'Pull requests':
      return !!item.branch;
    case 'Issues':
      return !item.branch;
    default:
      return true;
  }
}
export function GitView({ session, work, view, update, go, showActivity, split, panes }: Props) {
  const { colors, ui, styles } = useStyles();
  const items = gitItems(session, work).map((item) => reviewFlags(item, view, session));
  const { pull, issue } = gitNumbers(session);
  const backPanel = !view.panel ? view.git?.origin?.panel : undefined;
  const {
    filter = 'Pull requests',
    query = '',
    selected,
    section = 'Summary',
    reviews,
    status,
  } = view.git ?? {};
  const [filtersOpen, setFiltersOpen] = useState(false);
  const showFilters = filtersOpen || !!status;
  const offset = useRef(0);
  const restoreOffset = useCallback((node: ComponentRef<typeof ScrollView> | null) => {
    if (node && offset.current > 0) node.scrollTo({ y: offset.current, animated: false });
  }, []);
  function change(patch: GitState) {
    update({ git: { ...view.git, ...patch } });
  }
  function reset(patch: GitState) {
    offset.current = 0;
    change({
      section: 'Summary',
      selected: undefined,
      thread: undefined,
      side: undefined,
      threadFilter: undefined,
      reviews: false,
      ...patch,
    });
  }
  const notes = Object.entries(view.notes ?? {}).filter(([, body]) => body);
  const results = items.filter(
    (item) =>
      matches(item, filter) &&
      (status === 'Waits for me'
        ? item.needsReview
        : status === 'Auto-fixed'
          ? item.autoFixed
          : true) &&
      ['#' + item.number, item.title, item.branch, item.author, work.repo]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const current =
    items.find((item) => item.number === selected) ?? (split ? results[0] : undefined);
  const threads = current?.branch ? reviewThreads(current.number, view, session) : [];
  const waiting = threads.filter((t) => t.state.status === 'Needs you');
  const general = current?.branch ? pullDiscussion(current, view) : undefined;
  const thread =
    section === 'Conversation' && view.git?.thread
      ? general?.id === view.git.thread
        ? general
        : threads.find((t) => t.id === view.git?.thread)
      : undefined;
  const sections = current?.branch
    ? (['Summary', 'Conversation', 'Commits', 'Checks'] as const)
    : (['Summary', 'Conversation', 'Pull requests'] as const);
  if (!items.length)
    return (
      <View style={ui.page}>
        <Text style={ui.detail}>No pull requests or issues yet.</Text>
      </View>
    );
  return (
    <View style={[ui.fill, styles.workspace, { gap: panes?.gap }]}>
      {(split || !current) && (
        <View
          style={
            split ? [styles.list, panes && { width: panes.width, maxWidth: panes.width }] : ui.fill
          }
        >
          <View style={styles.searchRow}>
            <View style={[ui.row, ui.fill, styles.search]}>
              <Search color={colors.icon} size={15} />
              <TextInput
                accessibilityLabel="Search Git items"
                placeholder="Search title, branch or #"
                placeholderTextColor={colors.muted}
                value={query}
                autoCorrect={false}
                autoCapitalize="none"
                style={[ui.fill, styles.input]}
                onChangeText={(value) => reset({ query: value })}
              />
              {!!query && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear Git search"
                  style={ui.iconButton}
                  onPress={() => reset({ query: '' })}
                >
                  <X size={15} color={colors.icon} />
                </Pressable>
              )}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Filter Git by status"
              aria-expanded={showFilters}
              style={ui.iconButton}
              onPress={() => {
                setFiltersOpen(!showFilters);
                if (status) reset({ status: undefined });
              }}
            >
              <ListFilter color={status ? colors.accent : colors.muted} size={19} />
            </Pressable>
            {!!notes.length && (
              <Pressable
                accessibilityRole="button"
                aria-pressed={!!reviews}
                style={styles.reviews}
                onPress={() => reset({ reviews: !reviews })}
              >
                <Text style={ui.label}>Reviews</Text>
              </Pressable>
            )}
          </View>
          {showFilters && (
            <View style={[ui.row, styles.filters]}>
              {(['Waits for me', 'Auto-fixed'] as const).map((item) => (
                <Pressable
                  key={item}
                  accessibilityRole="button"
                  aria-pressed={status === item}
                  onPress={() => {
                    setFiltersOpen(true);
                    reset({ status: status === item ? undefined : item });
                  }}
                  style={[ui.fill, styles.filter, status === item && styles.selected]}
                >
                  <Text style={ui.label}>{item}</Text>
                </Pressable>
              ))}
            </View>
          )}
          <TabBar
            compact
            items={gitFilters}
            value={reviews ? undefined : filter}
            onSelect={(value) => reset({ filter: value })}
          />
          <ScrollView
            key={[filter, query, status, reviews].join('|')}
            ref={restoreOffset}
            onScroll={(e) => {
              offset.current = e.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={100}
            keyboardShouldPersistTaps="handled"
          >
            {reviews ? (
              <View style={ui.page}>
                <Text style={ui.label}>Local notes · {notes.length}</Text>
                {notes.map(([key, body]) => (
                  <LinkRow
                    key={key}
                    title={key.replace('#', ' · ')}
                    subtitle={body}
                    onPress={() => go('Changes', key.split('#')[0])}
                  />
                ))}
              </View>
            ) : (
              <>
                <View style={[ui.row, styles.group]}>
                  <Text style={[ui.fill, ui.label]}>{work.repo}</Text>
                  <Text style={ui.detail}>
                    {results.length} of {items.filter((item) => matches(item, filter)).length}
                  </Text>
                </View>
                {!results.length && (
                  <Text style={[ui.detail, styles.group]}>No matching items.</Text>
                )}
                {results.map((item) => {
                  return (
                    <Pressable
                      key={item.number}
                      accessibilityRole="button"
                      accessibilityLabel={
                        'Open ' +
                        (item.branch ? 'pull request' : 'issue') +
                        ' #' +
                        item.number +
                        ', ' +
                        item.title
                      }
                      aria-selected={current === item}
                      onPress={() =>
                        change({
                          origin: undefined,
                          selected: item.number,
                          thread: undefined,
                          side: undefined,
                          threadFilter: undefined,
                          section: 'Summary',
                        })
                      }
                      style={({ pressed }) => [
                        styles.item,
                        ui.divider,
                        current === item && styles.selected,
                        pressed && ui.pressed,
                      ]}
                    >
                      <GitMark pull={!!item.branch} color={gitColor(item.status, colors)} />
                      <View style={[ui.fill, styles.copy]}>
                        <Text style={ui.label}>{item.title}</Text>
                        <Text style={ui.detail}>
                          #{item.number} · {item.status} · {item.author}
                        </Text>
                        {item.needsReview ? (
                          <Text style={[ui.detail, { color: colors.attention }]}>Waits for me</Text>
                        ) : (
                          item.autoFixed && (
                            <Text style={[ui.detail, { color: colors.success }]}>Auto-fixed</Text>
                          )
                        )}
                      </View>
                    </Pressable>
                  );
                })}
              </>
            )}
          </ScrollView>
        </View>
      )}
      {current && thread && !reviews && (
        <ThreadDetail
          key={thread.id}
          number={current.number}
          agent={session.agent}
          thread={thread}
          work={work}
          view={view}
          update={update}
          readOnly={session.state === 'ended'}
          canFix={current.status === 'Open' || current.status === 'Draft'}
          canOpenFile={current.number === pull}
        />
      )}
      {current && !thread && !reviews && (
        <View key={current.number} style={ui.fill}>
          {!split && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                backPanel ? 'Back to ' + backPanel.toLowerCase() : 'Back to Git list'
              }
              style={[ui.row, styles.back]}
              onPress={() => update(backFromGit(view))}
            >
              <ChevronLeft size={17} color={colors.icon} />
              <Text style={ui.label}>{backPanel ?? filter}</Text>
            </Pressable>
          )}
          <ScrollView
            key={section}
            contentContainerStyle={ui.page}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={ui.detail}>
              {work.repo} · {current.branch ? 'Pull request' : 'Issue'} #{current.number}
            </Text>
            <Text style={styles.title}>{current.title}</Text>
            <View style={ui.row}>
              <Text style={[ui.label, { color: gitColor(current.status, colors) }]}>
                {current.status}
              </Text>
              <Text style={ui.detail}>{current.author}</Text>
            </View>
            <TabBar
              compact
              items={sections}
              value={section}
              onSelect={(value) => change({ selected: current.number, section: value })}
            />
            {section === 'Summary' && (
              <>
                {current.branch && (
                  <View style={ui.row}>
                    <GitBranch size={16} color={colors.muted} />
                    <Text selectable style={[ui.code, ui.fill]}>
                      {current.branch}
                    </Text>
                    <Text style={ui.detail}>→ main</Text>
                  </View>
                )}
                <Text selectable style={ui.body}>
                  {current.description}
                </Text>
                {!!waiting.length && (
                  <Pressable
                    accessibilityRole="button"
                    style={[ui.row, styles.waiting]}
                    onPress={() =>
                      change({
                        selected: current.number,
                        section: 'Conversation',
                        threadFilter: 'Needs you',
                      })
                    }
                  >
                    <Text style={[ui.label, { color: colors.attention }]}>
                      {waiting.length === 1
                        ? '1 thread needs you'
                        : waiting.length + ' threads need you'}
                    </Text>
                  </Pressable>
                )}
                {current.number === pull && (
                  <LinkRow
                    title="View changes"
                    subtitle={
                      work.files.length + ' changed ' + (work.files.length === 1 ? 'file' : 'files')
                    }
                    onPress={() => go('Changes')}
                  />
                )}
                {(current.number === issue || current.number === pull) && (
                  <LinkRow
                    title={session.state === 'needs_you' ? 'Open question' : 'View discussion'}
                    subtitle={session.message}
                    onPress={showActivity}
                  />
                )}
              </>
            )}
            {section === 'Conversation' && general && (
              <ReviewConversation
                general={general}
                threads={threads}
                filter={view.git?.threadFilter ?? 'All'}
                changeFilter={(threadFilter) => change({ threadFilter })}
                open={(thread) => change({ thread, side: 'private', selected: current.number })}
              />
            )}
            {section === 'Conversation' && !general && (
              <>
                <View style={styles.copy}>
                  <Text style={ui.label}>{current.author}</Text>
                  <Text style={ui.body}>{current.comment}</Text>
                </View>
                {(current.number === issue || current.number === pull) &&
                  session.replies?.map((message, i) => (
                    <View key={i} style={styles.copy}>
                      <Text style={ui.label}>You</Text>
                      <Text style={ui.body}>{message}</Text>
                    </View>
                  ))}
              </>
            )}
            {section === 'Checks' &&
              ['Type check', 'Unit tests', 'Build preview'].map((check) => (
                <View key={check} style={ui.row}>
                  <CircleCheck size={16} color={colors.success} />
                  <Text style={[ui.body, ui.fill]}>{check}</Text>
                  <Text style={ui.detail}>Passed</Text>
                </View>
              ))}
            {section === 'Commits' &&
              (current.number === pull ? work.steps.slice(0, 2) : [current.commit]).map((title) => (
                <View key={title} style={ui.row}>
                  <GitCommit size={17} color={colors.icon} />
                  <View style={[ui.fill, styles.copy]}>
                    <Text style={ui.label}>{title}</Text>
                    <Text style={ui.detail}>{current.author}</Text>
                  </View>
                </View>
              ))}
            {section === 'Pull requests' && (
              <LinkRow
                title={
                  current.number === issue
                    ? '#' + pull + ' · ' + session.title
                    : '#82 · Define the icon safe area'
                }
                onPress={() =>
                  reset({
                    filter: 'Pull requests',
                    query: '',
                    status: undefined,
                    selected: current.number === issue ? pull : 82,
                  })
                }
              />
            )}
          </ScrollView>
        </View>
      )}
      {split && (!current || reviews) && <View style={ui.fill} />}
    </View>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    workspace: { flexDirection: 'row' },
    waiting: {
      minHeight: 44,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    list: { width: '44%', maxWidth: 380, borderRightColor: colors.line, borderRightWidth: 1 },
    filters: { paddingHorizontal: 10 },
    filter: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 44,
      borderRadius: 10,
      backgroundColor: colors.raised,
    },
    searchRow: { flexDirection: 'row', padding: 10, gap: 8 },
    search: { backgroundColor: colors.raised, paddingLeft: 12, borderRadius: 10, gap: 6 },
    input: { minHeight: 44, color: colors.text, fontSize: 13 },
    reviews: { minHeight: 44, justifyContent: 'center' },
    group: { paddingHorizontal: 14, paddingVertical: 10 },
    item: { padding: 14, flexDirection: 'row', gap: 10 },
    selected: { backgroundColor: colors.sent },
    copy: { gap: 4 },
    back: { minHeight: 44, paddingHorizontal: 12, gap: 4 },
    title: { fontSize: 18, fontWeight: '600', color: colors.text },
  }),
);
