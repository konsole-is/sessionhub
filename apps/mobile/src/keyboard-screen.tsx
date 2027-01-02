import { createContext, useContext, type PropsWithChildren } from 'react';
import { KeyboardAvoidingView, Platform, type ViewProps } from 'react-native';

export const KeyboardOffset = createContext(0);

export function KeyboardScreen({ style, children }: PropsWithChildren<Pick<ViewProps, 'style'>>) {
  const top = useContext(KeyboardOffset);
  const ios = Platform.OS === 'ios';
  return (
    <KeyboardAvoidingView
      style={style}
      behavior={ios ? 'padding' : undefined}
      keyboardVerticalOffset={ios ? top : 0}
    >
      {children}
    </KeyboardAvoidingView>
  );
}
