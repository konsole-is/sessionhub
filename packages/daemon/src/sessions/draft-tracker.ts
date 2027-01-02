/**
 * One key, escape sequence or character of terminal input. Mouse reports, focus events and
 * answers of the terminal to queries are escape sequences too.
 */
const INPUT =
  // eslint-disable-next-line no-control-regex
  /\x1b\[M[\s\S]{3}|\x1b\[[0-?]*[ -/]*[@-~]|\x1bO[\s\S]|\x1b[\]P_^][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[\s\S]?|[\s\S]/gu;

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

export function* terminalKeys(data: string, pasting = false) {
  let start = 0;
  for (const match of data.matchAll(INPUT)) {
    const key = match[0];
    if (pasting) {
      if (key !== PASTE_END) continue;
      yield { key: data.slice(start, match.index + key.length), paste: true, pasting: false };
      pasting = false;
    } else if (key === PASTE_START) {
      start = match.index;
      pasting = true;
    } else yield { key, paste: false, pasting: false };
  }
  if (pasting) yield { key: data.slice(start), paste: true, pasting: true };
}

/** Enter in the keyboard protocol of kitty. */
export const KITTY_ENTER = '\x1b[13u';
const SOFT_NEWLINES = new Set(['\x1b\r', '\x1b[13;2u', '\n']);
/** Ctrl+C clears the input box, and Ctrl+S puts its text aside. */
const CLEARS = new Set(['\x03', '\x13']);
const CLEAR_LINE = '\x15';
const ERASES = new Set(['\x7f', '\b']);
/** Keys that change no text and move no cursor: Escape, mouse reports, focus and query answers. */
const IGNORED =
  // eslint-disable-next-line no-control-regex
  /^\x1b(?:$|\[M|\[<|\[[IO]$|\[\??[\d;]*[cnR]$|\[\?[\d;]*u$|\[\?[\d;]*\$y$|[\]P_^])/;

const CURSOR_SHORTCUTS = new Set(['\x01', '\x02', '\x05', '\x06', '\x1bb', '\x1bf']);

function movesCursor(key: string): boolean {
  return (
    CURSOR_SHORTCUTS.has(key) ||
    (key.startsWith('\x1b') &&
      /^(?:O[CDFH]|\[[\d;]*[CDFH]|\[[145678](?:;\d+)?~)$/.test(key.slice(1)))
  );
}

interface Draft {
  /** The text as far as the keys tell. */
  text: string[];
  /** A key moved the cursor or changed the text in a way that is not followed. */
  unsure: boolean;
  pasting: boolean;
}

/**
 * Follows what the owner types into agent terminals, to tell if an input box holds text that
 * is not submitted. It sees keys and not the screen. After a key that it does not follow, the
 * input counts as a draft until Enter or a key that clears the box.
 */
export class DraftTracker {
  private readonly drafts = new Map<string, Draft>();

  /** True when the input box of the terminal holds a draft. */
  has(terminalId: string): boolean {
    const draft = this.drafts.get(terminalId);
    return !!draft && (draft.unsure || draft.text.length > 0);
  }

  /** Returns true if Enter submitted input. */
  typed(terminalId: string, data: string): boolean {
    let submitted = false;
    const draft = this.drafts.get(terminalId) ?? {
      text: [],
      unsure: false,
      pasting: false,
    };
    this.drafts.set(terminalId, draft);
    for (const [key] of data.matchAll(INPUT)) {
      if (key === PASTE_START) draft.pasting = true;
      else if (key === PASTE_END) draft.pasting = false;
      else if (draft.pasting) draft.text.push(key);
      else if (SOFT_NEWLINES.has(key)) draft.text.push('\n');
      else if (key === '\r' || key === KITTY_ENTER) {
        const hadInput = this.has(terminalId);
        this.enter(draft);
        if (hadInput && !draft.text.length) submitted = true;
      } else if (CLEARS.has(key)) this.clear(draft);
      else if (key === CLEAR_LINE) {
        // History recall can bring back earlier lines that Ctrl+U leaves intact.
        if (!draft.unsure) draft.text.length = draft.text.lastIndexOf('\n') + 1;
      } else if (ERASES.has(key)) {
        if (!draft.unsure) draft.text.pop();
      } else if (key >= ' ') draft.text.push(key);
      else if (!IGNORED.test(key) && (this.has(terminalId) || !movesCursor(key)))
        draft.unsure = true;
    }
    return submitted;
  }

  /** Forgets a terminal that ended. */
  forget(terminalId: string): void {
    this.drafts.delete(terminalId);
  }

  private enter(draft: Draft): void {
    // Agents take an Enter after a backslash as a new line.
    const newLine = draft.unsure ? draft.text.includes('\\') : draft.text.at(-1) === '\\';
    if (newLine) draft.text.push('\n');
    else this.clear(draft);
  }

  private clear(draft: Draft): void {
    draft.text = [];
    draft.unsure = false;
  }
}
