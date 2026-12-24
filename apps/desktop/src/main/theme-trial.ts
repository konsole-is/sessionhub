import type { ThemeAnswer, ThemeProposal } from '@sessionhub/protocol';
import type { Theme } from '@sessionhub/protocol/themes';

/** How long the daemon has to take an answer of the owner. */
const ANSWER_MS = 3000;

/** The window that asks the owner to keep a look. */
export interface TrialWindow {
  /** Resolves true once the owner can see the window, and false when it cannot open. */
  shown: Promise<boolean>;
  /** Resolves true for "Keep", and false for "Change back" and for a window that closes. */
  kept: Promise<boolean>;
  close(): void;
}

interface Trial {
  id: string;
  /** Whether the daemon ended it, so that the next look can come. */
  ended: boolean;
  /** Resolves when the old look is back and the next trial can start. */
  done: Promise<void>;
  cancel(): void;
}

export interface ThemeTrialsOptions {
  /** Whether the owner can see the main window. */
  canShow(): boolean;
  open(proposal: ThemeProposal): TrialWindow;
  /** Gives every page the look to try, or null when the trial ends. `kept` tells that it stays. */
  look(theme: Theme | null, kept: boolean): void;
  /** Rejects when the daemon did not take the answer. */
  send(proposalId: string, answer: ThemeAnswer): Promise<unknown>;
}

/**
 * Shows the look that an agent proposes while a window asks the owner to keep it. The old look
 * comes back in every case but one: the owner pressed "Keep" and the daemon stored the look.
 */
export class ThemeTrials {
  private readonly options: ThemeTrialsOptions;
  private current: Trial | null = null;

  constructor(options: ThemeTrialsOptions) {
    this.options = options;
  }

  async propose(proposal: ThemeProposal): Promise<void> {
    const { canShow, open, look } = this.options;
    const { id, theme, seconds } = proposal;
    while (this.current?.ended) await this.current.done;
    if (this.current || !canShow()) return void (await this.answer(id, 'hidden'));

    const cancelled = Promise.withResolvers<null>();
    const done = Promise.withResolvers<void>();
    this.current = {
      id,
      ended: false,
      done: done.promise,
      cancel: () => cancelled.resolve(null),
    };
    let window: TrialWindow | undefined;
    let timer: NodeJS.Timeout | undefined;
    let answer: ThemeAnswer | null = 'hidden';
    try {
      window = open(proposal);
      look(theme, false);
      const shown = await Promise.race([window.shown, cancelled.promise]);
      if (shown) {
        const late = new Promise<ThemeAnswer>((resolve) => {
          timer = setTimeout(() => resolve('no-answer'), seconds * 1000);
        });
        const told = this.options.send(id, 'shown').then(
          () => new Promise<never>(() => {}),
          () => null,
        );
        const pressed = window.kept.then((kept) => (kept ? 'keep' : 'change-back'));
        answer = await Promise.race([pressed, late, told, cancelled.promise]);
      } else if (shown === null) answer = null;
    } finally {
      clearTimeout(timer);
      window?.close();
      if (answer === 'keep') {
        // A look that the daemon stores after this time still shows, as a change of the configuration.
        look(null, await this.answer(id, 'keep'));
      } else {
        look(null, false);
        if (answer) await this.answer(id, answer);
      }
      this.current = null;
      done.resolve();
    }
  }

  /** Whether the daemon took the answer in time. */
  private async answer(id: string, answer: ThemeAnswer): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ANSWER_MS);
    });
    const taken = this.options.send(id, answer).then(
      () => true,
      () => false,
    );
    return Promise.race([taken, late]).finally(() => clearTimeout(timer));
  }

  /** Ends the trial that waits: the one of `proposalId`, or any when the daemon is gone. */
  end(proposalId?: string): void {
    const { current } = this;
    if (!current || (proposalId !== undefined && current.id !== proposalId)) return;
    current.ended = true;
    current.cancel();
  }
}
