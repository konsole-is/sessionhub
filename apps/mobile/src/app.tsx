import type { PropsWithChildren } from 'react';
import { StatusBar } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardOffset } from './keyboard-screen';
import { Preview } from './preview';
import { useAppearance } from './theme';

function PhoneScreen({ children }: PropsWithChildren) {
  const { colors, ui } = useAppearance();
  const { top } = useSafeAreaInsets();
  return (
    <SafeAreaView style={ui.fill}>
      <StatusBar barStyle={colors.light ? 'dark-content' : 'light-content'} />
      <KeyboardOffset.Provider value={top}>{children}</KeyboardOffset.Provider>
    </SafeAreaView>
  );
}

export function App() {
  return (
    <SafeAreaProvider>
      <Preview activityTab phoneDrawers projectNavigation Frame={PhoneScreen} />
    </SafeAreaProvider>
  );
}
