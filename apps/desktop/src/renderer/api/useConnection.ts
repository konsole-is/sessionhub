import { useEffect, useState } from 'react';
import type { ConnectionState } from '../../shared/bridge.ts';
import { bridge } from './bridge.ts';

export interface Connection {
  state: ConnectionState;
  /** Counts the connections, so views can attach again after the daemon restarts. */
  epoch: number;
}

export function useConnection(): Connection {
  const [connection, setConnection] = useState<Connection>({ state: 'connecting', epoch: 0 });
  useEffect(
    () =>
      bridge().onConnection((state) =>
        setConnection((previous) => ({
          state,
          epoch:
            state === 'connected' && previous.state !== 'connected'
              ? previous.epoch + 1
              : previous.epoch,
        })),
      ),
    [],
  );
  return connection;
}
