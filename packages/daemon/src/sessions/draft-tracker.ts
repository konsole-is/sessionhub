/**
 * One key, escape sequence or character of terminal input. Mouse reports, focus events and
 * answers of the terminal to queries are escape sequences too.
 */
const INPUT =
  // eslint-disable-next-line no-control-regex
  /\x1b\[M[\s\S]{3}|\x1b\[[0-?]*[ -/]*[@-~]|\x1bO[\s\S]|\x1b[\]P_^][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[\s\S]?|[\s\S]/gu;

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
/** Enter in the keyboard protocol of kitty. */
const KITTY_ENTER = '\x1b[13u';
const SOFT_NEWLINES = new Set(['\x1b\r', '\x1b[13;2u', '\n']);
/** Ctrl+C and Ctrl+U clear the input box, and Ctrl+S puts its text aside. */
const CLEARS = new Set(['\x03', '\x13', '\x15']);
const ERASES = new Set(['\x7f', '\b']);

interface Draft {
  length: number;
  pasting: boolean;
  last: string;
  cleared: (() => void)[];
}

/**
 * Follows what the owner types into agent terminals, to tell if an input box holds text that
 * is not submitted. It sees keys and not the screen, so it misses text that the agent puts
 * there itself, such as an earlier prompt that the Up key brings back.
 */
export class DraftTracker {
  private readonly drafts = new Map<string, Draft>();

  /** True when the input box of the terminal holds a draft. */
  has(terminalId: string): boolean {
    return (this.drafts.get(terminalId)?.length ?? 0) > 0;
  }

  /** Follows input that goes to the terminal. */
  typed(terminalId: string, data: string): void {
    const draft = this.drafts.get(terminalId) ?? {
      length: 0,
      pasting: false,
      last: '',
      cleared: [],
    };
    this.drafts.set(terminalId, draft);
    for (const [key] of data.matchAll(INPUT)) {
      if (key === PASTE_START) draft.pasting = true;
      else if (key === PASTE_END) draft.pasting = false;
      else if (draft.pasting || SOFT_NEWLINES.has(key)) draft.length++;
      else if (key === '\r' || key === KITTY_ENTER)
        // Agents take an Enter after a backslash as a new line.
        draft.length = draft.last === '\\' ? draft.length + 1 : 0;
      else if (CLEARS.has(key)) draft.length = 0;
      else if (ERASES.has(key)) draft.length = Math.max(0, draft.length - 1);
      else if (key >= ' ') draft.length++;
      draft.last = key;
    }
    if (draft.length === 0) this.release(draft);
  }

  /** Resolves once the input box of the terminal holds no draft, or the terminal is gone. */
  cleared(terminalId: string): Promise<void> {
    const draft = this.drafts.get(terminalId);
    if (!draft || draft.length === 0) return Promise.resolve();
    return new Promise((resolve) => draft.cleared.push(resolve));
  }

  /** Forgets a terminal that ended. */
  forget(terminalId: string): void {
    const draft = this.drafts.get(terminalId);
    this.drafts.delete(terminalId);
    if (draft) this.release(draft);
  }

  private release(draft: Draft): void {
    for (const resolve of draft.cleared.splice(0)) resolve();
  }
}
