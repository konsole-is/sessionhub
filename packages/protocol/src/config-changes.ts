import { isDeepStrictEqual } from 'node:util';
import type { Config } from './config.ts';
import { RpcError } from './rpc.ts';

/**
 * Puts the settings that differ between `base` and `next` on `current`, so that a caller who read
 * `base` does not undo a later change of another setting. The three must have passed the schema.
 * Throws a `stale` RpcError when `current` has a third value for one of these settings.
 */
export function applyConfigChanges(base: Config, next: Config, current: Config): Config {
  const changed = (Object.keys(next) as Array<keyof Config>).filter(
    (key) => !isDeepStrictEqual(next[key], base[key]),
  );
  for (const key of changed)
    if (!isDeepStrictEqual(current[key], base[key]) && !isDeepStrictEqual(current[key], next[key]))
      throw new RpcError(
        'The settings changed in the meantime. Look at them and try again.',
        'stale',
      );
  return { ...current, ...Object.fromEntries(changed.map((key) => [key, next[key]])) };
}
