import {
  builtInThemes,
  keptTheme,
  midnight,
  resolveTheme,
  savedThemes,
  themeInUse,
  type Place,
  type Theme,
  type ThemeSettings,
} from '@sessionhub/protocol/themes';
import { createContext, useContext, useMemo, useState } from 'react';
import { Platform, StyleSheet } from 'react-native';

function palette(theme: Theme, place: Place, values: Record<string, string>) {
  const panelGround = place === 'sidebar' || place === 'dialogs' || place === 'floating-panel';
  return {
    ground: panelGround ? values.surface! : values.bg!,
    panel: panelGround ? values.bg! : values.surface!,
    gradient: values.ground!.startsWith('linear-gradient') ? values.ground : undefined,
    light: values['on-text'] === '#ffffff',
    line: values.border!,
    accent: values['accent-text']!,
    accentFill: values.accent!,
    onAccent: values['on-accent']!,
    attention: values['attention-text']!,
    attentionFill: values.attention!,
    onAttention: values['on-attention']!,
    recording: values['recording-text']!,
    success: values['done-text']!,
    danger: values['danger-text']!,
    private: values['private-text']!,
    text: values.text!,
    icon: values['text-muted']!,
    muted: values['text-muted']!,
    faint: values['text-dim']!,
    raised: values['surface-raised']!,
    prompt: values['attention-tint']!,
    sent: values['diff-selected']!,
    added: values['diff-add']!,
    removed: values['diff-del']!,
    range: values['code-range']!,
    inserted: values['code-inserted']!,
    deleted: values['code-deleted']!,
    states: theme.states,
  };
}

export type Colors = ReturnType<typeof palette>;

function commonStyles(colors: Colors) {
  return StyleSheet.create({
    fill: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    title: { fontSize: 15, fontWeight: '600', color: colors.text, letterSpacing: -0.2 },
    body: { fontSize: 14, lineHeight: 20, color: colors.text },
    detail: { fontSize: 12, lineHeight: 16, color: colors.muted },
    label: { fontSize: 13, fontWeight: '600', color: colors.text },
    section: { fontSize: 15, fontWeight: '600', color: colors.text, marginTop: 4 },
    page: {
      padding: 14,
      gap: 10,
      width: '100%',
      alignSelf: 'center',
      maxWidth: 760,
      paddingBottom: 24,
    },
    card: {
      borderRadius: 12,
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.line,
      padding: 12,
      gap: 10,
    },
    code: {
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
      color: colors.text,
      fontSize: 13,
    },
    iconButton: {
      width: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 22,
    },
    pressed: { opacity: 0.6 },
    divider: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth },
  });
}

function appearances(theme: Theme) {
  const { values } = resolveTheme(theme);
  const byPlace = new Map<Place, { colors: Colors; ui: ReturnType<typeof commonStyles> }>();
  return (place: Place) => {
    const existing = byPlace.get(place);
    if (existing) return existing;
    const colors = palette(theme, place, values[place]);
    const appearance = { colors, ui: commonStyles(colors) };
    byPlace.set(place, appearance);
    return appearance;
  };
}

const defaults = appearances(midnight);
export const AppearanceContext = createContext(defaults('base'));
export const ThemeContext = createContext(defaults);
export const useAppearance = () => useContext(AppearanceContext);

export function createStyles<T>(make: (appearance: ReturnType<typeof useAppearance>) => T) {
  const cache = new WeakMap<Colors, T>();
  return function useStyles(place?: Place) {
    const theme = useContext(ThemeContext);
    const current = useAppearance();
    const appearance = place ? theme(place) : current;
    let styles = cache.get(appearance.colors);
    if (!styles) {
      styles = make(appearance);
      cache.set(appearance.colors, styles);
    }
    return { ...appearance, styles };
  };
}

export function useMobileTheme(settings?: ThemeSettings) {
  const [choice, choose] = useState<string>();
  const desktop = useMemo(() => themeInUse(settings), [settings]);
  const themes = useMemo(() => {
    if (!settings) return builtInThemes;
    const kept = keptTheme(settings);
    return [
      ...builtInThemes,
      ...savedThemes(settings).map((entry) => entry.shown),
      ...(kept ? [kept.shown] : []),
    ];
  }, [settings]);
  const selected = themes.find((theme) => theme.id === choice);
  if (choice && !selected) choose(undefined);
  const active = selected ?? desktop;
  const appearance = useMemo(
    () => (active === midnight ? defaults : appearances(active)),
    [active],
  );
  return { appearance, active, selected, desktop, themes, choose };
}
export type MobileTheme = ReturnType<typeof useMobileTheme>;
