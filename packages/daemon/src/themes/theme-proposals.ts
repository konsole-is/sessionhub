import { randomUUID } from 'node:crypto';
import {
  RpcError,
  type Notifications,
  type ParamsOf,
  type ThemeProposal,
} from '@sessionhub/protocol';
import {
  builtInThemes,
  KEPT_THEME,
  readTheme,
  resolveTheme,
  themeGuide,
  themeInUse,
  type Shift,
  type Theme,
  type ThemeSettings,
} from '@sessionhub/protocol/themes';

/** How long the owner has to keep a look, from the moment that they see it. */
export const TRIAL_SECONDS = 10;

export interface ThemeProposalsOptions {
  settings(): ThemeSettings;
  /** Stores the look and makes it the theme in use. Throws when that fails. */
  keep(theme: Theme): void;
  send<N extends 'theme.proposed' | 'theme.ended'>(name: N, params: Notifications[N]): void;
  seconds?: number;
  /** How long the app has to show a look. Default 5 s. */
  showMs?: number;
  /** How long past the countdown the app has to give its answer. Default 3 s. */
  graceMs?: number;
}

type Outcome = 'keep' | 'change-back' | 'no-answer' | 'hidden' | { failed: string };

interface Waiting {
  id: string;
  theme: Theme;
  shown: boolean;
  timer: NodeJS.Timeout;
  end(outcome: Outcome): void;
}

const outcomes = {
  keep: 'The owner kept the look. It is the theme in use now, so your next changes start from it.',
  'change-back': 'The owner changed it back, so the old look is on screen again.',
  'no-answer':
    'The owner did not press "Keep" in time, so the old look is on screen again. Ask them before you propose it again.',
};

const HIDDEN =
  'Nobody can see a new look now, so nothing changed. The main window of sessionhub is closed or minimized, or the app is older than the daemon. Ask the owner to open or update it.';

/** One line for each color, with the places that it changes in. */
function shiftText(shifts: Shift[]): string {
  const places = new Map<string, string[]>();
  for (const { name, from, to, place } of shifts) {
    const line = `${name}: ${from} shows as ${to}`;
    places.set(line, [...(places.get(line) ?? []), place]);
  }
  if (!places.size) return '';
  const lines = [...places].map(([line, where]) => `- ${line} (${where.join(', ')})`);
  return `\nText in these colors has another shade, so that it stays readable:\n${lines.join('\n')}`;
}

/** The looks that agents propose. One waits at a time, and only an answer of the app keeps it. */
export class ThemeProposals {
  private readonly options: ThemeProposalsOptions;
  private waiting: Waiting | null = null;

  constructor(options: ThemeProposalsOptions) {
    this.options = options;
  }

  /** The theme in use, the themes that a proposal can start from, and every value, as JSON. */
  read(): string {
    const { id, name, seasonal: _, description: __, ...values } = this.inUse();
    return JSON.stringify(
      {
        in_use: { id, name, ...values },
        start_from: builtInThemes.map((theme) => ({ id: theme.id, name: theme.name })),
        accepts: themeGuide,
      },
      null,
      2,
    );
  }

  /**
   * Shows a look in the app and resolves with what the owner did. Rejects, with nothing changed on
   * screen, for a look that sessionhub refuses, when nobody can see it, and while another one waits.
   */
  async propose(
    sessionTitle: string,
    { changes, start_from }: { changes: Record<string, unknown>; start_from?: string },
  ): Promise<string> {
    const theme = this.build(changes, start_from);
    const { shifts, clashes } = resolveTheme(theme);
    if (clashes.length)
      throw new RpcError(
        [
          'No text color is readable on these backgrounds, so nothing changed. Bring the two colors of each place closer together:',
          ...clashes.map(({ place, colors }) => `- ${place}: ${colors.join(' and ')}`),
        ].join('\n'),
        'invalid',
      );
    if (this.waiting)
      throw new RpcError('Another look waits for the owner. Try again when it ends.', 'conflict');
    const outcome = await this.show(sessionTitle, theme);
    if (outcome === 'hidden') throw new RpcError(HIDDEN, 'invalid');
    if (typeof outcome === 'object')
      throw new RpcError(`The old look is on screen again: ${outcome.failed}`, 'internal');
    return outcomes[outcome] + shiftText(shifts);
  }

  /** Takes what the app says about the look that waits. Rejects for one that ended. */
  answer({ proposalId, answer }: ParamsOf<'theme.answer'>): void {
    const { waiting } = this;
    if (waiting?.id !== proposalId) throw new RpcError('This look does not wait any more.', 'gone');
    if (answer === 'shown') {
      if (waiting.shown) return;
      waiting.shown = true;
      clearTimeout(waiting.timer);
      const { seconds = TRIAL_SECONDS, graceMs = 3000 } = this.options;
      waiting.timer = setTimeout(() => waiting.end('no-answer'), seconds * 1000 + graceMs);
      return;
    }
    if (answer === 'keep') {
      if (!waiting.shown) throw new RpcError('The owner did not see this look.', 'invalid');
      try {
        this.options.keep(waiting.theme);
      } catch (error) {
        waiting.end({ failed: (error as Error).message });
        throw error;
      }
    }
    waiting.end(answer);
  }

  /** Ends the look that waits, for a daemon that stops. */
  stop(): void {
    this.waiting?.end({ failed: 'the daemon stopped' });
  }

  private inUse(): Theme {
    return themeInUse({ ...this.options.settings(), animations: true });
  }

  private build(changes: Record<string, unknown>, from: string | undefined): Theme {
    const used = this.inUse();
    const start =
      from === undefined || from === used.id ? used : builtInThemes.find(({ id }) => id === from);
    if (!start)
      throw new RpcError(
        `start_from must be one of ${builtInThemes.map(({ id }) => id).join(', ')}`,
        'invalid',
      );
    const { seasonal: _, ...plain } = start;
    const own = start.id === KEPT_THEME;
    const { theme, problems } = readTheme(changes, {
      ...plain,
      name: own ? start.name : `${start.name}, changed`.slice(0, 40),
      description: 'A look that an agent made.',
    });
    const drawings = new Set(
      builtInThemes.flatMap(({ scenes = [] }) => scenes.map(({ drawing }) => drawing)),
    );
    for (const { drawing } of theme.scenes ?? [])
      if (!drawings.has(drawing)) problems.push(`scenes: there is no drawing called ${drawing}`);
    if (problems.length)
      throw new RpcError(
        `Nothing changed. Correct these values:\n${problems.map((line) => `- ${line}`).join('\n')}`,
        'invalid',
      );
    return { ...theme, id: KEPT_THEME };
  }

  private show(session: string, theme: Theme): Promise<Outcome> {
    const { send, seconds = TRIAL_SECONDS, showMs = 5000 } = this.options;
    const proposal: ThemeProposal = { id: randomUUID(), session, theme, seconds };
    return new Promise((resolve) => {
      const waiting: Waiting = {
        id: proposal.id,
        theme,
        shown: false,
        timer: setTimeout(() => waiting.end('hidden'), showMs),
        end: (outcome) => {
          if (this.waiting !== waiting) return;
          this.waiting = null;
          clearTimeout(waiting.timer);
          send('theme.ended', { proposalId: waiting.id });
          resolve(outcome);
        },
      };
      this.waiting = waiting;
      send('theme.proposed', proposal);
    });
  }
}
