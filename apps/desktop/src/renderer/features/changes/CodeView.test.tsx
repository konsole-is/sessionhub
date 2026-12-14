import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { changedLine, fileContent, thread } from '../../test/changes.ts';
import { CodeView } from './CodeView.tsx';
import { diffRows, gapKey, splitLines } from './rows.ts';

const lines = splitLines(fileContent);
const hunks = [changedLine(5), changedLine(20)];

const view = (expanded: Set<string>) => (
  <CodeView
    rows={diffRows(hunks, lines, expanded)}
    tokens={null}
    threads={[thread({ fromLine: 20, toLine: 20 })]}
    selection={null}
    onSelect={vi.fn()}
    onExpandGap={vi.fn()}
    composer={null}
    focusedThread={null}
  />
);

describe('CodeView', () => {
  it('keeps a reply draft under a later line when a gap above it expands', async () => {
    const { rerender } = render(view(new Set()));
    const reply = screen.getByRole('textbox', { name: 'Reply to the session' });
    await userEvent.setup().type(reply, 'Why a loop here?');
    rerender(view(new Set([gapKey(7, 18)])));
    expect(screen.getByText('line 10')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Reply to the session' })).toHaveValue(
      'Why a loop here?',
    );
  });

  it('marks the selected line numbers as pressed', () => {
    render(
      <CodeView
        rows={diffRows(hunks, lines)}
        tokens={null}
        threads={[]}
        selection={{ from: 5, to: 6 }}
        onSelect={vi.fn()}
        composer={null}
        focusedThread={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'Select line 5' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Select line 4' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});
