import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ThemeProposal } from '@sessionhub/protocol';
import { builtInThemes, midnight, themeSettingsSchema } from '@sessionhub/protocol/themes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrawingStore } from './drawings.ts';
import { ThemeProposals } from './theme-proposals.ts';

let cwd: string;
beforeEach(() => {
  vi.useFakeTimers();
  cwd = mkdtempSync(join(tmpdir(), 'sessionhub-proposals-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(cwd, { recursive: true, force: true });
});

function setup(settings: unknown = {}, keep = vi.fn()) {
  const sent: Array<[name: string, params: unknown]> = [];
  const store = new DrawingStore(join(cwd, 'store'));
  const proposals = new ThemeProposals({
    settings: () => themeSettingsSchema.parse(settings),
    keep,
    drawings: store,
    send: (name, params) => sent.push([name, params]),
  });
  return {
    proposals,
    sent,
    keep,
    store,
    propose: (changes: Record<string, unknown>, start_from?: string, update?: string) =>
      proposals.propose({ title: 'Restyle', cwd }, { changes, start_from, update }),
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

  describe('with saved themes', () => {
    const saved = [
      { ...midnight, id: 'ocean', name: 'Ocean', base: { ...midnight.base, corners: 2 } },
      { ...midnight, id: 'paper', name: 'Paper' },
    ];

    it('updates one after the owner keeps the look, on top of its own values', async () => {
      const { proposals, propose, shown, keep } = setup({ use: 'neon', saved });
      const outcome = propose(purple, undefined, 'ocean');
      expect(shown()).toMatchObject({
        updates: 'Ocean',
        theme: { id: 'ocean', name: 'Ocean', base: { accent: '#b26bff', corners: 2 } },
      });
      proposals.answer({ proposalId: shown().id, answer: 'shown' });
      expect(keep).not.toHaveBeenCalled();
      proposals.answer({ proposalId: shown().id, answer: 'keep' });
      expect(keep.mock.lastCall![0]).toMatchObject({ id: 'ocean' });
      await expect(outcome).resolves.toContain('the saved theme "Ocean" has it');
    });

    it('can write another look into one, which keeps its name', () => {
      const kept = { ...midnight, name: 'Trial', base: { ...midnight.base, corners: 3 } };
      const { propose, shown } = setup({ use: 'neon', kept, saved });
      void propose({}, 'kept', 'ocean');
      expect(shown().theme).toMatchObject({ id: 'ocean', name: 'Ocean', base: { corners: 3 } });
    });

    it('changes none when the agent does not name one, also when it is in use', () => {
      const { propose, shown } = setup({ use: 'ocean', saved });
      void propose(purple);
      expect(shown()).toMatchObject({
        updates: null,
        theme: { id: 'kept', name: 'Ocean, changed', base: { corners: 2 } },
      });
    });

    it.each([
      ['neon', saved, 'update must be the id of a saved theme: ocean, paper'],
      ['ocean', [], 'There are no saved themes to update'],
    ])('refuses to update %s when it is not saved', async (id, themes, text) => {
      const { propose, sent } = setup({ saved: themes });
      await expect(propose(purple, undefined, id)).rejects.toThrow(text);
      expect(sent).toEqual([]);
    });

    it('lists them by id and name', () => {
      expect(JSON.parse(setup({ saved }).proposals.read()).saved_themes).toEqual([
        { id: 'ocean', name: 'Ocean' },
        { id: 'paper', name: 'Paper' },
      ]);
    });
  });

  it('lists the colors that text shows in another shade', async () => {
    const { proposals, propose, shown } = setup();
    const outcome = propose({ base: { accent: '#202060' } });
    proposals.answer({ proposalId: shown().id, answer: 'shown' });
    proposals.answer({ proposalId: shown().id, answer: 'keep' });
    await expect(outcome).resolves.toMatch(/Accent: #202060 shows as #[0-9a-f]{6} \(base, /);
  });

  it('reads the theme in use with every value that an agent can change', () => {
    const { in_use, built_in_themes, accepts } = JSON.parse(
      setup({ use: 'neon' }).proposals.read(),
    );
    expect(in_use).toMatchObject({ id: 'neon', base: { accent: expect.any(String) } });
    expect(built_in_themes.map(({ id }: { id: string }) => id)).toEqual(
      builtInThemes.map(({ id }) => id),
    );
    expect(Object.keys(accepts.base).sort()).toEqual(Object.keys(midnight.base).sort());
  });
});

describe('drawings of an agent', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path d="M0 0h9"/></svg>';
  const rain = { sections: ['sidebar'], place: 'fill', file: 'rain.svg', opacity: 0.5 };

  it('shows a drawing from a file at once, and stores a copy when the owner keeps it', async () => {
    writeFileSync(join(cwd, 'rain.svg'), svg);
    const { proposals, propose, shown, store } = setup();
    const outcome = propose({ scenes: [rain] });
    const { id, theme } = shown();
    const { drawing, ...scene } = theme.scenes![0]!;
    expect(scene).toEqual({ sections: ['sidebar'], place: 'fill', opacity: 0.5 });
    rmSync(join(cwd, 'rain.svg'));
    expect(proposals.drawing(drawing)).toBe(svg);
    expect(store.get(drawing)).toBeNull();
    proposals.answer({ proposalId: id, answer: 'shown' });
    proposals.answer({ proposalId: id, answer: 'keep' });
    await outcome;
    expect(store.get(drawing)).toBe(svg);
    expect(proposals.drawing(drawing)).toBe(svg);
  });

  it('forgets the drawing of a look that the owner does not keep', async () => {
    writeFileSync(join(cwd, 'rain.svg'), svg);
    const { proposals, propose, shown } = setup();
    const outcome = propose({ scenes: [rain] });
    const { id, theme } = shown();
    proposals.answer({ proposalId: id, answer: 'change-back' });
    await outcome;
    expect(proposals.drawing(theme.scenes![0]!.drawing)).toBeNull();
  });

  it('takes the name of a drawing that a kept look has', () => {
    const { propose, shown, store } = setup();
    const drawing = `drawing-${'a'.repeat(40)}`;
    store.add({ name: drawing, svg });
    const { file: _, ...scene } = rain;
    void propose({ scenes: [{ ...scene, drawing }] });
    expect(shown().theme.scenes![0]!.drawing).toBe(drawing);
  });

  it('names each file that it cannot take, and shows nothing', async () => {
    writeFileSync(join(cwd, 'bad.svg'), svg.replace('<path', '<script/><path'));
    const { propose, sent } = setup();
    const scenes = [rain, { ...rain, file: 'bad.svg' }, { ...rain, file: 7 }];
    const refusal = await propose({ scenes }).catch((error: Error) => error.message);
    expect(refusal).toContain(`scenes.0.file: there is no file ${join(cwd, 'rain.svg')}`);
    expect(refusal).toContain(`scenes.1.file: ${join(cwd, 'bad.svg')} holds a script`);
    expect(refusal).toContain('scenes.2.file: must be the path of an SVG file');
    expect(sent).toEqual([]);
  });

  it('changes the colors of a theme whose drawing is gone', () => {
    const gone = { sections: ['git'], place: 'fill', drawing: 'drawing-gone', opacity: 1 };
    const { propose, shown } = setup({ use: 'kept', kept: { ...midnight, scenes: [gone] } });
    void propose(purple);
    expect(shown().theme).toMatchObject({ base: { accent: '#b26bff' }, scenes: [gone] });
  });
});
