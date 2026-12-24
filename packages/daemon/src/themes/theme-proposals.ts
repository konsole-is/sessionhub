import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  RpcError,
  type Notifications,
  type ParamsOf,
  type ThemeProposal,
} from '@sessionhub/protocol';
import {
  builtInThemes,
  KEPT_THEME,
  MAX_SCENES,
  readTheme,
  resolveTheme,
  savedThemes,
  keptTheme,
  themeGuide,
  themeInUse,
  type Shift,
  type Theme,
  type ThemeSettings,
} from '@sessionhub/protocol/themes';
import { readDrawing, type Drawing, type DrawingStore } from './drawings.ts';

/** How long the owner has to keep a look, from the moment that they see it. */
export const TRIAL_SECONDS = 10;

export interface ThemeProposalsOptions {
  settings(): ThemeSettings;
  /**
   * Stores the look and makes it the theme in use. Its id is the one of a saved theme that it
   * updates, or `KEPT_THEME`. Throws when that fails.
   */
  keep(theme: Theme): void;
  /** The drawings of the looks that the owner kept. */
  drawings: Pick<DrawingStore, 'get' | 'add'>;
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
  /** The drawings that the agent brought for this look. */
  drawings: Drawing[];
  shown: boolean;
  timer: NodeJS.Timeout;
  end(outcome: Outcome): void;
}

const kept = 'It is the theme in use now, so your next changes start from it.';

const outcomes = {
  'change-back': 'The owner changed it back, so the old look is on screen again.',
  'no-answer':
    'The owner did not press "Keep" in time, so the old look is on screen again. Ask them before you propose it again.',
};

const HIDDEN =
  'Nobody can see a new look now, so nothing changed. The main window of sessionhub is closed or minimized, or the app is older than the daemon. Ask the owner to open or update it.';

