/** A punctuation model: it takes words without punctuation and gives them back with it. */
export type AddPunct = (text: string) => string;

const endMarks = /[.,!?;:]+$/;
const sentenceEnd = /[.!?]$/;

/**
 * The text with the punctuation of the model in place of its own: the marks at the ends of the
 * words. A mark inside a word stays, as in `.env` or `3.5`. Each word keeps its letters, except
 * the first letter at the start of a sentence. The text ends with a period, a question mark or an
 * exclamation mark. When the model gives a different number of words, the text comes back as it
 * was.
 */
export function repunctuate(text: string, addPunct: AddPunct): string {
  const words = text.split(/\s+/).filter((word) => word.replace(endMarks, '') !== '');
  if (words.length === 0) return text;
  const bare = words.map((word) => word.replace(endMarks, ''));
  const marked = addPunct(bare.join(' ').toLowerCase()).trim().split(/\s+/);
  if (marked.length !== words.length) return text;

  const out = bare.map((word, index) => {
    const mark = endMarks.exec(marked[index]!)?.[0] ?? '';
    const startsSentence = index === 0 || sentenceEnd.test(marked[index - 1]!);
    if (startsSentence) return capitalize(word) + mark;
    // The speech model wrote a capital after the period that it put at a pause.
    const afterPause = sentenceEnd.test(words[index - 1]!);
    const modelCapital = /^\P{Ll}/u.test(marked[index]!);
    if (afterPause && !modelCapital && /^\p{Lu}\P{Lu}*$/u.test(word))
      return word[0]!.toLowerCase() + word.slice(1) + mark;
    return word + mark;
  });
  const last = out.length - 1;
  if (!sentenceEnd.test(out[last]!)) out[last] = out[last]!.replace(endMarks, '') + '.';
  return out.join(' ');
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
