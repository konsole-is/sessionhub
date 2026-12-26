import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SaveOutcome } from './fields.tsx';
import { ZoomSetting } from './ZoomSetting.tsx';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

function setup(value = 100, outcome: SaveOutcome = 'saved') {
  const onSave = vi.fn(async (_zoom: number) => outcome);
  const view = render(<ZoomSetting value={value} hint="Bigger or smaller." onSave={onSave} />);
  return { ...view, onSave };
}

describe('ZoomSetting', () => {
  it('shows each click at once and saves only the last value after a pause', () => {
    const { onSave } = setup();
    click('Zoom in');
    click('Zoom in');
    click('Zoom in');
    expect(screen.getByRole('status')).toHaveTextContent('115%');
    expect(onSave).not.toHaveBeenCalled();
    act(() => vi.runAllTimers());
    expect(onSave.mock.calls).toEqual([[115]]);
  });

  it('saves nothing when the clicks end where they began', () => {
    const { onSave } = setup();
    click('Zoom in');
    click('Zoom out');
    act(() => vi.runAllTimers());
    expect(onSave).not.toHaveBeenCalled();
  });

  it('saves the way back when it is clicked while a save runs', async () => {
    const { onSave } = setup();
    let end = (_outcome: SaveOutcome) => {};
    onSave.mockImplementationOnce(() => new Promise((resolve) => (end = resolve)));
    click('Zoom in');
    act(() => vi.runAllTimers());
    click('Zoom out');
    act(() => vi.runAllTimers());
    await act(async () => end('saved'));
    expect(onSave.mock.calls).toEqual([[105], [100]]);
  });

  it('saves a click also when Settings closes before the pause ends', () => {
    const { onSave, unmount } = setup();
    click('Zoom out');
    unmount();
    expect(onSave.mock.calls).toEqual([[95]]);
  });

  it('resets to 100% at once, and offers no reset there', () => {
    const { onSave, rerender } = setup(150);
    click('Reset zoom');
    expect(onSave.mock.calls).toEqual([[100]]);
    rerender(<ZoomSetting value={100} hint="" onSave={onSave} />);
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeDisabled();
  });

  it.each([
    [200, 'Zoom in', '200%'],
    [75, 'Zoom out', '75%'],
  ])('stops at %d%%', (value, name, text) => {
    const { onSave } = setup(value);
    expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    click(name);
    act(() => vi.runAllTimers());
    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('shows the saved value again after a refused save', async () => {
    setup(100, 'refused');
    click('Zoom in');
    await act(() => vi.runAllTimersAsync());
    expect(screen.getByRole('status')).toHaveTextContent('100%');
  });

  it('follows a zoom that the keys change', () => {
    const { rerender, onSave } = setup();
    rerender(<ZoomSetting value={130} hint="" onSave={onSave} />);
    expect(screen.getByRole('status')).toHaveTextContent('130%');
  });
});
