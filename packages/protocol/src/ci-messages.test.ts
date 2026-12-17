import { describe, expect, it } from 'vitest';
import { ciBlock, ciMessages } from './ci-messages.ts';

const lint = { name: 'lint', url: 'https://ci.example.com/lint' };
const deploy = { name: 'deploy', url: 'https://deploy.example.com/5' };

describe('ciBlock', () => {
  it('names each failed check with its link and the path and size of its log', () => {
    expect(
      ciBlock('owner/repo #120', '3f2a9c1d0e', {
        outcome: 'failed',
        total: 7,
        logs: [
          {
            check: lint,
            path: '.sessionhub/ci-logs/acme/widgets/120-3f2a9c1/lint.log',
            bytes: 84 * 1024,
          },
          { check: deploy, path: null, bytes: 0 },
        ],
      }),
    ).toBe(
      [
        '[sessionhub checks · owner/repo #120 · 3f2a9c1] 2 of 7 checks failed:',
        '  lint  https://ci.example.com/lint  log: .sessionhub/ci-logs/acme/widgets/120-3f2a9c1/lint.log (84 KB)',
        '  deploy  https://deploy.example.com/5  log not available',
      ].join('\n'),
    );
  });

  it('gives the size of a large log in MB and leaves out a missing link', () => {
    expect(
      ciBlock('owner/repo #120', '3f2a9c1d0e', {
        outcome: 'failed',
        total: 1,
        logs: [{ check: { name: 'test', url: null }, path: 'test.log', bytes: 2.1 * 1024 * 1024 }],
      }),
    ).toBe(
      [
        '[sessionhub checks · owner/repo #120 · 3f2a9c1] 1 of 1 check failed:',
        '  test  log: test.log (2.1 MB)',
      ].join('\n'),
    );
  });

  it('says that all checks passed', () => {
    expect(
      ciBlock('owner/repo #120', '3f2a9c1d0e', { outcome: 'passed', total: 7, logs: [] }),
    ).toBe('[sessionhub checks · owner/repo #120 · 3f2a9c1] All 7 checks passed.');
  });
});

describe('ciMessages', () => {
  it('puts the results of several pull requests in one message, with the instructions once at the end', () => {
    const messages = ciMessages(
      [
        {
          label: 'acme/a #1',
          blocks: ['[sessionhub checks · acme/a #1 · c1] All 2 checks passed.'],
        },
        {
          label: 'acme/b #2',
          blocks: ['[sessionhub checks · acme/b #2 · c2] All 3 checks passed.'],
        },
      ],
      ' Fix it. ',
    );
    expect(messages).toEqual([
      [
        'CI results: 2 results on acme/a #1, acme/b #2.',
        '',
        '[sessionhub checks · acme/a #1 · c1] All 2 checks passed.',
        '',
        '[sessionhub checks · acme/b #2 · c2] All 3 checks passed.',
        '',
        "The owner's instructions:",
        'Fix it.',
      ].join('\n'),
    ]);
  });

  it('splits results that do not fit in one message', () => {
    const block = (n: number) => `[sessionhub checks · acme/a #${n} · c] ${'x'.repeat(5000)}`;
    const messages = ciMessages(
      [
        { label: 'acme/a #1', blocks: [block(1)] },
        { label: 'acme/a #2', blocks: [block(2)] },
      ],
      'Fix it.',
    );
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatch(/^CI results: 1 result on acme\/a #2\./);
  });
});
