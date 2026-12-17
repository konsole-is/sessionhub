import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClampedMarkdown, clampLimit } from './ClampedMarkdown.tsx';

describe('clampLimit', () => {
  const layout = { room: 800, above: 100, below: 40, reserve: 80, lineHeight: 20 };

  it('gives the text the room left after what is above, below and reserved', () => {
    expect(clampLimit(layout)).toBe(580);
  });

  it('grows with the column, as when the window gets taller', () => {
    expect(clampLimit({ ...layout, room: 1000 })).toBe(780);
  });

  it('never goes under four lines, also in a small window', () => {
    expect(clampLimit({ ...layout, room: 200 })).toBe(80);
  });
});

describe('ClampedMarkdown', () => {
  // jsdom has no layout: every column has no height, so the limit is the floor of four lines.
  let height = 0;
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows no control when the text fits', () => {
    height = 20;
    render(<ClampedMarkdown text="Short." />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('cuts a longer text and opens and closes it with the control', async () => {
    height = 2000;
    const { container } = render(<ClampedMarkdown text={'- one\n- two\n\n```\ncode\n```'} />);
    const box = container.firstElementChild as HTMLElement;
    const toggle = screen.getByRole('button', { name: 'Show more' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(box.style.maxHeight).not.toBe('');

    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(box.style.maxHeight).toBe('');

    await userEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument();
  });

  it('opens with the keyboard', async () => {
    height = 2000;
    render(<ClampedMarkdown text="Long." />);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Show more' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
  });

  it('closes again for a new text when the caller keys it by the text', async () => {
    height = 2000;
    const { rerender } = render(<ClampedMarkdown key="a" text="First." />);
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    rerender(<ClampedMarkdown key="b" text="Second." />);
    expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument();
  });
});
