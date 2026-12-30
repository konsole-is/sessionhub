import { useEffect, useState } from 'react';
import type { Notice } from '../../../shared/bridge.ts';
import { bridge } from '../../api/bridge.ts';

/** Every notice of the bell, the newest first. Empty until the main process answers. */
export function useNotices(): Notice[] {
  const [notices, setNotices] = useState<Notice[]>([]);
  useEffect(() => bridge().alerts.onInbox((items) => setNotices(items)), []);
  return notices;
}
