import { act, fireEvent, screen } from '@testing-library/react';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SaveConfigResult } from '../../../shared/bridge.ts';
import { configQuery, keys, useConfig } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { changeZoom } from '../zoom/pending-zoom.ts';
import { ZoomKeys } from '../zoom/ZoomKeys.tsx';
import { useSave } from './useSave.ts';
import { ZoomSetting } from './ZoomSetting.tsx';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const afterPause = () => settle(1000);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const press = (key: string, code: string) =>
  fireEvent.keyDown(document.body, { key, code, ctrlKey: true });
const shown = () => screen.getByRole('status').textContent;

function Setting() {
  const { data } = useConfig();
  const { save } = useSave();
  if (!data) return null;
  return (
    <>
      <ZoomSetting
        value={data.zoom}
        hint="Bigger or smaller."
        onSave={(zoom, from) => save('zoom', changeZoom(zoom, from))}
      />
      <button
        onClick={() => void save('panel', (current) => ({ ...current, floatingPanelX11: false }))}
      >
        Another setting
      </button>
    </>
  );
}

async function setup(zoom = 100) {
  const bridge = installBridge({ 'config.get': () => ({ ...defaultConfig(), zoom }) });
  const page = (settings: boolean) => (
    <>
      <ZoomKeys />
      {settings && <Setting />}
    </>
  );
  const view = renderWithQueries(page(true));
  await settle();
  const saved = () => bridge.saveConfig.mock.calls.map(([config]) => (config as Config).zoom);
  return { ...view, bridge, saved, closeSettings: () => view.rerender(page(false)) };
}

describe('ZoomSetting', () => {
  it('shows each click at once and saves only the last value after a pause', async () => {
    const { saved } = await setup();
    click('Zoom in');
    click('Zoom in');
    click('Zoom in');
    expect(shown()).toBe('115%');
    await settle(300);
    expect(saved()).toEqual([]);
    await afterPause();
    expect(saved()).toEqual([115]);
    expect(shown()).toBe('115%');
  });

  it('saves nothing when the clicks end where they began', async () => {
    const { saved } = await setup();
    click('Zoom in');
    click('Zoom out');
    await afterPause();
    expect(saved()).toEqual([]);
  });

  it('saves the way back when it is clicked while a save runs', async () => {
    const { bridge, saved } = await setup();
    let end = () => {};
    bridge.saveConfig.mockImplementationOnce(
      (config) =>
        new Promise<SaveConfigResult>(
          (resolve) => (end = () => resolve({ saved: true, config: config as Config })),
        ),
    );
    click('Zoom in');
    await afterPause();
    click('Zoom out');
    await afterPause();
    end();
    await afterPause();
    expect(saved()).toEqual([105, 100]);
    expect(shown()).toBe('100%');
  });

  it('saves a click also when Settings closes before the pause ends', async () => {
    const { closeSettings, saved } = await setup();
    click('Zoom out');
    closeSettings();
    await afterPause();
    expect(saved()).toEqual([95]);
  });

  it('resets to 100% at once, and offers no reset there', async () => {
    const { saved } = await setup(150);
    click('Reset zoom');
    await settle();
    expect(saved()).toEqual([100]);
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeDisabled();
  });

  it.each([
    [200, 'Zoom in', '200%'],
    [75, 'Zoom out', '75%'],
  ])('stops at %d%%', async (value, name, text) => {
    const { saved } = await setup(value);
    expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    click(name);
    await afterPause();
    expect(shown()).toBe(text);
    expect(saved()).toEqual([]);
  });

  it('shows the saved value again after a refused save', async () => {
    const { bridge } = await setup();
    bridge.saveConfig.mockResolvedValueOnce({ saved: false, config: null, error: 'no daemon' });
    click('Zoom in');
    await afterPause();
    expect(shown()).toBe('100%');
  });

  it('drops a click when another window changes the zoom before the pause ends', async () => {
    const { client, saved } = await setup();
    click('Zoom in');
    act(() => void client.setQueryData(keys.config, { ...defaultConfig(), zoom: 95 }));
    await afterPause();
    expect(saved()).toEqual([]);
    expect(shown()).toBe('95%');
  });

  it('drops the clicks behind a save that is refused for a newer zoom', async () => {
    const { bridge, saved } = await setup();
    let refuse = () => {};
    bridge.saveConfig.mockImplementationOnce(
      () =>
        new Promise<SaveConfigResult>(
          (resolve) =>
            (refuse = () =>
              resolve({ saved: false, config: { ...defaultConfig(), zoom: 95 }, error: 'newer' })),
        ),
    );
    click('Zoom in');
    await afterPause();
    click('Zoom in');
    refuse();
    await afterPause();
    expect(saved()).toEqual([105]);
    expect(shown()).toBe('95%');
  });

  it('drops a click when a newer zoom arrives while the save of another setting runs', async () => {
    const { bridge, saved } = await setup();
    let end = () => {};
    bridge.saveConfig.mockImplementationOnce(
      (config) =>
        new Promise<SaveConfigResult>(
          (resolve) =>
            (end = () => resolve({ saved: true, config: { ...(config as Config), zoom: 95 } })),
        ),
    );
    click('Another setting');
    click('Zoom in');
    await afterPause();
    end();
    await afterPause();
    expect(saved()).toEqual([100]);
    expect(shown()).toBe('95%');
  });

  it('keeps the settings that an older daemon leaves out of the answer to a save', async () => {
    const { bridge, client } = await setup();
    const older = { ...defaultConfig(), zoom: 105 };
    Reflect.deleteProperty(older, 'reviews');
    bridge.saveConfig.mockResolvedValueOnce({ saved: false, config: older });
    click('Zoom in');
    await afterPause();
    expect(client.getQueryData(configQuery.queryKey)).toEqual({ ...defaultConfig(), zoom: 105 });
  });

  it('gives the keys the zoom that waits for the pause', async () => {
    const { saved } = await setup();
    click('Zoom in');
    press('0', 'Digit0');
    await afterPause();
    expect(shown()).toBe('100%');
    expect(saved()).toEqual([]);
    click('Zoom in');
    press('=', 'Equal');
    expect(shown()).toBe('110%');
    await afterPause();
    expect(saved()).toEqual([110]);
  });
});
