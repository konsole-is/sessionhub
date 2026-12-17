/** A punctuation model: it takes words without punctuation and gives them back with it. */
export type AddPunct = (text: string) => string;

const endMarks = /[.,!?;:]+$/;
const sentenceEnd = /[.!?]$/;
/**
 * A word: opening quotes, the core, closing quotes, and end marks on either side of them. Brackets
 * stay in the core, so a mark does not go into `getUserName()` or `items[0]`.
 */
const parts = /^(["'“‘]*)(.*?)([.,!?;:]*)(["'”’]*)([.,!?;:]*)$/u;
/** A word of plain prose, which a capital at the start of a sentence does not change. */
const plain = /^[\p{Ll}'’-]+$/u;
/** A word of prose that only a capital at its start makes different. Not I, I'm or I'll. */
const capitalized = /^(?!I(?:['’]|$))\p{Lu}[\p{Ll}'’-]*$/u;

interface Word {
  open: string;
  core: string;
  mark: string;
  /** The mark goes inside the closing quotes, as in `"hello."`, not after them. */
  inside: boolean;
  close: string;
}

/**
 * The text with the punctuation of the model in place of its own: the marks at the ends of the
 * words. A mark inside a word stays, as in `.env` or `3.5`, and so does a word of marks only, as
 * in `cd ..`. Each word keeps its letters, except the first letter of a word of prose. A text
 * with a word ends with a period, a question mark or an exclamation mark. When the model gives a
 * different number of words, the text comes back as it was. An error of the model passes to the
 * caller.
 */
export function repunctuate(text: string, addPunct: AddPunct): string {
  const tokens = text.split(/\s+/).filter((token) => token !== '');
  const words = tokens.map(split);
  const spoken = words.filter((word): word is Word => word !== null);
  if (spoken.length === 0) return text;
  const marked = addPunct(spoken.map((word) => word.core.toLowerCase()).join(' '))
    .trim()
    .split(/\s+/);
  if (marked.length !== spoken.length) return text;

  let index = 0;
  let previous: Word | null = null;
  const out = tokens.map((token, at) => {
    const word = words[at];
    if (!word) return token;
    const model = marked[index]!;
    const startsSentence = index === 0 || sentenceEnd.test(marked[index - 1]!);
    const afterPause = previous !== null && sentenceEnd.test(previous.mark);
    const modelCapital = /^\P{Ll}/u.test(model);
    let core = word.core;
    if (startsSentence && plain.test(core)) core = core[0]!.toUpperCase() + core.slice(1);
    else if (!startsSentence && afterPause && !modelCapital && capitalized.test(core))
      core = core[0]!.toLowerCase() + core.slice(1);
    previous = word;
    index += 1;
    return { ...word, core, mark: endMarks.exec(model)?.[0] ?? '' };
  });

  const end = out.at(-1)!;
  if (typeof end !== 'string' && !sentenceEnd.test(end.mark)) end.mark = '.';
  return out.map((item) => (typeof item === 'string' ? item : render(item))).join(' ');
}

/** A word with its mark on the side of the closing quotes where it was spoken. */
function render(word: Word): string {
  const { open, core, mark, close } = word;
  return word.inside ? open + core + mark + close : open + core + close + mark;
}

/** The parts of a token, or null for a token of marks only, such as `..`. */
function split(token: string): Word | null {
  const [, open = '', core = '', inside = '', close = '', outside = ''] = parts.exec(token) ?? [];
  if (core === '') return null;
  // A single quote with no opening one before it is the apostrophe of a possessive: students'.
  if (inside === '' && /^['’]$/.test(close) && !/['‘]/.test(open))
    return { open, core: core + close, mark: outside, inside: false, close: '' };
  return { open, core, mark: inside + outside, inside: inside !== '', close };
}
