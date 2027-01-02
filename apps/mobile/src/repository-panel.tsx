import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Disclosure, GitMark, gitColor } from './control-icon';
import { repositoryRecord, type RepositoryRecord, type GitState } from './git-items';
import { sessionWork, type SessionTab, type RepositoryView } from './session-work';
import type { SampleSession } from './sessions';
import { createStyles } from './theme';

type Props = {
  sessions: SampleSession[];
  history?: RepositoryRecord[];
  selection?: RepositoryView;
  update: (selection: RepositoryView) => void;
  open: (session: SampleSession, git?: GitState) => void;
  go?: (tab: SessionTab) => void;
  selected?: number;
};
type Row = { source: RepositoryRecord; item: RepositoryRecord['items'][number] };
type Group = { path: string; name: string; open: Row[]; past: Row[] };
const filters = ['All', 'Pull requests', 'Issues'] as const;
const pageSize = 10;
const placeholder = 'Find a repository, title or session';

function groupItems(records: RepositoryRecord[], filter: GitState['filter'], query: string) {
  const groups = new Map<string, Group>();
  const words = query.toLowerCase().split(/\s+/);
  for (const source of records) {
    const { path, name } = source;
    for (const item of source.items) {
      if (filter !== 'All' && !!item.branch !== (filter === 'Pull requests')) continue;
      const details = [path, item.title, '#' + item.number, source.title].join(' ').toLowerCase();
      if (!words.every((word) => details.includes(word))) continue;
      const group = groups.get(path) ?? { path, name, open: [], past: [] };
      const rows = item.status === 'Closed' || item.status === 'Merged' ? group.past : group.open;
      rows.push({ source, item });
      groups.set(path, group);
    }
  }
  const sorted = Array.from(groups.values());
  const byNumber = (a: Row, b: Row) => b.item.number - a.item.number;
  for (const group of sorted) {
    group.open.sort(byNumber);
    group.past.sort(byNumber);
    if (records.some((r) => r.path !== group.path && r.name === group.name))
      group.name = group.path;
  }
  return sorted.sort(
    (a, b) => Number(!!b.open.length) - Number(!!a.open.length) || a.name.localeCompare(b.name),
  );
}

function pastLabel(rows: Row[]) {
  const merged = rows.filter(({ item }) => item.status === 'Merged').length;
  return (
    rows.length +
    ' ' +
    (!merged ? 'closed' : merged === rows.length ? 'merged' : 'merged or closed')
  );
}

function Item({
  row: { source, item },
  session,
  open,
  project,
  selected,
  searching,
}: {
  row: Row;
  session?: SampleSession;
  open: Props['open'];
  project: boolean;
  selected: boolean;
  searching: boolean;
}) {
  const { colors, ui, styles } = useStyles();
  const { number, title, status, branch } = item;
  const past = status === 'Merged' || status === 'Closed';
  const label = (branch ? 'PR' : 'Issue') + ' #' + number + ', ' + title + ', ' + status;
  return (
    <View style={selected && styles.selected}>
      <Pressable
        disabled={!session}
        accessibilityRole={session ? 'button' : 'text'}
        accessibilityLabel={label}
        accessibilityState={{ selected, disabled: !session }}
        style={({ pressed }) => [styles.row, pressed && ui.pressed]}
        onPress={() =>
          session &&
          open(session, { filter: branch ? 'Pull requests' : 'Issues', selected: number })
        }
      >
        <GitMark pull={!!branch} color={gitColor(status, colors)} />
        <Text numberOfLines={2} style={[ui.fill, styles.title, past && styles.muted]}>
          {title}
        </Text>
        <Text style={ui.detail}>
          {status === 'Draft' || status === 'Closed' ? status + ' · ' : ''}#{number}
        </Text>
      </Pressable>
      {project &&
        (!past || searching || !session) &&
        (session ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={'Open session ' + source.title}
            style={({ pressed }) => [styles.source, pressed && ui.pressed]}
            onPress={() => open(session)}
          >
            <Text numberOfLines={1} style={ui.detail}>
              {title === source.title ? session.agent + ' · ' + source.computer : source.title}
            </Text>
          </Pressable>
        ) : (
          <Text style={[ui.detail, styles.source]}>Archived · {source.title}</Text>
        ))}
    </View>
  );
}

