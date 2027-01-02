import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { createStyles } from './theme';
import { ThemeArea } from './theme-area';
import type { ActivityPlacement } from './pane-layout';

type Props = {
  edge: 'left' | 'right';
  close: () => void;
  children: ReactNode;
  placement?: ActivityPlacement;
};

export function Drawer({ edge, close, children, placement }: Props) {
  const { colors, styles } = useStyles();
  const left = edge === 'left';
  const modal = !placement || placement.mode === 'drawer';
  const [slideIn] = useState(modal);
  const [offset] = useState(() => new Animated.Value(left ? -420 : 420));
  const root = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!slideIn) {
      offset.setValue(0);
      return;
    }
    Keyboard.dismiss();
    let active = true;
    const slide = Animated.timing(offset, {
      toValue: 0,
      duration: 185,
      useNativeDriver: Platform.OS !== 'web',
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (!active) return;
      if (reduced) offset.setValue(0);
      else slide.start();
    });
    return () => {
      active = false;
      slide.stop();
    };
  }, [offset, slideIn]);
  useEffect(() => {
    if (!modal || Platform.OS !== 'web' || !(root.current instanceof HTMLElement)) return;
    const drawer = root.current;
    const behind = Array.from(drawer.parentElement?.children ?? []).filter(
      (el): el is HTMLElement => el !== drawer && el instanceof HTMLElement,
    );
    for (const element of behind) element.inert = true;
    const prior = document.activeElement;
    drawer.querySelector<HTMLElement>('[aria-label^="Close "]')?.focus({ preventScroll: true });
    return () => {
      for (const element of behind) element.inert = false;
      if (prior instanceof HTMLElement) prior.focus({ preventScroll: true });
    };
  }, [modal]);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!document.querySelector('[role="dialog"][aria-modal="true"]')) close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [close]);
  return (
    <View
      style={[
        styles.overlay,
        !modal && {
          backgroundColor: colors.ground,
          width: placement?.width,
          left: 'auto',
        },
      ]}
      ref={root}
      accessibilityViewIsModal={modal}
      onAccessibilityEscape={close}
    >
      {modal && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={left ? 'Dismiss sessions' : 'Dismiss activity'}
          style={StyleSheet.absoluteFill}
          onPress={close}
        />
      )}
      <Animated.View
        style={[
          styles.drawer,
          {
            alignSelf: left ? 'flex-start' : 'flex-end',
            transform: [{ translateX: modal ? offset : 0 }],
          },
          placement && { width: placement.width, maxWidth: '100%' },
          left ? styles.left : styles.right,
        ]}
      >
        <ThemeArea place={left ? 'sidebar' : 'floating-panel'}>{children}</ThemeArea>
      </Animated.View>
    </View>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    overlay: { ...StyleSheet.absoluteFill, overflow: 'hidden', backgroundColor: '#0009' },
    drawer: {
      width: '89%',
      maxWidth: 420,
      flex: 1,
      backgroundColor: colors.ground,
      borderColor: colors.line,
    },
    left: { borderRightWidth: 1 },
    right: { borderLeftWidth: 1 },
  }),
);
