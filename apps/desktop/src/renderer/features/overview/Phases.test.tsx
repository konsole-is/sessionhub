import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Phase } from '@sessionhub/protocol';
import { itemCount, Phases } from './Phases.tsx';

const tests: Phase = {
  title: 'Fix the flaky tests',
  state: 'done',
  items: [
    { title: 'Hook timing', state: 'done' },
    { title: 'Git fetch timeouts', state: 'done', note: 'Needs 30 s on CI.' },
  ],
};
const frames: Phase = {
  title: 'Window frames',
  state: 'doing',
  items: [
    { title: 'Main window', state: 'done' },
    { title: 'Panel', state: 'doing' },
    { title: 'macOS', state: 'next' },
  ],
};

describe('Phases', () => {
  it('shows a phase with steps as one line with their count, closed when it is done', () => {
    render(<Phases phases={[tests]} />);
    const toggle = screen.getByRole('button', { name: /Fix the flaky tests/ });
    expect(toggle).toHaveTextContent('Fix the flaky tests · Done · 2 steps, 2 done');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Hook timing')).not.toBeInTheDocument();
  });

  it('opens the steps of the phase in progress, with the state of the step that runs', () => {
    render(<Phases phases={[tests, frames]} />);
    expect(screen.getByRole('button', { name: /Window frames/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('Main window')).toBeInTheDocument();
    expect(screen.getByText('Panel').closest('li')).toHaveTextContent('Panel · Doing');
  });

  it('opens and closes the steps on a click, and shows their notes', async () => {
    render(<Phases phases={[tests]} />);
    const user = userEvent.setup();
    const toggle = screen.getByRole('button', { name: /Fix the flaky tests/ });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Needs 30 s on CI.')).toBeInTheDocument();
    await user.click(toggle);
    expect(screen.queryByText('Hook timing')).not.toBeInTheDocument();
  });

  it('keeps a phase open across a new report with the same title', async () => {
    const { rerender } = render(<Phases phases={[tests]} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /Fix the flaky tests/ }));
    rerender(
      <Phases
        phases={[{ ...tests, items: [...tests.items!, { title: 'Daemon output', state: 'done' }] }]}
      />,
    );
    expect(screen.getByText('Daemon output')).toBeInTheDocument();
  });

  it('shows a phase without steps as plain text, as before', () => {
    render(<Phases phases={[{ title: 'Release', state: 'next', note: 'After the frames.' }]} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('After the frames.')).toBeInTheDocument();
  });
  it('opens a phase that starts to run in a later report', () => {
    const later: Phase = { ...frames, state: 'next' };
    const { rerender } = render(<Phases phases={[tests, later]} />);
    expect(screen.queryByText('Main window')).not.toBeInTheDocument();
    rerender(<Phases phases={[tests, frames]} />);
    expect(screen.getByText('Main window')).toBeInTheDocument();
  });

  it('keeps the choice of the owner when a phase is added above', async () => {
    const { rerender } = render(<Phases phases={[tests]} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /Fix the flaky tests/ }));
    rerender(<Phases phases={[{ title: 'Install', state: 'done' }, tests]} />);
    expect(screen.getByText('Hook timing')).toBeInTheDocument();
  });

  it('points the toggle at the steps only while they show', async () => {
    render(<Phases phases={[tests]} />);
    const toggle = screen.getByRole('button', { name: /Fix the flaky tests/ });
    expect(toggle).not.toHaveAttribute('aria-controls');
    await userEvent.setup().click(toggle);
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toHaveTextContent(
      'Hook timing',
    );
  });
});

describe('itemCount', () => {
  it('counts the steps, and the done ones when there are any', () => {
    expect(itemCount([{ title: 'a', state: 'next' }])).toBe('1 step');
    expect(itemCount(frames.items!)).toBe('3 steps, 1 done');
  });
});
