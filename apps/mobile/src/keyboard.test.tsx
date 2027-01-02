import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { KeyboardAvoidingView } from 'react-native';
import type * as ReactNative from 'react-native';
import { afterEach, expect, test, vi } from 'vitest';
import { App } from './app';

const insets = vi.hoisted(() => ({ top: 59, bottom: 34, left: 0, right: 0 }));
vi.mock('react-native-safe-area-context', async () => {
  const { Fragment } = await import('react');
  return { SafeAreaProvider: Fragment, SafeAreaView: 'div', useSafeAreaInsets: () => insets };
});
vi.mock('react-native', async (importOriginal) => {
  const native = await importOriginal<typeof ReactNative>();
  return {
    ...native,
    Platform: { ...native.Platform, OS: 'ios' },
    KeyboardAvoidingView: vi.fn(({ children }) => children),
  };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  insets.top = 59;
});

test.each(['session', 'project', 'new session'])(
  'iOS keyboard padding follows the top safe area on the %s screen',
  async (page) => {
    const user = userEvent.setup();
    const { rerender } = render(<App />);
    if (page === 'project') {
      await user.click(screen.getByRole('tab', { name: 'Projects' }));
      await user.click(screen.getByLabelText('Open project SessionHub'));
    } else if (page === 'session') {
      await user.click(screen.getByText('Review the app icon'));
    } else {
      await user.click(screen.getByLabelText('New session'));
    }
    const keyboard = () => vi.mocked(KeyboardAvoidingView).mock.lastCall?.[0];
    expect(keyboard()).toMatchObject({ behavior: 'padding', keyboardVerticalOffset: 59 });
    insets.top = 0;
    rerender(<App />);
    expect(keyboard()).toMatchObject({ behavior: 'padding', keyboardVerticalOffset: 0 });
  },
);
