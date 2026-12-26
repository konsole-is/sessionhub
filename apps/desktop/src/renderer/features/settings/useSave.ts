import { useQueryClient } from '@tanstack/react-query';
import type { Config } from '@sessionhub/protocol';
import { useCallback, useRef, useState } from 'react';
import type { SaveConfigResult } from '../../../shared/bridge.ts';
import { bridge } from '../../api/bridge.ts';
import { configFromOlderDaemon } from '../../api/older-daemon.ts';
import { keys } from '../../api/queries.ts';
import type { SaveOutcome } from './fields.tsx';

/**
 * Saves a change to the configuration through the main process, which asks the owner before a
 * changed command is saved. A change applies to the configuration that the last save left, and
 * the saves run one at a time, so a quick second change does not undo the first. A change that
 * gives null saves nothing, and one that throws is refused with that error. `field` names the
 * control that the error of a refused save belongs to.
 */
export function useSave() {
  const client = useQueryClient();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const save = useCallback(
    (field: string, change: (config: Config) => Config | null): Promise<SaveOutcome> => {
      const run = async (): Promise<SaveOutcome> => {
        const current = client.getQueryData<Config>(keys.config);
        if (!current) return 'refused';
        let result: SaveConfigResult;
        try {
          const next = change(current);
          if (!next) return 'cancelled';
          result = await bridge().saveConfig(next, current);
        } catch (error) {
          result = { saved: false, config: null, error: (error as Error).message };
        }
        if (result.config) client.setQueryData(keys.config, configFromOlderDaemon(result.config));
        setErrors((all) => {
          const next = { ...all };
          delete next[field];
          if (result.error) next[field] = result.error;
          return next;
        });
        return result.saved ? 'saved' : result.error ? 'refused' : 'cancelled';
      };
      const outcome = queue.current.then(run);
      queue.current = outcome.catch(() => {});
      return outcome;
    },
    [client],
  );
  return { save, errors };
}
