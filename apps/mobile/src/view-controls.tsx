import { useEffect, useRef, type ComponentRef, type ReactNode } from 'react';
import { BackHandler, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import X from 'lucide-react-native/icons/x';
import Pin from 'lucide-react-native/icons/pin';
import PinOff from 'lucide-react-native/icons/pin-off';
import type { ActivityPlacement } from './pane-layout';
import { createStyles, type MobileTheme } from './theme';
import { ThemePicker } from './theme-picker';

export function ActivityToolbar({
  children,
  close,
  placement,
}: {
  children: ReactNode;
  close?: () => void;
  placement?: ActivityPlacement;
}) {
  const { colors, ui, styles } = useStyles();
  const pinned = placement?.mode === 'pinned';
  const PinIcon = pinned ? PinOff : Pin;
  return (
    <View accessibilityRole="toolbar" accessibilityLabel="Activity panel" style={styles.toolbar}>
      {children}
      {placement?.togglePin && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={pinned ? 'Unpin activity panel' : 'Pin activity panel'}
          onPress={placement.togglePin}
          style={({ pressed }) => [ui.iconButton, styles.closePanel, pressed && ui.pressed]}
        >
          <PinIcon size={16} color={pinned ? colors.text : colors.icon} />
        </Pressable>
      )}
      {close && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close activity panel"
          onPress={close}
          style={({ pressed }) => [ui.iconButton, styles.closePanel, pressed && ui.pressed]}
        >
          <X size={17} color={colors.icon} />
        </Pressable>
      )}
    </View>
  );
}

