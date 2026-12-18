import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SIDEBAR_WIDTH, SidebarResizer, useSidebarWidth } from './SidebarResizer.tsx';

function Harness() {
  const [width, setWidth] = useSidebarWidth();
  return <SidebarResizer width={width} onWidth={setWidth} />;
}

const handle = () => screen.getByRole('separator', { name: 'Sidebar width' });

describe('SidebarResizer', () => {
  afterEach(() => localStorage.clear());

  it('starts at the default width', () => {
    render(<Harness />);
    expect(handle()).toHaveAttribute('aria-valuenow', String(SIDEBAR_WIDTH.default));
  });

  it('follows a drag, and keeps the width for the next start', () => {
    const first = render(<Harness />);
    fireEvent.pointerDown(handle(), { clientX: 280, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 380, pointerId: 1 });
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    expect(handle()).toHaveAttribute('aria-valuenow', '380');
    first.unmount();
    render(<Harness />);
    expect(handle()).toHaveAttribute('aria-valuenow', '380');
  });

  it('stays between the smallest and the largest width', () => {
    render(<Harness />);
    fireEvent.pointerDown(handle(), { clientX: 280, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 2000, pointerId: 1 });
    expect(handle()).toHaveAttribute('aria-valuenow', String(SIDEBAR_WIDTH.max));
    fireEvent.pointerMove(handle(), { clientX: -500, pointerId: 1 });
    expect(handle()).toHaveAttribute('aria-valuenow', String(SIDEBAR_WIDTH.min));
  });

  it('changes with the arrow keys, and a double click sets the default again', () => {
    render(<Harness />);
    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(handle()).toHaveAttribute('aria-valuenow', String(SIDEBAR_WIDTH.default + 16));
    fireEvent.doubleClick(handle());
    expect(handle()).toHaveAttribute('aria-valuenow', String(SIDEBAR_WIDTH.default));
  });

  it('sets the default width again on Enter', () => {
    render(<Harness />);
    fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
    fireEvent.keyDown(handle(), { key: 'Enter' });
    expect(handle()).toHaveAttribute('aria-valuenow', String(SIDEBAR_WIDTH.default));
  });
});
