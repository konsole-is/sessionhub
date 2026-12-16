// eslint-disable-next-line no-control-regex -- the control characters are what it matches.
const controls = /[\u0000-\u001f\u007f-\u009f]/g;

/** A filler word as a whole word, in any case, with a comma right after it. */
const fillers = /(?<![\p{L}\p{N}'-])(?:uh|uhm|um|erm|hmm|mm)(?![\p{L}\p{N}'-]),?/giu;

/**
 * The text of a dictation as it may reach a terminal: newlines and tabs become spaces, the
 * other control characters (C0, DEL and C1) go, the filler words uh, uhm, um, erm, hmm and mm
 * go, runs of spaces become one, and the ends are trimmed. A filler word that stood as a
 * sentence of its own takes its period with it. The result never holds Enter, so it cannot send
 * a prompt.
 */
export function cleanDictation(text: string): string {
  return (
    text
      .replace(/[\r\n\t]/g, ' ')
      .replace(controls, '')
      .replace(fillers, '')
      // A period or comma that a filler word left at the start, or after the end of a sentence.
      .replace(/^\s*[.,]+/, '')
      .replace(/([.!?])(\s+[.,](?=\s|$))+/g, '$1')
      .replace(/ +([.,!?])/g, '$1')
      .replace(/ {2,}/g, ' ')
      .trim()
  );
}

/**
 * The input that a dictation types into a terminal: the cleaned text and one space, so the
 * next dictation does not join its last word. Null when nothing is left to type.
 */
export function dictationInput(text: string): string | null {
  const cleaned = cleanDictation(text);
  return cleaned ? `${cleaned} ` : null;
}
