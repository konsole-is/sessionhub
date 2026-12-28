import { matchShortcut, type KeyInput, type ShortcutMap } from '../../keys/shortcuts-map.ts';

/** What holds a run open: the push-to-talk key, a click of the microphone button, or nothing. */
export type Holding = 'key' | 'click' | null;

/** An input that can start or stop listening. */
export type TalkInput =
  { kind: 'keydown'; repeat: boolean } | { kind: 'keyup' } | { kind: 'blur' } | { kind: 'click' };

/**
 * What an input does to listening. The key starts it on keydown and stops it on keyup, or
 * when the window loses the focus, because the keyup then never comes. A click starts it, and
 * the next click stops it. A key event does not stop a run that a click started.
 */
export function nextTalk(
  holding: Holding,
  input: TalkInput,
): { holding: Holding; command: 'start' | 'stop' | null } {
  const stay = { holding, command: null };
  switch (input.kind) {
    case 'keydown':
      return holding === null && !input.repeat ? { holding: 'key', command: 'start' } : stay;
    case 'keyup':
    case 'blur':
      return holding === 'key' ? { holding: null, command: 'stop' } : stay;
    case 'click':
      return holding === null
        ? { holding: 'click', command: 'start' }
        : { holding: null, command: 'stop' };
  }
}

/**
 * Whether a keydown is the push-to-talk shortcut. A key that an input method is composing is
 * not. With `inTextField` the answer is always no, because a field with a microphone handles the
 * shortcut itself and any other field keeps the key.
 */
export function isTalkKey(
  input: KeyInput & { isComposing?: boolean; inTextField?: boolean },
  map: ShortcutMap,
): boolean {
  if (input.isComposing || input.inTextField) return false;
  return matchShortcut(map, input) === 'pushToTalk';
}

/** Whether a keyup releases the push-to-talk shortcut: its key, or any of its modifiers. */
export function releasesTalk(input: Pick<KeyInput, 'key' | 'code'>, map: ShortcutMap): boolean {
  const shortcut = map.get('pushToTalk')?.key;
  if (!shortcut) return false;
  if (input.code === shortcut.code) return true;
  // The map turned Mod into Ctrl outside macOS, so mod is the Command key here.
  return (
    (input.key === 'Alt' && shortcut.alt) ||
    (input.key === 'Shift' && shortcut.shift) ||
    (input.key === 'Control' && shortcut.ctrl) ||
    (input.key === 'Meta' && shortcut.mod)
  );
}
