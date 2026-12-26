import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import logoUrl from '../../assets/logo.svg';
import styles from './TrayPreview.module.css';

const trayName = { linux: 'system tray', darwin: 'menu bar', win32: 'taskbar' };

/** Says at the first close of the window what goes on without it. */
export function CloseNotice({
  working,
  tray,
  onClose,
  onConfirm,
}: {
  /** The number of agents at work. */
  working: number;
  /** The platform whose tray holds the icon, or null when the desktop shows no tray. */
  tray: keyof typeof trayName | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const icon = <img src={logoUrl} alt="the octopus" className={styles.inline} />;
  const title =
    working > 0
      ? working === 1
        ? 'Your agent keeps working'
        : `Your ${working} agents keep working`
      : `sessionhub stays in the ${tray ? trayName[tray] : 'background'}`;
  return (
    <ConfirmDialog
      title={title}
      icon="terminal"
      confirm="Close window"
      variant="primary"
      busy={false}
      error={null}
      onClose={onClose}
      onConfirm={onConfirm}
    >
      {tray ? (
        <p>
          Click {icon} in the {trayName[tray]} to open sessionhub again.{' '}
          {working > 0
            ? 'You still get a notification when an agent needs you.'
            : 'To end sessionhub, choose Quit in the menu of the octopus.'}
        </p>
      ) : (
        <p>
          Open sessionhub again to see them. While it is closed, you get no notifications. If you
          want them, minimize the window instead.
        </p>
      )}
    </ConfirmDialog>
  );
}
