import type { ReactNode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { builtInThemes } from '@sessionhub/protocol/themes';
import mermaid from 'mermaid';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { ThemeStyles } from '../themes/ThemeStyles.tsx';
import { Markdown } from './Markdown.tsx';

const parsed = vi.spyOn(mermaid, 'render');
beforeEach(() => {
  parsed.mockClear();
});

describe('Markdown', () => {
  it('shows headings, lists and tables', () => {
    render(
      <Markdown
        text={[
          '## Done',
          '',
          '- Terminals keep a margin',
          '- Diffs have narrow numbers',
          '',
          '1. Merge',
          '2. Restart',
          '',
          '| Step | State |',
          '| --- | --- |',
          '| Frames | next |',
        ].join('\n')}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Done' })).toBeInTheDocument();
    expect(screen.getAllByRole('list')).toHaveLength(2);
    expect(screen.getByText('Terminals keep a margin').tagName).toBe('LI');
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Frames' })).toBeInTheDocument();
  });

  it('opens a link in the browser', async () => {
    installBridge({});
    const openUrl = vi.spyOn(window.sessionhub!, 'openUrl');
    render(<Markdown text="See [the pull request](https://github.com/test/widgets-api/pull/7)." />);
    await userEvent.setup().click(screen.getByRole('link', { name: 'the pull request' }));
    expect(openUrl).toHaveBeenCalledWith('https://github.com/test/widgets-api/pull/7');
  });

  it('folds a details block and renders the Markdown inside it', () => {
    const { container } = render(
      <Markdown
        text={[
          '**Setup detail page**: [main](https://example.com/main)',
          '<details><summary>Markup diff</summary>',
          '',
          '```diff',
          '+ <li>',
          '```',
          '',
          '</details>',
        ].join('\n')}
      />,
    );
    const details = container.querySelector('details');
    expect(details).not.toBeNull();
    expect(details!.querySelector('summary')).toHaveTextContent('Markup diff');
    expect(details!.querySelector('pre code')).toHaveTextContent('+ <li>');
    expect(container).not.toHaveTextContent('<details>');
    expect(container).not.toHaveTextContent('</details>');
  });

  it('loads no image and runs no script or handler from the text', () => {
    const { container } = render(
      <Markdown
        text={[
          '![tracker](https://example.com/pixel.png)',
          '',
          '<img src="https://example.com/x.png" alt="inline">',
          '<b onclick="alert(1)" style="color: red">bold</b>',
          '<script>alert(1)</script>',
          '<iframe src="https://example.com"></iframe>',
        ].join('\n')}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    const bold = container.querySelector('b');
    expect(bold).toHaveTextContent('bold');
    expect(bold).not.toHaveAttribute('onclick');
    expect(bold).not.toHaveAttribute('style');
    expect(container).toHaveTextContent('tracker');
  });

  describe('with a mermaid code block', () => {
    const inTheme = (text: ReactNode) => (
      <>
        <ThemeStyles theme={builtInThemes[0]!} />
        {text}
      </>
    );
    const block = (...lines: string[]) =>
      ['Before', '', '```mermaid', ...lines, '```', '', 'After'].join('\n');
    const pie = block('pie title Bookings', '  "Members" : 3', '  "Guests" : 1');
    const invalid = block('flowchart LR', '  Plan[ --> Term');

    it('draws the diagram in place of its source', async () => {
      const { container } = render(inTheme(<Markdown text={pie} />));
      await waitFor(() => expect(container.querySelector('svg')).toHaveTextContent('Bookings'));
      expect(container.querySelector('pre')).toBeNull();
      expect(screen.getByText('After')).toBeInTheDocument();
    });

    it('shows the new source, not the old drawing, after the text changes', async () => {
      const { container, rerender } = render(inTheme(<Markdown text={pie} />));
      await waitFor(() => expect(container.querySelector('svg')).toBeInTheDocument());
      rerender(inTheme(<Markdown text={pie.replace('Bookings', 'Payments')} />));
      expect(container.querySelector('svg')).toBeNull();
      expect(container.querySelector('pre')).toHaveTextContent('pie title Payments');
      await waitFor(() => expect(container.querySelector('svg')).toHaveTextContent('Payments'));
    });

    it('keeps the source of a diagram that does not parse, and adds nothing to the page', async () => {
      const { container } = render(inTheme(<Markdown text={invalid} />));
      await waitFor(() => expect(parsed).toHaveBeenCalled());
      await expect(parsed.mock.results[0]!.value).rejects.toThrow();
      expect(container.querySelector('pre')).toHaveTextContent('Plan[ --> Term');
      expect(document.querySelector('svg')).toBeNull();
    });

    it('draws the whole source of a block that holds HTML', async () => {
      const html =
        '<pre><code class="language-mermaid">pie title <b>All</b> bookings\n"A" : 1</code></pre>';
      const { container } = render(inTheme(<Markdown text={html} />));
      await waitFor(() => expect(container.querySelector('svg')).toHaveTextContent('All bookings'));
    });

    it.each([
      ['a click handler', 'click Plan call alert(1)'],
      ['a script link', 'click Plan href "javascript:alert(1)"'],
      ['an event handler in a label', 'Plan --> Term["<b onclick=alert(1)>Term</b>"]'],
      ['a script in a label', 'Plan --> Term["<script>alert(1)</script>Term"]'],
    ])(
      'keeps %s out of the page, also when the diagram asks for a loose security level',
      async (_, line) => {
        // jsdom does not measure text, which Mermaid needs to place a node.
        const size = vi.fn(() => new DOMRect(0, 0, 80, 20));
        Object.defineProperty(SVGElement.prototype, 'getBBox', { configurable: true, value: size });
        onTestFinished(() => void Reflect.deleteProperty(SVGElement.prototype, 'getBBox'));
        const loose = '%%{init: {"securityLevel": "loose"}}%%';
        const text = block(loose, 'flowchart LR', '  Plan --> Rule', `  ${line}`);
        const { container } = render(inTheme(<Markdown text={text} />));
        // The first valid flowchart loads the layout engine and can take over a second.
        await act(async () => {
          await waitFor(() => expect(parsed).toHaveBeenCalled());
          await parsed.mock.results[0]!.value;
        });
        expect(container.querySelector('svg')).toHaveTextContent('Plan');
        const drawn = [...container.querySelectorAll('svg, svg *')];
        const attributes = drawn.flatMap((element) => [...element.attributes]);
        expect(attributes.filter(({ name }) => name.startsWith('on'))).toEqual([]);
        expect(attributes.filter(({ value }) => /javascript:/i.test(value))).toEqual([]);
        expect(container.querySelector('svg script')).toBeNull();
        expect(mermaid.mermaidAPI.getConfig().securityLevel).toBe('strict');
      },
    );

    it('keeps the source while a line of it is marked', () => {
      const { container } = render(inTheme(<Markdown text={pie} line={5} />));
      expect(container.querySelector('pre[data-line-target]')).toHaveTextContent('"Members" : 3');
      expect(parsed).not.toHaveBeenCalled();
    });

    it('leaves code in another language as code', () => {
      const { container } = render(inTheme(<Markdown text={pie.replace('mermaid', 'text')} />));
      expect(container.querySelector('pre')).toHaveTextContent('pie title Bookings');
      expect(parsed).not.toHaveBeenCalled();
    });
  });
});
