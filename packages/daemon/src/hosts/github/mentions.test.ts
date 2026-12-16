import { describe, expect, it } from 'vitest';
import { mentionsIn } from './mentions.ts';

const numbers = (body: string) =>
  mentionsIn(body, 'acme', 'widgets').map((link) => `${link.repo}#${link.number}`);

describe('mentionsIn', () => {
  it('reads short references and issue links, in the order of the text', () => {
    expect(
      numbers('Fixes #3 and acme/tools#4.\nSee https://github.com/acme/gears/issues/5 (#6)'),
    ).toEqual(['acme/widgets#3', 'acme/tools#4', 'acme/gears#5', 'acme/widgets#6']);
  });

  it('gives each mention the form of an issue link, which GitHub also answers for a pull request', () => {
    expect(mentionsIn('#3', 'acme', 'widgets')).toEqual([
      {
        url: 'https://github.com/acme/widgets/issues/3',
        repo: 'acme/widgets',
        number: 3,
        title: null,
        closes: false,
      },
    ]);
  });

  it('skips text in code, a number inside a word or a link, and a repeated mention', () => {
    expect(
      numbers('`#1`\n```\n#2\n```\nstep#3 https://example.com/page#4 #5 #5 acme/widgets#5'),
    ).toEqual(['acme/widgets#5']);
  });

  it('reads no pull request link as a mention', () => {
    expect(numbers('https://github.com/acme/widgets/pull/9')).toEqual([]);
  });

  it('adds at most 20 mentions', () => {
    const body = Array.from({ length: 30 }, (_, index) => `#${index + 1}`).join(' ');
    expect(numbers(body)).toHaveLength(20);
  });
});
