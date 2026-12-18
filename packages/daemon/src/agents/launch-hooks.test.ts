import { describe, expect, it } from 'vitest';
import { hookArgs } from './launch-hooks.ts';

const sessionhub = { command: '/opt/my apps/sessionhub', args: ['--dev'] };

describe('hookArgs', () => {
  it('gives Codex a start hook that runs sessionhub', () => {
    expect(hookArgs('/usr/bin/codex resume abc', sessionhub)).toEqual([
      '-c',
      `hooks.SessionStart=[{hooks=[{type="command",command="'/opt/my apps/sessionhub' --dev hook codex SessionStart",timeout=5}]}]`,
    ]);
  });

  it('gives nothing to an agent that has the hooks in its settings, or takes none', () => {
    expect(hookArgs('claude', sessionhub)).toEqual([]);
    expect(hookArgs('gemini', sessionhub)).toEqual([]);
  });
});
