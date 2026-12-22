import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FilterMenu, type FilterOption } from './FilterMenu.tsx';

const options: FilterOption[] = [
  { id: null, label: 'All sessions', count: 4 },
  { id: 's1', label: 'This session', count: 1 },
  { id: 's2', label: 'Write the notes', count: 3 },
];

function Menu({ start = null, onPick }: { start?: string | null; onPick?: (id: unknown) => void }) {
  const [value, setValue] = useState<string | null>(start);
  return (
    <>
      <FilterMenu
        label="Session"
        title="Filter by session"
        options={options}
        value={value}
        onChange={(id) => {
          setValue(id);
          onPick?.(id);
        }}
      />
      <button type="button">Outside</button>
    </>
  );
}

const button = () => screen.getByRole('button', { name: /^Session/ });

describe('FilterMenu', () => {
  it('shows only its label while nothing is chosen, and the chosen entry after a pick', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Menu onPick={onPick} />);
    expect(button()).toHaveTextContent(/^Session$/);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    await user.click(button());
    await user.click(screen.getByRole('menuitemradio', { name: /Write the notes/ }));
    expect(onPick).toHaveBeenCalledWith('s2');
    expect(button()).toHaveTextContent(/^Write the notes$/);
    expect(button()).toHaveAccessibleName('Session: Write the notes');
    expect(button()).toHaveAttribute('title', 'Session: Write the notes');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button()).toHaveFocus();
  });

  it('lists every entry with its count and checks the chosen one', async () => {
    const user = userEvent.setup();
    render(<Menu start="s1" />);
    await user.click(button());
    expect(screen.getByRole('menu', { name: 'Filter by session' })).toBeInTheDocument();
    const entries = screen.getAllByRole('menuitemradio');
    expect(entries.map((entry) => entry.textContent)).toEqual([
      'All sessions4',
      '✓This session1',
      'Write the notes3',
    ]);
    expect(entries.map((entry) => entry.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(entries[1]).toHaveFocus();
  });

  it('moves with the arrow keys, Home and End, and picks with Enter', async () => {
    const user = userEvent.setup();
    render(<Menu />);
    await user.click(button());
    const entries = screen.getAllByRole('menuitemradio');
    expect(entries[0]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(entries[1]).toHaveFocus();
    await user.keyboard('{End}');
    expect(entries[2]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(entries[0]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(entries[2]).toHaveFocus();
    await user.keyboard('{Home}{ArrowDown}{Enter}');
    expect(button()).toHaveAccessibleName('Session: This session');
  });

  it('closes on Escape with the focus on its button, and keeps the choice', async () => {
    const user = userEvent.setup();
    render(<Menu start="s2" />);
    await user.click(button());
    await user.keyboard('{ArrowUp}{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button()).toHaveFocus();
    expect(button()).toHaveAccessibleName('Session: Write the notes');
  });

  it('closes on Escape when Shift and Tab moved the focus back to its button', async () => {
    const user = userEvent.setup();
    render(<Menu />);
    await user.click(button());
    await user.tab({ shift: true });
    expect(button()).toHaveFocus();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button()).toHaveFocus();
  });

  it('closes on a click outside and on a second click on its button', async () => {
    const user = userEvent.setup();
    render(<Menu />);
    await user.click(button());
    await user.click(screen.getByRole('button', { name: 'Outside' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.click(button());
    expect(button()).toHaveAttribute('aria-expanded', 'true');
    await user.click(button());
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
