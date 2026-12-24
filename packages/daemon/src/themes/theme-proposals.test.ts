import type { ThemeProposal } from '@sessionhub/protocol';
import { builtInThemes, midnight, themeSettingsSchema } from '@sessionhub/protocol/themes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProposals } from './theme-proposals.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(settings: unknown = {}, keep = vi.fn()) {
  const sent: Array<[name: string, params: unknown]> = [];
  const proposals = new ThemeProposals({
    settings: () => themeSettingsSchema.parse(settings),
    keep,
    send: (name, params) => sent.push([name, params]),
  });
  return {
    proposals,
    sent,
    keep,
    propose: (changes: Record<string, unknown>, start_from?: string) =>
      proposals.propose('Restyle', { changes, start_from }),
    shown: () => sent.findLast(([name]) => name === 'theme.proposed')![1] as ThemeProposal,
  };
}

const purple = { base: { accent: '#b26bff' } };

describe('ThemeProposals', () => {
  it('stores a look only after the owner keeps it', async () => {
    const { proposals, propose, shown, keep, sent } = setup();
    const outcome = propose({ name: 'Purple', ...purple });
    const { id, session, seconds, theme } = shown();
    expect({ session, seconds, name: theme.name }).toEqual({
      session: 'Restyle',
      seconds: 10,
      name: 'Purple',
    });
    expect(theme.base).toEqual({ ...midnight.base, accent: '#b26bff' });
    proposals.answer({ proposalId: id, answer: 'shown' });
    expect(keep).not.toHaveBeenCalled();
    proposals.answer({ proposalId: id, answer: 'keep' });
    expect(keep).toHaveBeenCalledExactlyOnceWith(theme);
    await expect(outcome).resolves.toContain('The owner kept the look');
    expect(sent.at(-1)).toEqual(['theme.ended', { proposalId: id }]);
  });

  it.each([
    ['change-back', 'The owner changed it back'],
    ['no-answer', 'did not press "Keep" in time'],
  ] as const)('stores nothing after the answer %s', async (answer, text) => {
    const { proposals, propose, shown, keep } = setup();
    const outcome = propose(purple);
    proposals.answer({ proposalId: shown().id, answer: 'shown' });
    proposals.answer({ proposalId: shown().id, answer });
    await expect(outcome).resolves.toContain(text);
    expect(keep).not.toHaveBeenCalled();
  });

  it('ends without an answer when the app is gone after it showed the look', async () => {
    const { proposals, propose, shown, keep } = setup();
    const outcome = propose(purple);
    const { id } = shown();
    proposals.answer({ proposalId: id, answer: 'shown' });
    await vi.advanceTimersByTimeAsync(13_000);
    await expect(outcome).resolves.toContain('did not press "Keep"');
    expect(() => proposals.answer({ proposalId: id, answer: 'keep' })).toThrow(
      'does not wait any more',
    );
    expect(keep).not.toHaveBeenCalled();
  });

  it('fails when no app shows the look, and when the app says that nobody can see it', async () => {
    const { proposals, propose, shown } = setup();
    const unseen = expect(propose(purple)).rejects.toThrow('Nobody can see a new look now');
    await vi.advanceTimersByTimeAsync(5000);
    await unseen;
    const hidden = expect(propose(purple)).rejects.toThrow('Nobody can see a new look now');
    proposals.answer({ proposalId: shown().id, answer: 'hidden' });
    await hidden;
  });

  it('does not keep a look that the owner did not see', () => {
    const { proposals, propose, shown, keep } = setup();
    void propose(purple);
    expect(() => proposals.answer({ proposalId: shown().id, answer: 'keep' })).toThrow(
      'did not see',
    );
    expect(keep).not.toHaveBeenCalled();
  });

  it('refuses a second look while one waits, and takes the next one after it', async () => {
    const { proposals, propose, shown } = setup();
    const first = propose(purple);
    const { id } = shown();
    await expect(propose(purple)).rejects.toThrow('Another look waits');
    proposals.answer({ proposalId: id, answer: 'change-back' });
    await first;
    void propose(purple);
    expect(shown().id).not.toBe(id);
  });

  it('tells the agent and the app when the look cannot be saved', async () => {
    const { proposals, propose, shown } = setup(
      {},
      vi.fn(() => {
        throw new Error('the disk is full');
      }),
    );
    const outcome = expect(propose(purple)).rejects.toThrow('the disk is full');
    proposals.answer({ proposalId: shown().id, answer: 'shown' });
    expect(() => proposals.answer({ proposalId: shown().id, answer: 'keep' })).toThrow(
      'the disk is full',
    );
    await outcome;
  });

  it('ends the look that waits when the daemon stops', async () => {
    const { proposals, propose } = setup();
    const outcome = expect(propose(purple)).rejects.toThrow('the daemon stopped');
    proposals.stop();
    await outcome;
  });

  it.each([
    [{ base: { accent: 'red' } }, undefined, 'base.accent must be a color'],
    [{ layout: 'wide' }, undefined, 'layout is not a value of a theme'],
    [{ base: { background: '#ffffff', panel: '#000000' } }, undefined, 'base: #000000 and #ffffff'],
    [
      { scenes: [{ sections: ['git'], place: 'fill', drawing: 'cats' }] },
      undefined,
      'no drawing called cats',
    ],
    [{}, 'aurora', 'start_from must be one of midnight, daylight'],
  ])('refuses %j and shows nothing', async (changes, from, text) => {
    const { propose, sent } = setup();
    await expect(propose(changes, from)).rejects.toThrow(text);
    expect(sent).toEqual([]);
  });

  it('goes on from the theme in use, or from the named theme', async () => {
    const kept = { ...midnight, name: 'Deep water', base: { ...midnight.base, corners: 2 } };
    const { proposals, propose, shown } = setup({ use: 'kept', kept });
    void propose(purple);
    expect(shown().theme).toMatchObject({ id: 'kept', name: 'Deep water', base: { corners: 2 } });
    proposals.answer({ proposalId: shown().id, answer: 'change-back' });
    void propose(purple, 'christmas');
    const christmas = builtInThemes.find(({ id }) => id === 'christmas')!;
    expect(shown().theme.scenes).toEqual(christmas.scenes);
    expect(shown().theme).not.toHaveProperty('seasonal');
    expect(shown().theme.name).toBe('Christmas, changed');
  });

  it('lists the colors that text shows in another shade', async () => {
    const { proposals, propose, shown } = setup();
    const outcome = propose({ base: { accent: '#202060' } });
    proposals.answer({ proposalId: shown().id, answer: 'shown' });
    proposals.answer({ proposalId: shown().id, answer: 'keep' });
    await expect(outcome).resolves.toMatch(/Accent: #202060 shows as #[0-9a-f]{6} \(base, /);
  });

  it('reads the theme in use with every value that an agent can change', () => {
    const { in_use, start_from, accepts } = JSON.parse(setup({ use: 'neon' }).proposals.read());
    expect(in_use).toMatchObject({ id: 'neon', base: { accent: expect.any(String) } });
    expect(start_from.map(({ id }: { id: string }) => id)).toEqual(
      builtInThemes.map(({ id }) => id),
    );
    expect(Object.keys(accepts.base).sort()).toEqual(Object.keys(midnight.base).sort());
  });
});
