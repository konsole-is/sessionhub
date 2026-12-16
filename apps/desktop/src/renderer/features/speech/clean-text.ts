// eslint-disable-next-line no-control-regex -- the control characters are what it matches.
const controls = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * The text of a dictation as it may reach a terminal: newlines and tabs become spaces, the
 * other control characters (C0, DEL and C1) go, runs of spaces become one, and the ends are
 * trimmed. The result never holds Enter, so it cannot send a prompt.
 */
export function cleanDictation(text: string): string {
  return text
    .replace(/[\r\n\t]/g, ' ')
    .replace(controls, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/**
 * The input that a dictation types into a terminal: the cleaned text and one space, so the
 * next dictation does not join its last word. Null when nothing is left to type.
 */
export function dictationInput(text: string): string | null {
  const cleaned = cleanDictation(text);
  return cleaned ? `${cleaned} ` : null;
}
