import type { ThemeAnswer, ThemeProposal } from '@sessionhub/protocol';
import { midnight } from '@sessionhub/protocol/themes';
import { expect, it } from 'vitest';
import {
  agentScript,
  gitRepo,
  saveLogOnFailure,
  startScriptSession,
  startTestDaemon,
} from './harness.ts';

it('stores a look that an agent proposes only when the owner keeps it', async ({ task }) => {
  const daemon = await startTestDaemon();
  try {
    const { client } = daemon;
    const session = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'widgets'),
      title: 'Restyle',
    });
    let press: ThemeAnswer = 'change-back';
    let beforePress = async () => {};
    const proposals: ThemeProposal[] = [];
    client.on('theme.proposed', (proposal) => {
      proposals.push(proposal);
      const answer = (value: ThemeAnswer) =>
        client.request('theme.answer', { proposalId: proposal.id, answer: value });
      void answer('shown')
        .then(() => beforePress())
        .then(() => answer(press))
        .catch(() => {});
    });
    const used = async () => (await client.request('config.get', {})).theme.use;
    const agent = await agentScript(daemon, session.id);
    try {
      const changes = { name: 'Deep water', base: { accent: '#4cc9f0' } };
      expect(JSON.parse(await agent.call('read_theme', {})).in_use.id).toBe('midnight');
      expect(await agent.call('propose_theme', { changes })).toContain('changed it back');
      expect(proposals[0]).toMatchObject({ session: 'Restyle', theme: { name: 'Deep water' } });
      expect(await used()).toBe('midnight');

      await expect(
        agent.call('propose_theme', { changes: { base: { accent: 'blue' } } }),
      ).rejects.toThrow('base.accent must be a color');
      expect(proposals).toHaveLength(1);

      press = 'keep';
      expect(await agent.call('propose_theme', { changes })).toContain('kept the look');
      expect(await used()).toBe('kept');
      expect(JSON.parse(await agent.call('read_theme', {})).in_use).toMatchObject(changes);

      const config = await client.request('config.get', {});
      const saved = [{ ...midnight, id: 'ocean', name: 'Ocean' }];
      await client.request('config.set', {
        config: { ...config, theme: { ...config.theme, saved } },
      });
      const update = { changes: { base: { corners: 0 } }, update: 'ocean' };
      expect(await agent.call('propose_theme', update)).toContain('saved theme "Ocean" has it');
      const { use, kept, ...theme } = (await client.request('config.get', {})).theme;
      expect({ use, kept }).toMatchObject({ use: 'ocean', kept: { name: 'Deep water' } });
      expect(theme.saved).toMatchObject([{ id: 'ocean', name: 'Ocean', base: { corners: 0 } }]);

      // A window that still has the old configuration cannot undo the look, and can save the rest.
      const older = { ...config.theme, kept: null };
      await expect(
        client.request('config.set', { config: { ...config, theme: older }, base: config }),
      ).rejects.toMatchObject({ code: 'stale' });
      const next = { ...config, scanDepth: 5 };
      const result = await client.request('config.set', { config: next, base: config });
      expect(result).toMatchObject({ scanDepth: 5, theme: { use, kept } });

      press = 'change-back';
      await agent.call('propose_theme', { ...update, changes: { base: { corners: 3 } } });
      expect((await client.request('config.get', {})).theme.saved).toEqual(theme.saved);

      press = 'keep';
      beforePress = async () => {
        const now = await client.request('config.get', {});
        await client.request('config.set', {
          config: { ...now, theme: { ...now.theme, use: 'midnight', saved: [] } },
        });
      };
      await expect(agent.call('propose_theme', update)).rejects.toThrow(
        'The owner deleted the saved theme.',
      );
      expect((await client.request('config.get', {})).theme).toMatchObject({
        use: 'midnight',
        saved: [],
      });
    } finally {
      await agent.close();
    }
  } finally {
    saveLogOnFailure(daemon, task);
    await daemon.stop();
  }
});
