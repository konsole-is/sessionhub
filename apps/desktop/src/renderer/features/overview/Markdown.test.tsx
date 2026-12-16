import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { Markdown } from './Markdown.tsx';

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
});