export function TabBar<T extends string>({
  items,
  value,
  onSelect,
  compact = false,
  iconTab,
  indicator,
}: {
  compact?: boolean;
  iconTab?: { item: T; icon: ReactNode };
  indicator?: { item: T; content: ReactNode };
  items: readonly T[];
  value: T | undefined;
  onSelect: (value: T) => void;
}) {
  const { colors, ui, styles } = useStyles();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const positions = useRef(new Map<string, number>());
  useEffect(() => {
    if (!value) return;
    scroll.current?.scrollTo({
      x: Math.max(0, (positions.current.get(value) ?? 0) - 72),
      animated: false,
    });
  }, [value]);
  return (
    <View style={styles.tabs}>
      <ScrollView
        ref={scroll}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tabRow}
        keyboardShouldPersistTaps="handled"
      >
        {items.map((item) => (
          <Pressable
            key={item}
            accessibilityRole="tab"
            accessibilityLabel={iconTab?.item === item ? item : undefined}
            aria-selected={value === item}
            onLayout={({ nativeEvent }) => positions.current.set(item, nativeEvent.layout.x)}
            style={({ pressed }) => [
              styles.tab,
              compact && { paddingHorizontal: 4 },
              iconTab?.item === item && styles.iconTab,
              value === item && styles.selected,
              pressed && ui.pressed,
            ]}
            onPress={() => onSelect(item)}
          >
            <View style={styles.tabLabel}>
              {iconTab?.item === item ? (
                iconTab.icon
              ) : (
                <Text
                  style={[
                    ui.label,
                    compact && { fontSize: 12 },
                    { color: value === item ? colors.text : colors.muted },
                  ]}
                >
                  {item}
                </Text>
              )}
              {indicator?.item === item && indicator.content}
            </View>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

export function LinkRow({
  title,
  subtitle,
  attention,
  icon,
  onPress,
}: {
  title: string;
  subtitle?: string;
  attention?: boolean;
  icon?: ReactNode;
  onPress: () => void;
}) {
  const { colors, ui, styles } = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.link, ui.row, pressed && ui.pressed]}
    >
      {icon}
      <View style={ui.fill}>
        <Text style={[ui.label, attention && { color: colors.attention }]}>{title}</Text>
        {subtitle && <Text style={ui.detail}>{subtitle}</Text>}
      </View>
      <ChevronRight size={16} color={colors.icon} />
    </Pressable>
  );
}

export function OverviewPage({
  hinge,
  summary,
  children,
}: {
  hinge?: number;
  summary: ReactNode;
  children: ReactNode;
}) {
  const { ui } = useStyles();
  const columns = hinge
    ? { flexDirection: 'row' as const, gap: hinge + 28, maxWidth: '100%' as const }
    : undefined;
  const section = [!!hinge && ui.fill, { gap: 10 }];
  return (
    <ScrollView contentContainerStyle={[ui.page, columns]}>
      <View style={section}>{summary}</View>
      <View style={section}>{children}</View>
    </ScrollView>
  );
}

export const initialSettings = {
  compact: true,
  dualScreen: false,
  codeSize: 13,
  wrap: true,
  numbers: true,
};
export type Preferences = typeof initialSettings;

export function SettingsView({
  theme,
  chooseLayout,
  settings,
  onChange,
  onClose,
}: {
  theme: MobileTheme;
  chooseLayout: boolean;
  settings: Preferences;
  onChange: (settings: Preferences) => void;
  onClose: () => void;
}) {
  const { colors, ui, styles } = useStyles();
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => back.remove();
  }, [onClose]);
  function toggle(key: 'compact' | 'dualScreen' | 'wrap' | 'numbers', label: string) {
    return (
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel={label}
        aria-checked={settings[key]}
        onPress={() => onChange({ ...settings, [key]: !settings[key] })}
        style={[ui.row, styles.setting]}
      >
        <Text style={[ui.fill, ui.body]}>{label}</Text>
        <View style={[styles.track, settings[key] && styles.on]}>
          <View style={styles.knob} />
        </View>
      </Pressable>
    );
  }
  return (
    <View style={[ui.fill, styles.settings]}>
      <View style={[ui.row, styles.heading]}>
        <Text accessibilityRole="header" style={[ui.fill, ui.title]}>
          Settings
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close settings"
          style={ui.iconButton}
          onPress={onClose}
        >
          <X size={20} color={colors.text} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={ui.page}>
        <Text style={ui.section}>Appearance</Text>
        <ThemePicker theme={theme} />
        <View style={ui.card}>{toggle('compact', 'Compact layout')}</View>
        <Text style={ui.detail}>
          Adjusts chat text and session rows. Your device’s text size still applies.
        </Text>
        {chooseLayout && (
          <>
            <View style={ui.card}>{toggle('dualScreen', 'Dual screen layout')}</View>
            <Text style={ui.detail}>
              Leave space for a hinge. Pin Activity to keep it on the right screen.
            </Text>
          </>
        )}
        <Text style={ui.section}>Code and terminal</Text>
        <View style={ui.card}>
          <Text style={ui.label}>Text size</Text>
          <View style={ui.row}>
            {['Small', 'Medium', 'Large'].map((name, i) => {
              const codeSize = 11 + i * 2;
              const active = codeSize === settings.codeSize;
              return (
                <Pressable
                  key={name}
                  accessibilityRole="radio"
                  accessibilityLabel={name}
                  aria-checked={active}
                  onPress={() => onChange({ ...settings, codeSize })}
                  style={[styles.size, active && styles.chosen]}
                >
                  <Text style={[ui.label, active && { color: colors.accent }]}>{name}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={[ui.code, { fontSize: settings.codeSize }]}>const icon = 'octopus';</Text>
        </View>
        <Text style={ui.section}>Changes</Text>
        <View style={ui.card}>
          {toggle('wrap', 'Wrap long lines')}
          {toggle('numbers', 'Show line numbers')}
        </View>
        <View style={ui.row}>
          <Check color={colors.success} size={15} />
          <Text style={[ui.detail, ui.fill]}>
            Settings apply to all sessions until this preview reloads.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    toolbar: { flexDirection: 'row' },
    closePanel: {
      borderRadius: 0,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    tabs: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line, flexShrink: 0 },
    tabRow: { flexGrow: 1 },
    tabLabel: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    iconTab: { width: 48, flexGrow: 0 },
    tab: {
      flexGrow: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 8,
      minHeight: 44,
      minWidth: 44,
      borderBottomWidth: 2,
      borderBottomColor: 'transparent',
    },
    selected: { borderBottomColor: colors.accent },
    link: {
      minHeight: 44,
      paddingVertical: 9,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    settings: { alignSelf: 'center', width: '100%', maxWidth: 620 },
    heading: {
      paddingLeft: 16,
      paddingRight: 6,
      borderBottomWidth: 1,
      borderColor: colors.line,
      minHeight: 52,
    },
    setting: { minHeight: 44 },
    track: { width: 38, height: 23, padding: 3, borderRadius: 12, backgroundColor: colors.faint },
    on: { alignItems: 'flex-end', backgroundColor: colors.accent },
    knob: { width: 17, height: 17, borderRadius: 9, backgroundColor: colors.ground },
    size: {
      flex: 1,
      minHeight: 44,
      backgroundColor: colors.raised,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chosen: { backgroundColor: colors.sent },
  }),
);
