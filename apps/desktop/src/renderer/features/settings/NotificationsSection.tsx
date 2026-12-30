import { useId } from 'react';
import type { Config } from '@sessionhub/protocol';
import { ALERT_SOUNDS } from '@sessionhub/protocol/auto-fix';
import { playAlertSound, soundNames } from '../alerts/sounds.ts';
import { Button } from '../../components/Button.tsx';
import { CheckSetting, SelectSetting } from './fields.tsx';
import { useHiddenBySearch } from './search.ts';
import { SettingsGroup } from './SettingsGroup.tsx';
import type { SectionProps } from './SettingsView.tsx';
import styles from './Settings.module.css';

type NotificationSettings = Config['reviews']['notifications'];

/** The Notifications tab of Settings: desktop notifications of what waits, with a preview, and their sound. */
export function NotificationsSection({ config, save, errors }: SectionProps) {
  const settings = config.reviews.notifications;
  const set = <K extends keyof NotificationSettings>(field: K, value: NotificationSettings[K]) =>
    save(`reviews.notifications.${field}`, (current) => ({
      ...current,
      reviews: {
        ...current.reviews,
        notifications: { ...current.reviews.notifications, [field]: value },
      },
    }));
  return (
    <>
      <SettingsGroup
        id="desktop-notifications"
        description={`Sessions and projects notify you when they need you. ${
          config.reviews.autoFix
            ? 'With auto-fix on, Git alerts only cover questions.'
            : 'Git also alerts you once per new entry that needs your attention.'
        } Notifications pause while sessionhub is closed.`}
      >
        <CheckSetting
          label="Show desktop notifications"
          checked={settings.enabled}
          error={errors['reviews.notifications.enabled']}
          onSave={(value) => set('enabled', value)}
        />
        <CheckSetting
          label="Not while I look at this session"
          hint="Skip popups for the session or project in the focused window. The bell still lists its alerts."
          checked={settings.notWhileLooking}
          error={errors['reviews.notifications.notWhileLooking']}
          faded={!settings.enabled}
          onSave={(value) => set('notWhileLooking', value)}
        />
        <NotificationPreview />
      </SettingsGroup>
      <SettingsGroup id="sound">
        <CheckSetting
          label="Play a sound"
          checked={settings.sound}
          error={errors['reviews.notifications.sound']}
          onSave={(value) => set('sound', value)}
        />
        <SelectSetting
          label="Sound"
          value={settings.soundName}
          options={ALERT_SOUNDS.map((sound) => ({ value: sound, label: soundNames[sound] }))}
          error={errors['reviews.notifications.soundName']}
          faded={!settings.sound}
          onSave={(value) => set('soundName', value)}
        >
          <Button size="sm" onClick={() => playAlertSound(settings.soundName)}>
            Play
          </Button>
        </SelectSetting>
      </SettingsGroup>
    </>
  );
}

/** A notification as it shows, which hides during a search unless its group matches whole. */
function NotificationPreview() {
  const previewId = useId();
  const hidden = useHiddenBySearch();
  return (
    <div className={`${styles.row} ${styles.wide}`} hidden={hidden}>
      <div className={styles.rowText}>
        <span id={previewId} className={styles.label}>
          A notification
        </span>
      </div>
      <div aria-labelledby={previewId} role="group" className={styles.preview}>
        <strong>acme/widgets #5: octocat commented</strong>
        <br />
        Please rename this to fetchWidgets.
      </div>
    </div>
  );
}
