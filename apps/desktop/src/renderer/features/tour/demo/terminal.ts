import { ANSWERS, QUESTION } from './story.ts';

const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const bold = (text: string) => `\x1b[1m${text}\x1b[0m`;
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;
const lines = (...all: string[]) => all.join('\r\n');

/**
 * The recorded screen of the cart session, up to its question. A line has at most 44 characters,
 * because the terminal of the smallest window breaks a longer one inside a word.
 */
export const cartScreen = lines(
  '> Shoppers lose their cart when they sign',
  '  in. Find out why and fix it.',
  '',
  `${green('●')} The account cart replaces the cart of`,
  '  the guest at sign-in. I merge the two.',
  '',
  `${green('●')} ${bold('Write')} src/cart/merge-carts.ts`,
  dim('  17 lines added'),
  `${green('●')} ${bold('Edit')} src/account/sign-in.ts`,
  dim('  5 lines added, 1 line removed'),
  `${green('●')} ${bold('Run')} pnpm test cart`,
  dim('  12 tests passed'),
  '',
  `${green('●')} I opened pull request #214.`,
  '  One decision is yours:',
  `  ${QUESTION}`,
  ...ANSWERS.map((answer, index) => `  ${index + 1}. ${answer}`),
  '',
  '',
);

/** What the terminal adds when the user answers. */
export const answerLines = (answer: string) => lines(`> ${answer}`, '', '');

/** What the agent adds after it read the answer. */
export const resultLines = (answer: string) =>
  lines(
    `${green('●')} ${bold('Edit')} src/cart/guest-cart.ts`,
    dim('  4 lines added'),
    `${green('●')} A guest cart now stays for ${answer}.`,
    '  All tests pass.',
    '',
    '',
  );
