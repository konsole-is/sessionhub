import { beforeEach, expect, it, vi } from 'vitest';
import { trayView } from '../../shared/tray-view.ts';
import { AppTray } from './app-tray.ts';
import { hasTray } from './tray-host.ts';

const icons = vi.hoisted(() => new Set<object>());
vi.mock('./tray-host.ts', () => ({ hasTray: vi.fn() }));
vi.mock('electron', () => {
  const image = {
    resize: () => image,
    toPNG: () => '',
    addRepresentation: () => {},
    setTemplateImage: () => {},
  };
  class Tray {
    on = vi.fn();
    setImage = vi.fn();
    setTitle = vi.fn();
    setToolTip = vi.fn();
    setContextMenu = vi.fn();
    constructor() {
      icons.add(this);
    }
    destroy() {
      icons.delete(this);
    }
  }
  return {
    Tray,
    Menu: { buildFromTemplate: vi.fn() },
    nativeImage: { createEmpty: () => image, createFromDataURL: () => image },
  };
});

const actions = { open: vi.fn(), openSession: vi.fn(), openPanel: vi.fn(), quit: vi.fn() };
let tray: AppTray;
beforeEach(() => {
  icons.clear();
  vi.mocked(hasTray).mockResolvedValue(true);
  tray = new AppTray(actions, trayView([]));
});

it('makes no icon on a desktop that shows none', async () => {
  vi.mocked(hasTray).mockResolvedValue(false);
  expect(await tray.sync(true)).toBe(false);
  expect(icons.size).toBe(0);
});

it('keeps the icon while the tray of the desktop is away', async () => {
  expect(await tray.sync(true)).toBe(true);
  vi.mocked(hasTray).mockResolvedValue(false);
  expect(await tray.sync(true)).toBe(false);
  expect(icons.size).toBe(1);
});

it('removes the icon when the setting goes off, also while an earlier check runs', async () => {
  await tray.sync(true);
  const earlier = tray.sync(true);
  expect(await tray.sync(false)).toBe(false);
  expect(await earlier).toBe(false);
  expect(icons.size).toBe(0);
});

it('makes one icon for two checks at the same time', async () => {
  await Promise.all([tray.sync(true), tray.sync(true)]);
  expect(icons.size).toBe(1);
});
