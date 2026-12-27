import { useEffect, useState } from 'react';
import type { CloseNotice } from '../../../shared/bridge.ts';
import { bridge } from '../../api/bridge.ts';
import logoUrl from '../../assets/logo.svg';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import styles from './CloseNotice.module.css';
import { trayName } from './tray-name.ts';

/** Says at the first close of the window what goes on without it. */
export function CloseNoticeDialog({
  tray,
  working,
  platform,
  onClose,
  onConfirm,
}: CloseNotice & { platform: string; onClose: () => void; onConfirm: () => void }) {
  const place = trayName(platform);
  const title =
    working > 1
      ? `Your ${working} agents keep working`
      : working === 1
        ? 'Your agent keeps working'
        : `sessionhub stays in the ${place}`;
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
          Click <img src={logoUrl} alt="the octopus" className={styles.octopus} /> in the {place} to
          open sessionhub again.{' '}
          {working > 0
            ? 'You still get a notification when an agent needs you.'
            : 'To end sessionhub, choose Quit in the menu of the octopus.'}
        </p>
      ) : (
        <p>
          Open sessionhub again to see them. While it is closed, you get no notifications, unless
          the floating panel is open. If you want them, minimize the window instead.
        </p>
      )}
    </ConfirmDialog>
  );
}

/** Shows the notice of the main process, which holds back the first close for it. */
export function CloseNotices() {
  const [notice, setNotice] = useState<CloseNotice | null>(null);
  useEffect(() => bridge().appWindow.onCloseNotice(setNotice), []);
  // A second close of the window, past the notice, hides it.
  useEffect(() => bridge().appWindow.onHide(() => setNotice(null)), []);
  if (!notice) return null;
  return (
    <CloseNoticeDialog
      {...notice}
      platform={bridge().platform}
      onClose={() => setNotice(null)}
      onConfirm={() => {
        setNotice(null);
        void bridge().appWindow.close();
      }}
    />
  );
}