const refusal = (problems: string[]) =>
  new RpcError(
    `Nothing changed. Correct these values:\n${problems.map((line) => `- ${line}`).join('\n')}`,
    'invalid',
  );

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
    const names = (themes: readonly Theme[]) =>
      themes.map((theme) => ({ id: theme.id, name: theme.name }));
    return JSON.stringify(
      {
        in_use: { id, name, ...values },
        saved_themes: names(this.saved()),
        built_in_themes: names(builtInThemes),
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
    session: { title: string; cwd: string },
    {
      changes,
      start_from,
      update,
    }: { changes: Record<string, unknown>; start_from?: string; update?: string },
  ): Promise<string> {
    const updated = this.toUpdate(update);
    const { scenes, drawings } = this.readFiles(changes.scenes, session.cwd);
    const theme = this.build({ ...changes, scenes }, start_from, updated, drawings);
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
    const outcome = await this.show(session.title, theme, drawings, updated?.name ?? null);
    if (outcome === 'hidden') throw new RpcError(HIDDEN, 'invalid');
    if (typeof outcome === 'object')
      throw new RpcError(`The old look is on screen again: ${outcome.failed}`, 'internal');
    const text =
      outcome !== 'keep'
        ? outcomes[outcome]
        : updated
          ? `The owner kept the look, and the saved theme "${theme.name}" has it. ${kept}`
          : `The owner kept the look. ${kept}`;
    return text + shiftText(shifts);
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
        for (const drawing of waiting.drawings) this.options.drawings.add(drawing);
        this.options.keep(waiting.theme);
      } catch (error) {
        waiting.end({ failed: (error as Error).message });
        throw error;
      }
    }
    waiting.end(answer);
  }

  /** The SVG text of a drawing of the look that waits or of a stored theme, or null when it is gone. */
  drawing(name: string): string | null {
    const waiting = this.waiting?.drawings.find((drawing) => drawing.name === name);
    return waiting?.svg ?? this.options.drawings.get(name);
  }

  /** Ends the look that waits, for a daemon that stops. */
  stop(): void {
    this.waiting?.end({ failed: 'the daemon stopped' });
  }

  private inUse(): Theme {
    return themeInUse({ ...this.options.settings(), animations: true });
  }

  private saved(): Theme[] {
    return savedThemes(this.options.settings()).map(({ shown }) => shown);
  }

  private toUpdate(id: string | undefined): Theme | null {
    if (id === undefined) return null;
    const saved = this.saved();
    const found = saved.find((theme) => theme.id === id);
    if (found) return found;
    throw new RpcError(
      saved.length
        ? `update must be the id of a saved theme: ${saved.map((theme) => theme.id).join(', ')}`
        : 'There are no saved themes to update. Leave out update: the owner can save the look in Settings after they keep it.',
      'invalid',
    );
  }

  /** Reads each SVG file that the scenes of an agent name, and puts the name of the drawing there. */
  private readFiles(scenes: unknown, cwd: string): { scenes: unknown; drawings: Drawing[] } {
    if (!Array.isArray(scenes) || scenes.length > MAX_SCENES) return { scenes, drawings: [] };
    const drawings: Drawing[] = [];
    const problems: string[] = [];
    const read = scenes.map((scene: unknown, index) => {
      if (typeof scene !== 'object' || scene === null || !('file' in scene)) return scene;
      const { file, ...rest } = scene;
      try {
        if (typeof file !== 'string') throw new Error('must be the path of an SVG file');
        if ('drawing' in rest) throw new Error('cannot be together with a drawing');
        const drawing = readDrawing(resolve(cwd, file));
        drawings.push(drawing);
        return { ...rest, drawing: drawing.name };
      } catch (error) {
        problems.push(`scenes.${index}.file: ${(error as Error).message}`);
        return scene;
      }
    });
    if (problems.length) throw refusal(problems);
    return { scenes: read, drawings };
  }

  private build(
    changes: Record<string, unknown>,
    from: string | undefined,
    updated: Theme | null,
    drawings: Drawing[],
  ): Theme {
    const used = this.inUse();
    const unsaved = keptTheme(this.options.settings());
    const themes = [used, ...(unsaved ? [unsaved.shown] : []), ...this.saved(), ...builtInThemes];
    const start =
      from === undefined ? (updated ?? used) : themes.find((theme) => theme.id === from);
    if (!start)
      throw new RpcError(
        `start_from must be one of ${[...new Set(themes.map(({ id }) => id))].join(', ')}`,
        'invalid',
      );
    const { seasonal: _, ...plain } = start;
    const named =
      updated ??
      (start.id === KEPT_THEME
        ? start
        : {
            name: `${start.name}, changed`.slice(0, 40),
            description: 'A look that an agent made.',
          });
    const { theme, problems } = readTheme(changes, {
      ...plain,
      name: named.name,
      description: named.description,
    });
    const known = new Set([
      ...builtInThemes.flatMap(({ scenes = [] }) => scenes.map(({ drawing }) => drawing)),
      ...drawings.map(({ name }) => name),
    ]);
    // A drawing that the theme already lost does not stop a change of something else.
    if (changes.scenes !== undefined)
      for (const { drawing } of theme.scenes ?? [])
        if (!known.has(drawing) && this.options.drawings.get(drawing) === null)
          problems.push(`scenes: there is no drawing called ${drawing}`);
    if (problems.length) throw refusal(problems);
    return { ...theme, id: updated?.id ?? KEPT_THEME };
  }

  private show(
    session: string,
    theme: Theme,
    drawings: Drawing[],
    updates: string | null,
  ): Promise<Outcome> {
    const { send, seconds = TRIAL_SECONDS, showMs = 5000 } = this.options;
    const proposal: ThemeProposal = { id: randomUUID(), session, theme, updates, seconds };
    return new Promise((resolve) => {
      const waiting: Waiting = {
        id: proposal.id,
        theme,
        drawings,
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
