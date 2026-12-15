import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MoreMenu, type MenuItem } from './MoreMenu.tsx';

function Harness({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <MoreMenu items={items} open={open} onOpenChange={setOpen} />
      <button type="button">Outside</button>
    </>
  );
}

const setup = () => {
  const items: MenuItem[] = [
    {
      id: 'editor',
      label: 'Open in editor',
      keys: 'Ctrl Shift E',
      letter: 'E',
      onSelect: vi.fn(),
    },
    { id: 'rename', label: 'Rename', keys: 'Alt R', letter: 'R', onSelect: vi.fn() },
    { id: 'stop', label: 'Stop', keys: '', letter: 'S', onSelect: vi.fn(), disabled: true },
    { id: 'archive', label: 'Archive', keys: 'Alt A', onSelect: vi.fn() },
  ];
  const { rerender } = render(<Harness items={items} />);
  return {
    items,
    rerender,
    user: userEvent.setup(),
    more: screen.getByRole('button', { name: 'More' }),
  };
};

describe('MoreMenu', () => {
  it('opens on a click, and shows each item with its keys', async () => {
    const { user, more } = setup();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: /Open in editor/ })).toHaveTextContent(
      'Ctrl Shift E',
    );
    expect(screen.getByRole('menuitem', { name: /Rename/ })).toHaveTextContent('Alt R');
  });

  it('opens on Enter and puts the focus on the first item', async () => {
    const { user, more } = setup();
    more.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menuitem', { name: /Open in editor/ })).toHaveFocus();
  });

  it('moves with Up and Down, skips a disabled item, and runs the item on Enter', async () => {
    const { items, user, more } = setup();
    more.focus();
    await user.keyboard('{Enter}{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /Rename/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /Archive/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}{Enter}');
    expect(items[1]!.onSelect).toHaveBeenCalledTimes(1);
    expect(items[3]!.onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes on Escape and gives the focus back to the More button', async () => {
    const { items, user, more } = setup();
    await user.click(more);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(more).toHaveFocus();
    expect(items.every((item) => vi.mocked(item.onSelect).mock.calls.length === 0)).toBe(true);
  });

  it('closes on a click outside, and runs nothing', async () => {
    const { items, user, more } = setup();
    await user.click(more);
    await user.click(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(items.every((item) => vi.mocked(item.onSelect).mock.calls.length === 0)).toBe(true);
  });

  it('closes when the focus leaves the menu, such as on Tab', async () => {
    const { user, more } = setup();
    await user.click(more);
    act(() => screen.getByRole('button', { name: 'Outside' }).focus());
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('moves to the first item on Home and to the last on End', async () => {
    const { user, more } = setup();
    await user.click(more);
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: /Archive/ })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: /Open in editor/ })).toHaveFocus();
  });

  it('moves to the last item on Up and the first on Down when the focused item is not enabled', async () => {
    const { items, rerender, user, more } = setup();
    await user.click(more);
    const changed = items.map((item, index) => (index === 0 ? { ...item, disabled: true } : item));
    rerender(<Harness items={changed} />);
    expect(screen.getByRole('menuitem', { name: /Open in editor/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: /Archive/ })).toHaveFocus();
    screen.getByRole('menuitem', { name: /Open in editor/ }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /Rename/ })).toHaveFocus();
  });

  it('does not run a disabled item', async () => {
    const { items, user, more } = setup();
    await user.click(more);
    await user.click(screen.getByRole('menuitem', { name: /Stop/ }));
    expect(items[2]!.onSelect).not.toHaveBeenCalled();
  });

  it('shows the single letter of each item next to its keys', async () => {
    const { user, more } = setup();
    await user.click(more);
    const rename = screen.getByRole('menuitem', { name: /Rename/ });
    expect(rename).toHaveTextContent(/R\s*Alt R/);
    expect(screen.getByRole('menuitem', { name: /Archive/ })).toHaveTextContent(
      /^Archive\s*Alt A$/,
    );
  });

  it('runs an item on its letter, closes the menu, and gives the focus back to More', async () => {
    const { user, more, items } = setup();
    await user.click(more);
    await user.keyboard('r');
    expect(items[1]!.onSelect).toHaveBeenCalledOnce();
    expect(items[0]!.onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(more).toHaveFocus();
  });

  it('runs nothing on the letter of a disabled item, or on a letter with a modifier', async () => {
    const { user, more, items } = setup();
    await user.click(more);
    await user.keyboard('s');
    await user.keyboard('{Control>}e{/Control}');
    await user.keyboard('{Alt>}r{/Alt}');
    expect(items.every((item) => vi.mocked(item.onSelect).mock.calls.length === 0)).toBe(true);
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});
