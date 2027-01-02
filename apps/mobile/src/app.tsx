import type { PropsWithChildren } from 'react';
import { StatusBar } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Preview } from './preview';
import { useAppearance } from './theme';

function PhoneScreen({ children }: PropsWithChildren) {
  const { colors, ui } = useAppearance();
  return (
    <SafeAreaView style={ui.fill}>
      <StatusBar barStyle={colors.light ? 'dark-content' : 'light-content'} />
      {children}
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
