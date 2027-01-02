import type { Place } from '@sessionhub/protocol/themes';
import { useContext, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { AppearanceContext, ThemeContext } from './theme';

export function ThemeArea({
  place,
  children,
  style,
}: {
  place: Place;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const appearance = useContext(ThemeContext)(place);
  const { colors, ui } = appearance;
  return (
    <AppearanceContext.Provider value={appearance}>
      <View
        style={[
          ui.fill,
          { backgroundColor: colors.ground, backgroundImage: colors.gradient },
          style,
        ]}
      >
        {children}
      </View>
    </AppearanceContext.Provider>
  );
}
