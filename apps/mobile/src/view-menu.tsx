import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import Activity from 'lucide-react-native/icons/activity';
import Check from 'lucide-react-native/icons/check';
import BookOpen from 'lucide-react-native/icons/book-open';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import FileDiff from 'lucide-react-native/icons/file-diff';
import FolderGit from 'lucide-react-native/icons/folder-git-2';
import GitBranch from 'lucide-react-native/icons/git-branch';
import Link from 'lucide-react-native/icons/link-2';
import ListTree from 'lucide-react-native/icons/list-tree';
import Network from 'lucide-react-native/icons/network';
import Paperclip from 'lucide-react-native/icons/paperclip';
import SquareTerminal from 'lucide-react-native/icons/square-terminal';
import { createStyles } from './theme';
import { useWebEscape } from './use-web-escape';
import { useWebModalFocus } from './use-web-modal-focus';

const icons = {
  Activity,
  Design: BookOpen,
  Artifacts: Paperclip,
  Repositories: FolderGit,
  Impact: Network,
  References: Link,
  Plan: ListTree,
  Phases: ListTree,
  Git: GitBranch,
  Changes: FileDiff,
  Terminal: SquareTerminal,
};

export const moreButtonWidth = 48;

export function panelTabs<T extends keyof typeof icons>(
  items: readonly T[],
  capacity: number,
  selected?: T,
) {
  const visible = items.slice(0, capacity);
  if (selected && items.indexOf(selected) >= capacity && visible.length) {
    visible[visible.length - 1] = selected;
  }
  return { visible, overflow: items.filter((item) => !visible.includes(item)) };
}

export function MoreButton({
  label,
  expanded,
  active,
  onPress,
}: {
  label: string;
  expanded: boolean;
  active?: boolean;
  onPress: () => void;
}) {
  const { colors, ui, styles } = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-expanded={expanded}
      onPress={onPress}
      style={({ pressed }) => [styles.more, pressed && ui.pressed]}
    >
      <Ellipsis size={21} color={expanded || active ? colors.text : colors.icon} />
    </Pressable>
  );
}

export function ViewMenu<T extends keyof typeof icons>({
  items,
  selected,
  onSelect,
  dismiss,
  rightInset = 0,
}: {
  items: readonly T[];
  selected?: string;
  onSelect: (name: T) => void;
  dismiss: () => void;
  rightInset?: number;
}) {
  const { colors, ui, styles } = useStyles();
  useWebEscape('menu', dismiss);
  const root = useWebModalFocus('menu');
  return (
    <View
      ref={root}
      style={styles.overlay}
      accessibilityViewIsModal
      onAccessibilityEscape={dismiss}
    >
      <Pressable
        accessibilityLabel="Dismiss menu"
        accessibilityRole="button"
        tabIndex={-1}
        style={StyleSheet.absoluteFill}
        onPress={dismiss}
      />
      <ScrollView
        style={[styles.menu, { marginRight: rightInset + 8 }]}
        keyboardShouldPersistTaps="handled"
      >
        {items.map((name) => {
          const Icon: LucideIcon = icons[name];
          return (
            <Pressable
              key={name}
              accessibilityRole="button"
              aria-pressed={selected === name}
              onPress={() => onSelect(name)}
              style={({ pressed }) => [ui.row, styles.item, pressed && ui.pressed]}
            >
              <Icon color={colors.icon} size={18} />
              <Text style={[ui.label, ui.fill]}>{name}</Text>
              {selected === name && <Check size={16} color={colors.text} />}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    more: {
      width: moreButtonWidth,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    overlay: { ...StyleSheet.absoluteFill, alignItems: 'flex-end', backgroundColor: '#0005' },
    menu: {
      marginTop: 4,
      flexGrow: 0,
      borderRadius: 12,
      borderColor: colors.line,
      borderWidth: 1,
      minWidth: 190,
      padding: 4,
      backgroundColor: colors.raised,
    },
    item: { minHeight: 48, paddingHorizontal: 14 },
  }),
);
