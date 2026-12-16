import type { AlertSound } from '@sessionhub/protocol/auto-fix';
import bell from '../../assets/sounds/bell.wav';
import chime from '../../assets/sounds/chime.wav';
import drop from '../../assets/sounds/drop.wav';

const urls: Record<AlertSound, string> = { bell, chime, drop };

/** The names of the sounds, by setting value. */
export const soundNames: Record<AlertSound, string> = {
  chime: 'Chime',
  bell: 'Bell',
  drop: 'Drop',
};

/** Plays a sound of the app. A page that may not play sound yet plays nothing. */
export function playAlertSound(sound: AlertSound): void {
  const playing = new Audio(urls[sound]).play() as Promise<void> | undefined;
  void playing?.catch(() => {});
}
