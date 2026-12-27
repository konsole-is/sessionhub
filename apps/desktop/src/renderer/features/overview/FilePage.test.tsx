import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { FilePage } from './FilePage.tsx';

const document = `# Plan

First paragraph
goes on here.

<details><summary>More</summary>

- one
- two

</details>

\`\`\`text
alpha
beta
\`\`\`

    indented one
    indented two

| Name |
| ---- |
| cell |
`;

describe('FilePage at a line of a Markdown file', () => {
  const original = Element.prototype.scrollIntoView;
  const scrolled = vi.fn();
  beforeEach(() => {
    scrolled.mockClear();
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this.textContent.trim());
    };
    installBridge({
      'files.locate': () => [{ root: '/work', path: 'plan.md' }],
      'files.read': () => ({ content: document }),
      'changes.get': () => ({ workspaces: [] }) as never,
    });
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = original;
  });

  async function open(line: number | null) {
    const view = renderWithQueries(
      <FilePage
        sessionId="s1"
        file={{ path: '/work/plan.md', line }}
        onShowChanges={() => {}}
        onClose={() => {}}
      />,
    );
    await screen.findByRole('heading', { name: 'Plan' });
    return view.container.querySelectorAll('[data-line-target]');
  }

  it.each([
    ['a heading', 1, 'Plan'],
    ['a later line of a paragraph', 4, /^First paragraph\s+goes on here\.$/],
    ['the blank line after a paragraph', 5, /^First paragraph/],
    ['a list entry', 9, 'two'],
    ['a line of a fenced code block', 15, 'beta'],
    ['the closing fence', 16, 'beta'],
    ['a line of an indented code block', 19, 'indented two'],
    ['a table row', 23, 'cell'],
    ['a line after the end', 400, 'cell'],
  ])('scrolls to %s', async (_, line, text) => {
    const targets = await open(line);
    expect(targets).toHaveLength(1);
    expect(targets[0]!.textContent.trim()).toMatch(text);
    expect(scrolled).toHaveBeenLastCalledWith(expect.stringMatching(text));
  });

  it('unfolds the section that hides the line', async () => {
    const [target] = await open(9);
    expect(target!.closest('details')).toHaveAttribute('open');
  });

  it('starts at the top without a line', async () => {
    expect(await open(null)).toHaveLength(0);
    expect(scrolled).not.toHaveBeenCalled();
  });
});
