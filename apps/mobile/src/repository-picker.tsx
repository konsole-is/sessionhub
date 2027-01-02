import type { LauncherEntry } from '@sessionhub/protocol';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Folder from 'lucide-react-native/icons/folder';
import FolderGit from 'lucide-react-native/icons/folder-git-2';
import Search from 'lucide-react-native/icons/search';
import X from 'lucide-react-native/icons/x';
import type { SampleSession } from './sessions';
import { repositories, type Computer } from './repositories';
import { createStyles } from './theme';

type Props = {
  sessions: SampleSession[];
  computer: Computer;
  selected?: LauncherEntry;
  query: string;
  onQuery: (value: string) => void;
  onChoose: (entry: LauncherEntry) => void;
  openFolder: () => void;
};

export function RepositoryPicker({
  sessions,
  computer,
  selected,
  query,
  onQuery,
  onChoose,
  openFolder,
}: Props) {
  const { colors, ui, styles } = useStyles();
  const entries = repositories[computer];
  const recentPaths = [
    ...new Set(
      sessions
        .filter((s) => s.computer === computer && s.destination.kind === 'repo')
        .map((s) => s.destination.path),
    ),
  ].slice(0, 3);
  const recent = recentPaths.flatMap((path) => entries.filter((r) => r.path === path));
  const term = query.trim().toLowerCase();
  const found = entries
    .filter((entry) =>
      term ? entry.path.toLowerCase().includes(term) : !recentPaths.includes(entry.path),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  const rows = term ? found : [...recent, ...found];
  return (
    <View style={ui.fill}>
      <View style={styles.search}>
        <Search color={colors.icon} size={17} />
        <TextInput
          value={query}
          onChangeText={onQuery}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          accessibilityLabel="Search repositories"
          placeholder="Search by name or path"
          placeholderTextColor={colors.muted}
          style={[ui.fill, ui.body, styles.field]}
        />
        {!!query && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear repository search"
            style={ui.iconButton}
            onPress={() => onQuery('')}
          >
            <X color={colors.icon} size={16} />
          </Pressable>
        )}
      </View>
      <View style={styles.tools}>
        <Text style={ui.detail} accessibilityLiveRegion="polite">
          {rows.length} {rows.length === 1 ? 'repository' : 'repositories'}
        </Text>
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.folder, pressed && ui.pressed]}
          onPress={openFolder}
        >
          <Folder size={15} color={colors.icon} />
          <Text style={ui.label}>Open a folder</Text>
        </Pressable>
      </View>
      <FlatList
        key={term}
        data={rows}
        initialNumToRender={12}
        windowSize={5}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        keyExtractor={(item) => item.path}
        extraData={selected?.path}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={ui.label}>No matching repositories</Text>
            <Text style={ui.detail}>Try another name or path on {computer}.</Text>
          </View>
        }
        renderItem={({ item, index }) => {
          const active = item.path === selected?.path;
          const section =
            !term &&
            (index === recent.length ? 'Repositories' : index === 0 ? 'Recent' : undefined);
          return (
            <View>
              {section && (
                <Text accessibilityRole="header" style={styles.section}>
                  {section}
                </Text>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={'Select ' + item.path}
                accessibilityState={{ selected: active }}
                onPress={() => onChoose(item)}
                style={({ pressed }) => [
                  styles.entry,
                  active && styles.current,
                  pressed && ui.pressed,
                ]}
              >
                <FolderGit color={active ? colors.text : colors.icon} size={18} />
                <View style={[ui.fill, styles.names]}>
                  <Text style={ui.label}>{item.name}</Text>
                  <Text style={ui.detail}>{item.path}</Text>
                </View>
                {active ? (
                  <Check color={colors.text} size={16} />
                ) : (
                  <ChevronRight color={colors.faint} size={15} />
                )}
              </Pressable>
            </View>
          );
        }}
      />
    </View>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      paddingLeft: 12,
      marginHorizontal: 14,
      marginTop: 14,
      backgroundColor: colors.raised,
      borderRadius: 11,
    },
    field: { minHeight: 44 },
    tools: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
    },
    folder: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
    entry: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 10,
      paddingHorizontal: 17,
      minHeight: 58,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    names: { gap: 3 },
    current: { backgroundColor: colors.raised },
    section: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.muted,
      backgroundColor: colors.panel,
      paddingVertical: 7,
      paddingHorizontal: 16,
    },
    empty: { alignItems: 'center', padding: 24, gap: 5 },
  }),
);
