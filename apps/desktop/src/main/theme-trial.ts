import type { ThemeAnswer, ThemeProposal } from '@sessionhub/protocol';
import type { Theme } from '@sessionhub/protocol/themes';

/** The window that asks the owner to keep a look. */
export interface TrialWindow {
  /** Resolves true once the owner can see the window, and false when it cannot open. */
  shown: Promise<boolean>;
  /** Resolves true for "Keep", and false for "Change back" and for a window that closes. */
  kept: Promise<boolean>;
  close(): void;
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
  private current: { id: string; cancel(): void } | null = null;

  constructor(options: ThemeTrialsOptions) {
    this.options = options;
  }

  async propose(proposal: ThemeProposal): Promise<void> {
    const { canShow, open, look } = this.options;
    const { id, theme, seconds } = proposal;
    const send = (answer: ThemeAnswer) => this.options.send(id, answer);
    if (this.current || !canShow()) return void (await send('hidden').catch(() => {}));

    const cancelled = Promise.withResolvers<null>();
    this.current = { id, cancel: () => cancelled.resolve(null) };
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
        const told = send('shown').then(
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
        const kept = await send('keep').then(
          () => true,
          () => false,
        );
        look(null, kept);
      } else {
        look(null, false);
        if (answer) await send(answer).catch(() => {});
      }
      this.current = null;
    }
  }

  /** Ends the trial that waits: the one of `proposalId`, or any when the daemon is gone. */
  end(proposalId?: string): void {
    if (proposalId === undefined || this.current?.id === proposalId) this.current?.cancel();
  }
}
