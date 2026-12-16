// eslint-disable-next-line no-control-regex -- the control characters are what it matches.
const controls = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * A filler word as a whole word, in any case, with the spaces before it and the comma, period,
 * question mark or exclamation mark right after it. Not after a number, where mm means
 * millimeters.
 */
const fillers =
  /(\s*)(?<![\p{L}\p{N}'.-])(?:uh|uhm|um|erm|hmm|(?<!\p{N}\s*)mm)(?![\p{L}\p{N}'-])([,.!?]?)/giu;

function dropFillers(text: string): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(fillers)) {
    const [whole, space = '', mark = ''] = match;
    out += text.slice(last, match.index);
    const startsSentence = /(^|[.!?])$/.test(out.trimEnd());
    out =
      mark !== '' && mark !== ',' && !startsSentence
        ? out.trimEnd().replace(/,$/, '') + mark
        : out + space;
    last = match.index + whole.length;
  }
  return out + text.slice(last);
}

/**
 * The text of a dictation as it may reach a terminal: newlines and tabs become spaces, the
 * other control characters (C0, DEL and C1) go, the filler words uh, uhm, um, erm, hmm and mm
 * go, runs of spaces become one, and the ends are trimmed. The result never holds Enter, so it
 * cannot send a prompt.
 */
export function cleanDictation(text: string): string {
  return dropFillers(text.replace(/[\r\n\t]/g, ' ').replace(controls, ''))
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
