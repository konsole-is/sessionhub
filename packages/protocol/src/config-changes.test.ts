import { describe, expect, it } from 'vitest';
import { defaultConfig, type Config } from './config.ts';
import { applyConfigChanges } from './config-changes.ts';

const config = (changes: Partial<Config> = {}): Config => ({ ...defaultConfig(), ...changes });

describe('applyConfigChanges', () => {
  it('keeps what changed since the caller read the configuration', () => {
    const next = config({ scanDepth: 5 });
    const current = config({ roots: ['~/new'] });
    expect(applyConfigChanges(config(), next, current)).toEqual(
      config({ scanDepth: 5, roots: ['~/new'] }),
    );
  });

  it('takes the change of the caller when nothing else changed', () => {
    const next = config({ scanDepth: 5, roots: [] });
    expect(applyConfigChanges(config(), next, config())).toEqual(next);
  });

  it('refuses two different changes of one setting, and accepts the same one', () => {
    const next = config({ scanDepth: 5 });
    expect(() => applyConfigChanges(config(), next, config({ scanDepth: 6 }))).toThrow(
      'The settings changed in the meantime',
    );
    expect(applyConfigChanges(config(), next, config({ scanDepth: 5 }))).toEqual(next);
  });
});
