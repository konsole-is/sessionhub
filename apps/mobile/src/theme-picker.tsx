import type { Theme } from '@sessionhub/protocol/themes';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import Monitor from 'lucide-react-native/icons/monitor';
import { Disclosure } from './control-icon';
import { useAppearance, type MobileTheme } from './theme';

function Swatch({ theme }: { theme: Theme }) {
  const { background, accent, attention, success } = theme.base;
  const ground = typeof background === 'string' ? background : background.stops[0];
  return (
    <View
      aria-hidden
      style={[styles.swatch, { backgroundColor: ground, borderColor: theme.base.border.color }]}
    >
      {[accent, success, attention].map((color, i) => (
        <View key={i} style={[styles.dot, { backgroundColor: color }]} />
      ))}
    </View>
  );
}

export function ThemePicker({ theme }: { theme: MobileTheme }) {
  const { colors, ui } = useAppearance();
  const [open, setOpen] = useState(false);
  const { desktop, selected, active, themes, choose } = theme;
  const label = selected?.name ?? 'Follow desktop';
  function option(item?: Theme) {
    const checked = item === selected;
    const name = item?.name ?? 'Follow desktop';
    return (
      <Pressable
        key={item ? 'theme-' + item.id : 'follow'}
        accessibilityRole="radio"
        accessibilityLabel={item ? item.name : 'Follow desktop, ' + desktop.name}
        aria-checked={checked}
        style={({ pressed }) => [ui.row, styles.option, ui.divider, pressed && ui.pressed]}
        onPress={() => choose(item?.id)}
      >
        {item ? (
          <Swatch theme={item} />
        ) : (
          <View style={styles.monitor}>
            <Monitor size={17} color={colors.icon} />
          </View>
        )}
        <Text style={[ui.body, ui.fill, checked && { color: colors.accent }]}>{name}</Text>
        {!item && (
          <Text style={[ui.detail, styles.name]} numberOfLines={1}>
            {desktop.name}
          </Text>
        )}
        {checked && <Check size={17} color={colors.accent} />}
      </Pressable>
    );
  }
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={'Theme, ' + label + (selected ? '' : ', ' + active.name)}
        aria-expanded={open}
        style={({ pressed }) => [ui.row, styles.row, pressed && ui.pressed]}
        onPress={() => setOpen(!open)}
      >
        <Text style={[ui.body, ui.fill]}>Theme</Text>
        <Swatch theme={active} />
        <Text style={[ui.label, styles.name]} numberOfLines={1}>
          {selected ? label : 'Desktop · ' + active.name}
        </Text>
        <Disclosure open={open} />
      </Pressable>
      {open && (
        <View accessibilityRole="radiogroup" accessibilityLabel="Theme">
          {option()}
          {themes.map(option)}
          <Text style={[ui.detail, styles.note]}>
            Your choice applies only to this preview. Manage themes on desktop.
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 44, paddingHorizontal: 2 },
  option: { minHeight: 44, paddingHorizontal: 4, paddingVertical: 6 },
  monitor: { width: 44, alignItems: 'center' },
  swatch: {
    width: 44,
    height: 24,
    borderWidth: 1,
    borderRadius: 5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  dot: { height: 7, width: 7, borderRadius: 4 },
  name: { maxWidth: '46%' },
  note: { paddingVertical: 8 },
});
