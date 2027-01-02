import { useEffect } from 'react';
import { Platform } from 'react-native';

export function useWebEscape(layer: 'menu' | 'drawer', dismiss: () => void) {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const capture = layer === 'menu';
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    document.addEventListener('keydown', escape, capture);
    return () => document.removeEventListener('keydown', escape, capture);
  }, [layer, dismiss]);
}
