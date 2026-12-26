import { fireEvent, screen, waitFor } from '@testing-library/react';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { SaveConfigResult } from '../../../shared/bridge.ts';
import { useConfig } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ZoomKeys } from './ZoomKeys.tsx';

const plus = { key: '=', code: 'Equal', ctrlKey: true };
const minus = { key: '-', code: 'Minus', ctrlKey: true };
const zero = { key: '0', code: 'Digit0', ctrlKey: true };

function Zoom() {
  const { data } = useConfig();
  return <p>{data ? `zoom ${data.zoom}` : 'reading'}</p>;
}

async function setup(patch: Partial<Config> = {}) {
  const config = { ...defaultConfig(), ...patch };
  const bridge = installBridge({ 'config.get': () => config });
  renderWithQueries(
    <>
      <ZoomKeys />
      <Zoom />
      <input aria-label="Name" />
      <button data-key-recorder="">Change</button>
    </>,
  );
  await screen.findByText(`zoom ${config.zoom}`);
  const zooms = () => bridge.saveConfig.mock.calls.map(([saved]) => (saved as Config).zoom);
  return { bridge, zooms };
}

describe('ZoomKeys', () => {
  it('zooms in, zooms out and resets', async () => {
    await setup();
    fireEvent.keyDown(document.body, plus);
    await screen.findByText('zoom 105');
    fireEvent.keyDown(document.body, minus);
    await screen.findByText('zoom 100');
    fireEvent.keyDown(document.body, minus);
    await screen.findByText('zoom 95');
    fireEvent.keyDown(document.body, zero);
    await screen.findByText('zoom 100');
  });

  it('counts each press of a key that repeats faster than a save ends', async () => {
    const { bridge, zooms } = await setup();
    const waiting: Array<() => void> = [];
    bridge.saveConfig.mockImplementation(
      (config) =>
        new Promise<SaveConfigResult>((resolve) =>
          waiting.push(() => resolve({ saved: true, config: config as Config })),
        ),
    );
    for (let press = 0; press < 5; press++) fireEvent.keyDown(document.body, plus);
    await waitFor(() => expect(waiting).toHaveLength(1));
    waiting[0]!();
    await waitFor(() => expect(waiting).toHaveLength(2));
    waiting[1]!();
    await screen.findByText('zoom 125');
    expect(zooms()).toEqual([105, 125]);
  });

  it('starts from the saved zoom again after a save fails', async () => {
    const { bridge } = await setup();
    bridge.saveConfig.mockRejectedValueOnce(new Error('no daemon'));
    fireEvent.keyDown(document.body, plus);
    await waitFor(() => expect(bridge.saveConfig).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.keyDown(document.body, plus);
    await screen.findByText('zoom 105');
  });

  it('works in a text field and keeps the key from everything else', async () => {
    await setup();
    const other = vi.fn();
    const field = screen.getByRole('textbox', { name: 'Name' });
    field.addEventListener('keydown', other);
    expect(fireEvent.keyDown(field, plus)).toBe(false);
    expect(other).not.toHaveBeenCalled();
    await screen.findByText('zoom 105');
  });

  it('leaves the key to Settings while it records a shortcut', async () => {
    const { bridge } = await setup();
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Change' }), plus)).toBe(true);
    expect(bridge.saveConfig).not.toHaveBeenCalled();
  });

  it('saves nothing at the end of the range', async () => {
    const { bridge } = await setup({ zoom: 200 });
    fireEvent.keyDown(document.body, plus);
    await Promise.resolve();
    expect(bridge.saveConfig).not.toHaveBeenCalled();
  });

  it('follows the keys that the owner chose', async () => {
    await setup({ shortcuts: { zoomIn: 'Alt+Z', zoomOut: null } });
    fireEvent.keyDown(document.body, minus);
    fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', altKey: true });
    await screen.findByText('zoom 105');
  });

  it('does nothing for an older daemon, which cannot save the zoom', async () => {
    const older = defaultConfig();
    Reflect.deleteProperty(older, 'zoom');
    const bridge = installBridge({ 'config.get': () => older });
    renderWithQueries(
      <>
        <ZoomKeys />
        <Zoom />
      </>,
    );
    await screen.findByText('zoom undefined');
    // The key goes on to the terminal, because the app does nothing with it.
    expect(fireEvent.keyDown(document.body, plus)).toBe(true);
    await Promise.resolve();
    expect(bridge.saveConfig).not.toHaveBeenCalled();
  });
});
