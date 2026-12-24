import type { ThemeAnswer, ThemeProposal } from '@sessionhub/protocol';
import { midnight } from '@sessionhub/protocol/themes';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThemeTrials } from './theme-trial.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const proposal: ThemeProposal = {
  id: 'p1',
  session: 'Restyle',
  theme: midnight,
  updates: null,
  seconds: 10,
};

function setup({ visible = true, opens = true } = {}) {
  const log: string[] = [];
  const pressed = Promise.withResolvers<boolean>();
  const refused = new Set<ThemeAnswer>();
  const unanswered = new Set<ThemeAnswer>();
  const trials = new ThemeTrials({
    canShow: () => visible,
    open: () => ({
      shown: Promise.resolve(opens),
      kept: pressed.promise,
      close: () => log.push('window closed'),
    }),
    look: (theme, kept) => log.push(theme ? 'new look' : kept ? 'kept' : 'old look'),
    send: async (_id, answer) => {
      log.push(`answer ${answer}`);
      if (refused.has(answer)) throw new Error('refused');
      if (unanswered.has(answer)) await new Promise(() => {});
    },
  });
  return {
    trials,
    log,
    press: pressed.resolve,
    refuse: (answer: ThemeAnswer) => refused.add(answer),
    hang: (answer: ThemeAnswer) => unanswered.add(answer),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

it('keeps the look after "Keep"', async () => {
  const { trials, log, press } = setup();
  const done = trials.propose(proposal);
  await settle();
  expect(log).toEqual(['new look', 'answer shown']);
  press(true);
  await done;
  expect(log.slice(2)).toEqual(['window closed', 'answer keep', 'kept']);
});

it('brings the old look back when the daemon does not store the look', async () => {
  const { trials, log, press, refuse } = setup();
  refuse('keep');
  press(true);
  await trials.propose(proposal);
  expect(log.at(-1)).toBe('old look');
});

it.each([
  ['keep', true],
  ['change-back', false],
] as const)(
  'brings the old look back and takes the next one when the daemon hangs on "%s"',
  async (answer, keep) => {
    const { trials, log, press, hang } = setup();
    hang(answer);
    press(keep);
    const done = trials.propose(proposal);
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(log).toContain('old look');
    void trials.propose({ ...proposal, id: 'p2' });
    expect(log.at(-1)).toBe('new look');
  },
);

it('brings the old look back after "Change back"', async () => {
  const { trials, log, press } = setup();
  press(false);
  await trials.propose(proposal);
  expect(log).toEqual([
    'new look',
    'answer shown',
    'window closed',
    'old look',
    'answer change-back',
  ]);
});

it('brings the old look back after 10 seconds, and not earlier', async () => {
  const { trials, log } = setup();
  const done = trials.propose(proposal);
  await vi.advanceTimersByTimeAsync(9_900);
  expect(log).not.toContain('old look');
  await vi.advanceTimersByTimeAsync(100);
  await done;
  expect(log.slice(-3)).toEqual(['window closed', 'old look', 'answer no-answer']);
});

it.each(['the daemon ends it', 'the daemon is gone'])(
  'brings the old look back when %s',
  async (why) => {
    const { trials, log } = setup();
    const done = trials.propose(proposal);
    await settle();
    trials.end('another');
    await settle();
    expect(log).not.toContain('old look');
    trials.end(why === 'the daemon ends it' ? 'p1' : undefined);
    await done;
    expect(log.slice(-2)).toEqual(['window closed', 'old look']);
  },
);

it('shows the next look when it comes right after the end of the one before', async () => {
  const { trials, log } = setup();
  void trials.propose(proposal);
  await settle();
  trials.end('p1');
  void trials.propose({ ...proposal, id: 'p2' });
  await settle();
  expect(log.slice(2)).toEqual(['window closed', 'old look', 'new look', 'answer shown']);
});

it('refuses a second look while one waits for the owner', async () => {
  const { trials, log } = setup();
  void trials.propose(proposal);
  await settle();
  await trials.propose({ ...proposal, id: 'p2' });
  expect(log).toEqual(['new look', 'answer shown', 'answer hidden']);
});

it('changes nothing when the main window is hidden', async () => {
  const { trials, log } = setup({ visible: false });
  await trials.propose(proposal);
  expect(log).toEqual(['answer hidden']);
});

it('brings the old look back when the window cannot open, and takes the next look', async () => {
  const { trials, log } = setup({ opens: false });
  await trials.propose(proposal);
  expect(log).toEqual(['new look', 'window closed', 'old look', 'answer hidden']);
  await trials.propose({ ...proposal, id: 'p2' });
  expect(log).toHaveLength(8);
});
