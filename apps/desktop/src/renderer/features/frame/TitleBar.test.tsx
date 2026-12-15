import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { TitleBar } from './TitleBar.tsx';

describe('TitleBar', () => {
  it('minimizes, maximizes and closes the window through the bridge', () => {
    const { appWindow } = installBridge();
    render(<TitleBar on="other" />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(appWindow.minimize).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    expect(appWindow.toggleMaximize).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(appWindow.close).toHaveBeenCalledOnce();
  });

  it('offers a restore while the window is maximized, and a maximize again after it', () => {
    const { appWindow, setMaximized } = installBridge();
    render(<TitleBar on="other" />);
    act(() => setMaximized(true));
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(appWindow.toggleMaximize).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Maximize' })).not.toBeInTheDocument();
    act(() => setMaximized(false));
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeInTheDocument();
  });

  it('shows a restore at once for a window that is maximized when the page loads', () => {
    const { setMaximized } = installBridge();
    setMaximized(true);
    render(<TitleBar on="other" />);
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
  });

  it('draws no buttons on macOS, which keeps its traffic lights', () => {
    installBridge();
    render(<TitleBar on="mac" />);
    expect(screen.getByText('sessionhub')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