export function RepositoryPanel({
  sessions,
  history = [],
  selection = {},
  update,
  open,
  go,
  selected,
}: Props) {
  const { colors, ui, styles } = useStyles();
  const active = new Map(sessions.map((s) => [s.id, s]));
  const records = sessions.map((s) => repositoryRecord(s, sessionWork(s))).concat(history);
  const paths = new Map(records.map((record) => [record.path, record]));
  const busy = new Set(records.filter((r) => r.items.length).map((r) => r.path));
  const filter =
    selection.filter ??
    (records.some((r) => r.items.some((item) => item.branch)) ? 'Pull requests' : 'All');
  const query = selection.query?.trim() ?? '';
  const groups = groupItems(records, filter, query);
  const quiet = Array.from(paths.values()).filter(
    (r) => !busy.has(r.path) && r.path.toLowerCase().includes(query.toLowerCase()),
  );
  const change = (patch: RepositoryView) => update({ ...selection, ...patch });
  const renderRow = (row: Row) => (
    <Item
      key={row.source.id + '-' + row.item.number}
      row={row}
      open={open}
      session={active.get(row.source.id)}
      project={!go}
      selected={selected === row.item.number}
      searching={!!query}
    />
  );
  return (
    <View style={ui.fill}>
      {!!busy.size && (
        <View style={styles.filters}>
          {filters.map((name) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              aria-pressed={name === filter}
              onPress={() => change({ filter: name })}
              style={({ pressed }) => [styles.filter, pressed && ui.pressed]}
            >
              <Text style={[styles.chip, name === filter && styles.chosen]}>{name}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {(paths.size > 4 || !!selection.query) && (
        <TextInput
          accessibilityLabel={placeholder}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          style={styles.search}
          value={selection.query ?? ''}
          onChangeText={(value) => change({ query: value })}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
        />
      )}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        stickyHeaderIndices={groups.map((_, i) => 2 * i)}
      >
        {groups.flatMap(({ path, name, open: current, past }, index) => {
          const expanded =
            !!query || (selection.expanded?.[path] ?? (current.length > 0 || index === 0));
          const count = query ? past.length : (selection.past?.[path] ?? (current.length ? 0 : 5));
          const left = past.length - count;
          const show = (n: number) => change({ past: { ...selection.past, [path]: n } });
          return [
            <View key={'heading-' + path} style={[styles.heading, index > 0 && ui.divider]}>
              <Pressable
                accessibilityRole="button"
                disabled={!!query}
                aria-expanded={expanded}
                onPress={() => change({ expanded: { ...selection.expanded, [path]: !expanded } })}
                style={({ pressed }) => [styles.row, pressed && styles.selected]}
              >
                <Disclosure open={expanded} />
                <Text style={[ui.fill, ui.code, !current.length && styles.muted]} numberOfLines={1}>
                  {name}
                </Text>
                {!!current.length && (
                  <Text style={[ui.detail, styles.open]}>{current.length} open</Text>
                )}
                {!!past.length && <Text style={ui.detail}>{past.length} done</Text>}
              </Pressable>
            </View>,
            <View key={path}>
              {expanded && (
                <>
                  {current.map(renderRow)}
                  {!query && !!current.length && count > 0 && (
                    <Pressable
                      accessibilityRole="button"
                      aria-expanded
                      style={styles.row}
                      onPress={() => show(0)}
                    >
                      <Disclosure open />
                      <Text style={ui.detail}>{pastLabel(past)}</Text>
                    </Pressable>
                  )}
                  {past.slice(0, count).map(renderRow)}
                  {left > 0 && (
                    <Pressable
                      accessibilityRole="button"
                      aria-expanded={false}
                      style={styles.row}
                      onPress={() => show(count + pageSize)}
                    >
                      <Disclosure open={false} />
                      <Text style={ui.detail}>
                        {count === 0
                          ? pastLabel(past)
                          : left > pageSize
                            ? 'Show ' + pageSize + ' more of ' + left
                            : 'Show ' + left + ' more'}
                      </Text>
                    </Pressable>
                  )}
                </>
              )}
            </View>,
          ];
        })}
        {quiet.map((record) => (
          <View key={record.path} style={styles.quiet}>
            <Text style={ui.code}>{record.name}</Text>
            <Text style={ui.detail}>
              {record.computer} · {record.path}
            </Text>
          </View>
        ))}
        {!groups.length && !quiet.length && (
          <Text style={[styles.quiet, ui.detail]}>
            {query ? 'Nothing matches the search.' : 'Nothing here for this filter.'}
          </Text>
        )}
        {go && (
          <View style={[styles.actions, ui.divider]}>
            {sessions[0]?.destination.kind === 'repo' && (
              <Pressable accessibilityRole="button" style={styles.row} onPress={() => go('Git')}>
                <Text style={ui.detail}>Open Git</Text>
              </Pressable>
            )}
            <Pressable accessibilityRole="button" style={styles.row} onPress={() => go('Terminal')}>
              <Text style={ui.detail}>Open terminal</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const useStyles = createStyles(({ colors, ui }) =>
  StyleSheet.create({
    list: { paddingBottom: 24 },
    filters: { flexDirection: 'row', paddingHorizontal: 6, paddingTop: 4 },
    filter: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 3 },
    chip: {
      color: colors.muted,
      fontSize: 12,
      fontWeight: '500',
      paddingVertical: 6,
      paddingHorizontal: 10,
      borderRadius: 7,
    },
    chosen: { color: colors.text, backgroundColor: colors.raised },
    search: {
      marginHorizontal: 12,
      paddingHorizontal: 10,
      minHeight: 42,
      color: colors.text,
      fontSize: 13,
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: 6,
    },
    heading: { backgroundColor: colors.ground },
    row: { ...ui.row, gap: 8, minHeight: 44, paddingHorizontal: 14, paddingVertical: 5 },
    title: { fontSize: 13, lineHeight: 17, color: colors.text },
    muted: { color: colors.muted },
    selected: { backgroundColor: colors.raised },
    open: { color: colors.success },
    source: { paddingLeft: 37, paddingRight: 14, minHeight: 30, paddingBottom: 8 },
    quiet: { padding: 14, gap: 5 },
    actions: { flexDirection: 'row', marginTop: 6 },
  }),
);
